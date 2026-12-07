#!/usr/bin/env node
/**
 * External x402 Discovery Scanner & Quote Auditor.
 *
 * Queries public x402 discovery directories (plus optional --url= seeds), excludes UnyKorn's
 * own origins so we only target genuine third-party x402 providers, probes each endpoint for
 * a valid Base (eip155:8453) `exact` USDC 402 quote <= --max-usdc (default 0.05 USDC), and
 * writes reports/external-x402-targets.json. Zero spend, read-only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { callX402Endpoint } from '../lib/x402-client.mjs';
import { formatMicroUsdc, parseUsdcToMicro } from '../lib/money.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const REPORTS_DIR = path.join(ROOT, 'reports');
const OUT_PATH = path.join(REPORTS_DIR, 'external-x402-targets.json');

const CDP_DISCOVERY_URL = 'https://api.cdp.coinbase.com/platform/v2/x402/discovery/resources?limit=50';
const UNYKORN_HOST_RE = /(?:^|\.)(?:unykorn\.org|unykorn\.ai|genesis402\.com|3fs\.app)$/i;

export function isExternalHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return !UNYKORN_HOST_RE.test(u.hostname);
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  let limit = 15;
  let maxUsdc = '0.05';
  const seedUrls = [];
  for (const arg of argv) {
    if (arg.startsWith('--limit=')) limit = Math.max(1, Number.parseInt(arg.slice(8), 10) || 15);
    else if (arg.startsWith('--max-usdc=')) maxUsdc = arg.slice(11).trim();
    else if (arg.startsWith('--url=')) {
      for (const u of arg.slice(6).split(',')) {
        if (u.trim()) seedUrls.push(u.trim());
      }
    }
  }
  return { limit, maxMicro: parseUsdcToMicro(maxUsdc), maxUsdc, seedUrls };
}

function extractUrlsFromDiscovery(payload) {
  const out = [];
  const items = Array.isArray(payload?.items)
    ? payload.items
    : Array.isArray(payload?.resources)
      ? payload.resources
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload)
          ? payload
          : [];
  for (const item of items) {
    const candidate =
      typeof item === 'string'
        ? item
        : item?.resource || item?.url || item?.endpoint || item?.payToUrl || null;
    if (candidate && isExternalHttpUrl(candidate)) {
      out.push({
        url: candidate,
        method: String(item?.method || 'GET').toUpperCase(),
        description: item?.description || item?.name || null,
      });
    }
  }
  return out;
}

async function main() {
  const { limit, maxMicro, maxUsdc, seedUrls } = parseArgs(process.argv.slice(2));
  const candidates = [];
  const seen = new Set();
  const directoryStatuses = [];

  for (const raw of seedUrls) {
    if (isExternalHttpUrl(raw) && !seen.has(raw)) {
      seen.add(raw);
      candidates.push({ url: raw, method: 'GET', source: 'cli-seed', description: null });
    }
  }

  try {
    const res = await fetch(CDP_DISCOVERY_URL, {
      headers: { Accept: 'application/json', 'User-Agent': 'UnyKorn-Independent-x402-Fleet/1.0' },
      signal: AbortSignal.timeout(10000),
    });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    const extracted = res.ok && body ? extractUrlsFromDiscovery(body) : [];
    directoryStatuses.push({
      source: 'coinbase-cdp-discovery',
      url: CDP_DISCOVERY_URL,
      httpStatus: res.status,
      ok: res.ok,
      discoveredExternalUrls: extracted.length,
    });
    for (const item of extracted) {
      if (!seen.has(item.url)) {
        seen.add(item.url);
        candidates.push({ ...item, source: 'coinbase-cdp-discovery' });
      }
    }
  } catch (err) {
    directoryStatuses.push({
      source: 'coinbase-cdp-discovery',
      url: CDP_DISCOVERY_URL,
      httpStatus: null,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      discoveredExternalUrls: 0,
    });
  }

  const selected = candidates.slice(0, limit);
  const probed = [];
  const payableUnderCap = [];

  for (const item of selected) {
    const res = await callX402Endpoint(item.url, { method: item.method, timeoutMs: 8000 });
    const amountMicro = res.amountMicro ? BigInt(res.amountMicro) : null;
    const withinCap = amountMicro !== null && amountMicro <= maxMicro;
    const entry = {
      ...item,
      status: res.status,
      is402: res.is402,
      x402Version: res.x402Version ?? null,
      selectedNetwork: res.selectedNetwork ?? null,
      amountMicro: res.amountMicro ?? null,
      amountFormatted: amountMicro !== null ? formatMicroUsdc(amountMicro) : null,
      withinCap,
      payTo: res.payTo ?? null,
      latencyMs: res.latencyMs,
      error: res.error ?? null,
    };
    probed.push(entry);
    if (entry.is402 && entry.withinCap && entry.payTo) {
      payableUnderCap.push(entry);
    }
  }

  const report = {
    checkedAt: new Date().toISOString(),
    maxUsdcFilter: maxUsdc,
    maxMicroFilter: maxMicro.toString(),
    directoryStatuses,
    totalCandidatesFound: candidates.length,
    probedCount: probed.length,
    payableUnderCapCount: payableUnderCap.length,
    payableUnderCap,
    probed,
  };

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    JSON.stringify(
      {
        reportPath: OUT_PATH,
        checkedAt: report.checkedAt,
        directoryStatuses: report.directoryStatuses,
        totalCandidatesFound: report.totalCandidatesFound,
        probedCount: report.probedCount,
        payableUnderCapCount: report.payableUnderCapCount,
      },
      null,
      2
    )
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('EXTERNAL_DISCOVER_ERROR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
