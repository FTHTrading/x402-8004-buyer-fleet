#!/usr/bin/env node
/**
 * Transparent, Receipt-Backed Base Mainnet (eip155:8453) ERC-8004 Rating Oracle.
 *
 * Operated exclusively by `x402-rater-8004` (Base #1234386 / Chain 37332 #169).
 * Enforces honest scoring via `computeDeliveryScoreBps` and transparent tagging:
 *   --kind=external  -> tag1="x402-independent", tag2="verified-receipt"
 *   --kind=canary    -> tag1="x402-sla-canary", tag2="operator-canary"
 *
 * Default: --dry-run (builds calldata, simulates & estimates gas on Base Mainnet; zero txs).
 * Execute: --execute (interactive TTY + CONFIRM + hidden UnyKorn Vault passphrase).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, createWalletClient, fallback, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import { BASE_CHAIN_ID, BASE_RPCS, CONTRACTS } from '../config/fleet.mjs';
import {
  buildReputationFeedbackTx,
  computeDeliveryScoreBps,
  ERC8004_REPUTATION_ABI,
} from '../lib/erc8004.mjs';
import {
  appendTwinLedgerEntry,
  makeUnykornChainClient,
  resolveChain37332Rpc,
  submitFeedbackOn37332,
} from '../lib/unykorn-chain.mjs';
import {
  promptPassphraseWithRetries,
  promptVisible,
  unsealEvmPrivateKey,
} from '../lib/vault-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'fleet-wallets.json');
const REPORTS_DIR = path.join(ROOT, 'reports');
const RATINGS_LOG_PATH = path.join(REPORTS_DIR, 'base-8004-ratings.jsonl');
const CHAIN37332_LEDGER_PATH = path.join(REPORTS_DIR, 'unykorn-chain-37332-ledger.jsonl');

export function resolveRatingTags(kind) {
  const k = String(kind || '').trim().toLowerCase();
  if (k === 'external') {
    return { kind: 'external', tag1: 'x402-independent', tag2: 'verified-receipt' };
  }
  if (k === 'canary') {
    return { kind: 'canary', tag1: 'x402-sla-canary', tag2: 'operator-canary' };
  }
  throw new Error(`Invalid --kind="${kind}". Must be "external" or "canary".`);
}

function parseBool(v, fallbackVal = false) {
  if (v === undefined || v === null) return fallbackVal;
  return String(v).trim().toLowerCase() === 'true' || v === '1';
}

function parseArgs(argv) {
  const opts = {
    execute: false,
    targetAgentId: null,
    url: null,
    status: 200,
    kind: null,
    latencyMs: 1000,
    receipt: false,
    schemaValid: false,
    paymentTx: null,
    anchor37332: false,
    rpc37332: null,
  };
  for (const arg of argv) {
    if (arg === '--execute') opts.execute = true;
    else if (arg === '--dry-run') opts.execute = false;
    else if (arg === '--anchor-37332') opts.anchor37332 = true;
    else if (arg.startsWith('--target-agent-id=')) opts.targetAgentId = arg.slice(18).trim();
    else if (arg.startsWith('--url=')) opts.url = arg.slice(6).trim();
    else if (arg.startsWith('--status=')) opts.status = Number.parseInt(arg.slice(9), 10);
    else if (arg.startsWith('--kind=')) opts.kind = arg.slice(7).trim();
    else if (arg.startsWith('--latency-ms=')) opts.latencyMs = Number.parseInt(arg.slice(13), 10);
    else if (arg.startsWith('--receipt=')) opts.receipt = parseBool(arg.slice(10), false);
    else if (arg.startsWith('--schema-valid=')) opts.schemaValid = parseBool(arg.slice(15), false);
    else if (arg.startsWith('--payment-tx=')) opts.paymentTx = arg.slice(13).trim();
    else if (arg.startsWith('--rpc-37332=')) opts.rpc37332 = arg.slice(12).trim();
  }
  if (!opts.targetAgentId || !/^\d+$/.test(opts.targetAgentId)) {
    throw new Error('--target-agent-id=<uint> is required.');
  }
  if (!opts.url) throw new Error('--url=<endpoint> is required.');
  if (!opts.kind) throw new Error('--kind=external|canary is required.');
  opts.rpc37332 = resolveChain37332Rpc(opts.rpc37332);
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tags = resolveRatingTags(opts.kind);
  const httpOk = opts.status >= 200 && opts.status < 300;
  const scoreBps = computeDeliveryScoreBps({
    httpOk,
    schemaValid: httpOk && opts.schemaValid,
    receiptPresent: httpOk && opts.receipt,
    latencyMs: opts.latencyMs,
  });

  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error('fleet-wallets.json not found. Run `npm run fleet:provision` first.');
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const rater = manifest.agents.find((a) => a.id === 'x402-rater-8004');
  if (!rater) throw new Error('x402-rater-8004 missing from fleet-wallets.json');

  const evidenceObject = {
    oracleAgent: rater.id,
    oracleBase8004Id: rater.erc8004AgentId,
    oracleWallet: rater.address,
    kind: tags.kind,
    targetAgentId: opts.targetAgentId,
    endpoint: opts.url,
    httpStatus: opts.status,
    latencyMs: opts.latencyMs,
    receiptPresent: opts.receipt,
    schemaValid: opts.schemaValid,
    paymentTx: opts.paymentTx,
    scoreBps: scoreBps.toString(),
    checkedAt: new Date().toISOString(),
  };

  const txPlan = buildReputationFeedbackTx({
    targetAgentId: opts.targetAgentId,
    scoreBps,
    tag1: tags.tag1,
    tag2: tags.tag2,
    endpoint: opts.url,
    evidenceObject,
  });

  const basePublic = createPublicClient({
    chain: base,
    transport: fallback(BASE_RPCS.map((u) => http(u, { timeout: 10000 }))),
  });

  let gasEstimate = null;
  let gasEstimateNote = null;
  try {
    const est = await basePublic.estimateGas({
      account: rater.address,
      to: CONTRACTS.ERC8004_REPUTATION_REGISTRY,
      data: txPlan.data,
    });
    gasEstimate = est.toString();
  } catch (err) {
    gasEstimateNote = String(err?.shortMessage || err?.message || 'estimate_failed').slice(0, 140);
  }

  const output = {
    ok: true,
    executionMode: opts.execute ? 'execute' : 'dry_run',
    chainId: BASE_CHAIN_ID,
    reputationRegistry: CONTRACTS.ERC8004_REPUTATION_REGISTRY,
    oracleWallet: rater.address,
    oracleBase8004Id: rater.erc8004AgentId,
    targetAgentId: opts.targetAgentId,
    tags,
    scoreBps: txPlan.scoreBps,
    feedbackHash: txPlan.feedbackHash,
    gasEstimate,
    gasEstimateNote,
    txHash: null,
    chain37332MirrorTx: null,
  };

  if (!opts.execute) {
    console.log(JSON.stringify(output, null, 2));
    return;
  }

  if (!process.stdin.isTTY) {
    throw new Error('--execute requires an interactive TTY for UnyKorn Wallet Vault passphrase entry.');
  }

  const confirm = await promptVisible(
    `Type CONFIRM to submit ERC-8004 giveFeedback (score=${txPlan.scoreBps}/10000, ${tags.tag1}) for agent #${opts.targetAgentId} on Base: `
  );
  if (confirm !== 'CONFIRM') {
    throw new Error('Aborted: CONFIRM not entered.');
  }

  const passphrase = await promptPassphraseWithRetries('UnyKorn Wallet Vault');
  const priv = await unsealEvmPrivateKey(rater.address, passphrase);
  const account = privateKeyToAccount(priv);
  const baseWallet = createWalletClient({
    account,
    chain: base,
    transport: fallback(BASE_RPCS.map((u) => http(u, { timeout: 15000 }))),
  });

  const txHash = await baseWallet.writeContract({
    address: CONTRACTS.ERC8004_REPUTATION_REGISTRY,
    abi: ERC8004_REPUTATION_ABI,
    functionName: 'giveFeedback',
    args: [
      BigInt(opts.targetAgentId),
      BigInt(scoreBps),
      2,
      tags.tag1,
      tags.tag2,
      opts.url,
      txPlan.feedbackURI,
      txPlan.feedbackHash,
    ],
  });
  await basePublic.waitForTransactionReceipt({ hash: txHash });
  output.txHash = txHash;

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.appendFileSync(
    RATINGS_LOG_PATH,
    JSON.stringify({ ...output, evidenceObject }) + '\n',
    'utf8'
  );

  if (opts.anchor37332 && rater.chain37332AgentId) {
    const chain37332Client = makeUnykornChainClient(opts.rpc37332);
    const mirror = await submitFeedbackOn37332({
      publicClient: chain37332Client,
      privateKey: priv,
      targetAgentId: rater.chain37332AgentId,
      scoreBps,
      tag1: tags.tag1,
      tag2: tags.tag2,
      endpoint: opts.url,
      evidenceObject: { ...evidenceObject, baseTxHash: txHash },
      rpcUrl: opts.rpc37332,
    });
    output.chain37332MirrorTx = mirror.txHash;
    appendTwinLedgerEntry(CHAIN37332_LEDGER_PATH, {
      kind: 'base_rating_mirrored_37332',
      summary: `Rated Base #${opts.targetAgentId} (${tags.tag1}, score=${txPlan.scoreBps}) & mirrored to Chain 37332`,
      chain37332TxHash: mirror.txHash,
      details: { baseTxHash: txHash, targetAgentId: opts.targetAgentId, scoreBps: txPlan.scoreBps },
    });
  }

  console.log(JSON.stringify(output, null, 2));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('RATE_8004_ERROR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
