#!/usr/bin/env node
/**
 * Full-Catalog x402 Endpoint Discovery, Probe & Paid Settlement Verifier.
 *
 * Modes:
 *   --probe-only           (default) Discovers every route across twin.unykorn.org (380 routes),
 *                          Genesis402 OpenAPI, and 3FS well-known, probes each endpoint, verifies
 *                          402 challenge schema, integer micro-USDC pricing, and network compatibility.
 *   --pay                  Signs & settles real EIP-3009 micro-USDC payments via x402-verifier-core
 *                          (default --limit=10, --max-route-usdc=0.02, --max-spend-usdc=0.25).
 *   --limit=<N>            Cap number of routes probed/tested (default: 10 in --pay mode, all in --probe-only).
 *   --random               Fisher-Yates shuffle discovered routes before applying --limit.
 *   --max-route-usdc=<D>   Per-route canary price cap (default: 0.02 in --pay mode so $0.25 routes are skipped).
 *   --max-spend-usdc=<D>   Hard BigInt micro-USDC spend cap across the sweep (default: 0.25 in --pay mode).
 *   --source=<id>          Optional catalog source filter (e.g. twin-openapi, genesis402-openapi, 3fs-x402).
 *   --anchor-37332         Anchor sweep result digest onto private UnyKorn Record Chain 37332 (zero gas).
 *   --rpc-37332=<url>      Optional UnyKorn Record Chain 37332 JSON-RPC override (e.g. SSH tunnel URL).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_TARGETS, FLEET_SPEC } from '../config/fleet.mjs';
import { callX402Endpoint } from '../lib/x402-client.mjs';
import { computeDeliveryScoreBps } from '../lib/erc8004.mjs';
import { formatMicroUsdc, parseUsdcToMicro } from '../lib/money.mjs';
import {
  appendTwinLedgerEntry,
  makeUnykornChainClient,
  resolveChain37332Rpc,
  submitFeedbackOn37332,
} from '../lib/unykorn-chain.mjs';
import { promptPassphraseWithRetries, unsealEvmPrivateKey } from '../lib/vault-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const REPORTS_DIR = path.join(ROOT, 'reports');
const MANIFEST_PATH = path.join(ROOT, 'fleet-wallets.json');
const LEDGER_PATH = path.join(REPORTS_DIR, 'unykorn-chain-37332-ledger.jsonl');

function parseArgs(argv) {
  let pay = false;
  let limit = null;
  let concurrency = 8;
  let maxSpendUsdc = null;
  let maxRouteUsdc = null;
  let sourceFilter = null;
  let anchor37332 = false;
  let rpc37332 = null;
  let random = false;
  for (const arg of argv) {
    if (arg === '--pay') pay = true;
    else if (arg === '--probe-only') pay = false;
    else if (arg === '--anchor-37332') anchor37332 = true;
    else if (arg === '--random') random = true;
    else if (arg.startsWith('--limit=')) limit = Math.max(1, Number.parseInt(arg.slice(8), 10) || 10);
    else if (arg.startsWith('--concurrency=')) concurrency = Math.max(1, Math.min(20, Number.parseInt(arg.slice(14), 10) || 8));
    else if (arg.startsWith('--max-spend-usdc=')) maxSpendUsdc = arg.slice(17).trim();
    else if (arg.startsWith('--max-route-usdc=')) maxRouteUsdc = arg.slice(17).trim();
    else if (arg.startsWith('--source=')) sourceFilter = arg.slice(9).trim();
    else if (arg.startsWith('--rpc-37332=')) rpc37332 = arg.slice(12).trim();
  }
  const effectiveLimit = limit ?? (pay ? 10 : Infinity);
  const maxSpendMicro = parseUsdcToMicro(maxSpendUsdc ?? (pay ? '0.25' : '0'));
  const maxRouteMicro = parseUsdcToMicro(maxRouteUsdc ?? (pay ? '0.02' : '0'));
  return {
    pay,
    limit: effectiveLimit,
    concurrency,
    maxSpendMicro,
    maxRouteMicro,
    sourceFilter,
    anchor37332,
    random,
    rpc37332: resolveChain37332Rpc(rpc37332),
  };
}

function shuffleRoutes(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

const SAMPLE_FIELD_VALUES = {
  name: 'UnyKorn LLC',
  entity: 'UnyKorn LLC',
  address: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
  wallet: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
  target: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
  contract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  chain: 'base',
  network: 'base',
  query: 'USDC',
  q: 'USDC',
  symbol: 'USDC',
  text: 'UnyKorn x402 verification',
  prompt: 'UnyKorn x402 verification',
  url: 'https://twin.unykorn.org/status',
  domain: 'unykorn.org',
  subject: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
  kind: 'address',
};

function sampleValueForSchema(name, propSchema = {}, routePath = '', depth = 0) {
  const key = String(name || '').toLowerCase();
  const context = `${routePath} ${propSchema?.description || ''}`.toLowerCase();

  if (propSchema.example !== undefined) return propSchema.example;
  if (propSchema.default !== undefined) return propSchema.default;
  if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) return propSchema.enum[0];

  if ((key === 'address' || key === 'wallet' || key === 'target') && /\b(?:bitcoin|btc|bech32|p2pkh)\b/.test(context)) {
    return 'bc1qfc56j4yqja4qx32jesft62l74q853qgxyegafh';
  }
  if ((key === 'address' || key === 'wallet' || key === 'target') && /\b(?:solana|sol)\b/.test(context)) {
    return '52EqTZigRAnBphuYAuREjQJx5H5ryyc1RETpDR2dZFQp';
  }
  if ((key === 'leaves' || key === 'hashes') && propSchema.type === 'array') {
    return [`0x${'11'.repeat(32)}`, `0x${'22'.repeat(32)}`];
  }

  if (propSchema.type === 'object' || propSchema.properties) {
    if (depth >= 3) return {};
    return buildSampleObjectFromSchema(propSchema, routePath, depth + 1);
  }

  if (SAMPLE_FIELD_VALUES[key] !== undefined) return SAMPLE_FIELD_VALUES[key];
  if (propSchema.type === 'number' || propSchema.type === 'integer') return 1;
  if (propSchema.type === 'boolean') return true;
  if (propSchema.type === 'array') return [];
  return 'UnyKorn x402 verification';
}

export function buildSampleObjectFromSchema(schema = {}, routePath = '', depth = 0) {
  if (!schema || typeof schema !== 'object') return {};
  if (schema.example && typeof schema.example === 'object') return schema.example;
  if (!schema.properties || typeof schema.properties !== 'object') return {};

  const out = {};
  const reqSet = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const [propName, propSchema] of Object.entries(schema.properties)) {
    const isObjectProp = propSchema?.type === 'object' || Boolean(propSchema?.properties);
    const hasSample = SAMPLE_FIELD_VALUES[propName.toLowerCase()] !== undefined;
    if (reqSet.has(propName) || isObjectProp || hasSample) {
      out[propName] = sampleValueForSchema(propName, propSchema, routePath, depth);
    }
  }
  return out;
}

function buildDefaultRouteRequest(baseUrl, method, op, routePath = '') {
  const u = new URL(baseUrl);
  const params = Array.isArray(op?.parameters) ? op.parameters : [];
  for (const p of params) {
    if (p?.in === 'query' && p?.name && (p.required || SAMPLE_FIELD_VALUES[String(p.name).toLowerCase()])) {
      u.searchParams.set(p.name, String(sampleValueForSchema(p.name, p.schema, routePath, 0)));
    }
  }

  let body = null;
  if (method !== 'GET' && method !== 'HEAD') {
    const schema = op?.requestBody?.content?.['application/json']?.schema;
    if (schema?.example && typeof schema.example === 'object') {
      body = schema.example;
    } else if (schema?.properties && typeof schema.properties === 'object') {
      body = buildSampleObjectFromSchema(schema, routePath, 0);
    } else {
      body = {
        address: SAMPLE_FIELD_VALUES.address,
        chain: SAMPLE_FIELD_VALUES.chain,
        query: SAMPLE_FIELD_VALUES.query,
        text: SAMPLE_FIELD_VALUES.text,
        url: SAMPLE_FIELD_VALUES.url,
      };
    }
  }
  return { url: u.toString(), body };
}

async function discoverRoutes(sourceFilter = null) {
  const routes = [];
  const discoveryErrors = [];
  let skippedTemplates = 0;

  for (const target of CATALOG_TARGETS) {
    if (sourceFilter && target.id !== sourceFilter) continue;
    try {
      const res = await fetch(target.url, {
        headers: { Accept: 'application/json', 'User-Agent': 'UnyKorn-x402-Verifier/1.0' },
      });
      if (!res.ok) {
        discoveryErrors.push({ target: target.id, url: target.url, status: res.status });
        continue;
      }

      if (target.type === 'openapi') {
        const oa = await res.json();
        const serverBase = (oa.servers && oa.servers[0] && oa.servers[0].url) || target.baseUrl;
        for (const [routePath, methodsObj] of Object.entries(oa.paths || {})) {
          if (routePath.includes('{') || routePath.includes('}')) {
            skippedTemplates++;
            continue;
          }
          for (const [method, op] of Object.entries(methodsObj || {})) {
            const m = method.toUpperCase();
            if (!['GET', 'POST', 'PUT', 'DELETE'].includes(m)) continue;
            const baseFullUrl = new URL(routePath, serverBase).toString();
            const reqDefaults = buildDefaultRouteRequest(baseFullUrl, m, op, routePath);
            routes.push({
              source: target.id,
              method: m,
              path: routePath,
              url: reqDefaults.url,
              sampleBody: reqDefaults.body,
              operationId: op?.operationId || null,
              summary: op?.summary || null,
            });
          }
        }
      } else if (target.type === 'well-known-x402') {
        const doc = await res.json();
        const list = Array.isArray(doc.endpoints)
          ? doc.endpoints
          : Array.isArray(doc.routes)
            ? doc.routes
            : Array.isArray(doc.resources)
              ? doc.resources
              : [];
        for (const item of list) {
          const rawUrl = typeof item === 'string' ? item : item.url || item.path || item.endpoint;
          if (!rawUrl) continue;
          const fullUrl = new URL(rawUrl, target.baseUrl).toString();
          routes.push({
            source: target.id,
            method: (item.method || 'GET').toUpperCase(),
            path: rawUrl,
            url: fullUrl,
            operationId: item.id || item.name || null,
            summary: item.description || item.summary || null,
          });
        }
      } else if (target.type === 'endpoint') {
        routes.push({
          source: target.id,
          method: 'GET',
          path: new URL(target.url).pathname,
          url: target.url,
          operationId: target.id,
          summary: target.name,
        });
      }
    } catch (err) {
      discoveryErrors.push({
        target: target.id,
        url: target.url,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { routes, discoveryErrors, skippedTemplates };
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function main() {
  const { pay, limit, concurrency, maxSpendMicro, maxRouteMicro, sourceFilter, anchor37332, random, rpc37332 } =
    parseArgs(process.argv.slice(2));
  const { routes, discoveryErrors, skippedTemplates } = await discoverRoutes(sourceFilter);
  const orderedRoutes = random ? shuffleRoutes(routes) : routes;
  const selected = orderedRoutes.slice(0, limit);

  let manifest = null;
  let passphrase = null;
  let payConfig = null;
  let dailySpentMicro = 0n;

  if (pay || anchor37332) {
    if (!fs.existsSync(MANIFEST_PATH)) {
      throw new Error('fleet-wallets.json not found. Run `npm run fleet:provision` first.');
    }
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    passphrase = await promptPassphraseWithRetries('UnyKorn Wallet Vault');
  }

  if (pay) {
    const verifier = manifest.agents.find((a) => a.id === 'x402-verifier-core');
    const spec = FLEET_SPEC.find((s) => s.id === 'x402-verifier-core');
    const privateKey = await unsealEvmPrivateKey(verifier.address, passphrase);
    const effectiveDailyCap = maxSpendMicro < spec.dailyCapMicro ? maxSpendMicro : spec.dailyCapMicro;
    const effectivePerCallCap = maxRouteMicro < spec.perCallCapMicro ? maxRouteMicro : spec.perCallCapMicro;
    payConfig = {
      privateKey,
      perCallCapMicro: effectivePerCallCap,
      dailyCapMicro: effectiveDailyCap,
      dailySpentMicro: 0n,
    };
  }

  let budgetExhausted = false;
  const results = await runPool(selected, pay ? 1 : concurrency, async (route) => {
    if (pay && payConfig && dailySpentMicro >= payConfig.dailyCapMicro) {
      budgetExhausted = true;
      return {
        ...route,
        status: null,
        ok: false,
        is402: false,
        paid: false,
        skippedBudgetCap: true,
        scoreBps: null,
      };
    }

    const res = await callX402Endpoint(route.url, {
      method: route.method,
      body: route.method === 'POST' ? route.sampleBody ?? {} : null,
      payConfig: payConfig ? { ...payConfig, dailySpentMicro } : null,
    });
    if (!res.paid && typeof res.error === 'string' && res.error.includes('Per-call spend cap exceeded')) {
      return {
        ...route,
        ...res,
        skippedRouteCap: true,
        scoreBps: null,
      };
    }
    if (res.paid && res.amountMicro) {
      dailySpentMicro += BigInt(res.amountMicro);
    }
    const scoreBps = res.paid
      ? computeDeliveryScoreBps({
          httpOk: res.ok,
          schemaValid: res.responseJson !== null,
          receiptPresent: Boolean(res.paymentResponseHeader),
          latencyMs: res.paidLatencyMs ?? res.latencyMs,
        }).toString()
      : null;

    return {
      ...route,
      ...res,
      scoreBps,
    };
  });

  let valid402Count = 0;
  let free200Count = 0;
  let failedCount = 0;
  let paidSuccessCount = 0;
  let totalQuotedMicro = 0n;

  let skippedRouteCapCount = 0;

  for (const r of results) {
    if (r.skippedBudgetCap) continue;
    if (r.skippedRouteCap) {
      skippedRouteCapCount++;
      continue;
    }
    if (r.is402 && r.amountMicro) {
      valid402Count++;
      totalQuotedMicro += BigInt(r.amountMicro);
    } else if (!r.is402 && r.ok) {
      free200Count++;
    } else {
      failedCount++;
    }
    if (r.paid && r.ok) paidSuccessCount++;
  }

  const report = {
    checkedAt: new Date().toISOString(),
    mode: pay ? 'pay' : 'probe_only',
    randomized: Boolean(random),
    qaGovernancePolicy: 'Internal QA sweeps anchor ONLY to private UnyKorn Record Chain (37332); never self-rate on public Base ERC-8004.',
    sourceFilter,
    discoveredTotal: routes.length,
    skippedTemplates,
    skippedRouteCapCount,
    testedCount: results.length,
    budgetExhausted,
    maxRouteCapFormatted: pay ? formatMicroUsdc(payConfig.perCallCapMicro) : '0.000000 USDC',
    maxSpendCapFormatted: pay ? formatMicroUsdc(payConfig.dailyCapMicro) : '0.000000 USDC',
    summary: {
      valid402Challenges: valid402Count,
      free200Endpoints: free200Count,
      failedOrUnquoted: failedCount,
      skippedRouteCapCount,
      paidSuccessCount,
      totalQuotedCatalogMicro: totalQuotedMicro.toString(),
      totalQuotedCatalogFormatted: formatMicroUsdc(totalQuotedMicro),
      totalSpentMicro: dailySpentMicro.toString(),
      totalSpentFormatted: formatMicroUsdc(dailySpentMicro),
    },
    discoveryErrors,
    results,
  };

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  const outPath = path.join(REPORTS_DIR, `sweep-${pay ? 'pay' : 'probe'}-latest.json`);
  const reportRaw = JSON.stringify(report, null, 2) + '\n';
  fs.writeFileSync(outPath, reportRaw, 'utf8');

  let chain37332Anchor = null;
  if (anchor37332 && manifest && passphrase) {
    const verifier = manifest.agents.find((a) => a.id === 'x402-verifier-core');
    const rater = manifest.agents.find((a) => a.id === 'x402-rater-8004');
    if (verifier?.chain37332AgentId && rater) {
      const reportSha256 = crypto.createHash('sha256').update(reportRaw, 'utf8').digest('hex');
      const raterPriv = await unsealEvmPrivateKey(rater.address, passphrase);
      const chainClient = makeUnykornChainClient(rpc37332);
      const scoreBps =
        paidSuccessCount > 0
          ? BigInt(Math.round((paidSuccessCount / Math.max(1, valid402Count)) * 10000))
          : 5000n;
      const fb = await submitFeedbackOn37332({
        publicClient: chainClient,
        privateKey: raterPriv,
        targetAgentId: verifier.chain37332AgentId,
        scoreBps,
        tag1: pay ? 'x402-sweep-pay' : 'x402-sweep-probe',
        tag2: 'chain-37332',
        endpoint: sourceFilter || 'https://twin.unykorn.org/openapi.json',
        evidenceObject: {
          mode: report.mode,
          checkedAt: report.checkedAt,
          testedCount: report.testedCount,
          paidSuccessCount,
          valid402Challenges: valid402Count,
          totalSpentMicro: dailySpentMicro.toString(),
          reportSha256,
        },
        rpcUrl: rpc37332,
      });
      appendTwinLedgerEntry(LEDGER_PATH, {
        kind: 'sweep_anchored_37332',
        summary: `Anchored ${report.mode} sweep (${paidSuccessCount}/${valid402Count} paid, ${formatMicroUsdc(dailySpentMicro)}) on Chain 37332`,
        chain37332TxHash: fb.txHash,
        details: {
          targetTwinId: verifier.chain37332AgentId,
          feedbackHash: fb.feedbackHash,
          scoreBps: fb.scoreBps,
          reportSha256,
        },
      });
      chain37332Anchor = fb;
    } else {
      chain37332Anchor = {
        skipped: true,
        reason: 'Missing chain37332AgentId on x402-verifier-core. Run `npm run twin:sync-37332` first.',
      };
    }
  }

  console.log(
    JSON.stringify(
      {
        reportPath: outPath,
        checkedAt: report.checkedAt,
        mode: report.mode,
        randomized: report.randomized,
        discoveredTotal: report.discoveredTotal,
        skippedTemplates,
        testedCount: report.testedCount,
        maxRouteCapFormatted: report.maxRouteCapFormatted,
        maxSpendCapFormatted: report.maxSpendCapFormatted,
        summary: report.summary,
        discoveryErrors: report.discoveryErrors,
        chain37332Anchor,
      },
      null,
      2
    )
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('SWEEP_ERROR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
