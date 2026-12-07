#!/usr/bin/env node
/**
 * Autonomous Two-Sided x402 Buyer Agent Runner.
 *
 * Selects one of the isolated buyer agents (e.g. x402-buyer-compliance, x402-buyer-markets,
 * x402-buyer-research), probes or pays a target x402 endpoint (internal or external), validates
 * the delivered intelligence, and constructs an ERC-8004 Reputation Registry attestation payload.
 *
 * Usage:
 *   node src/runners/buyer-agent.mjs --agent=x402-buyer-markets --url=https://... [--method=GET] [--dry-run|--pay] [--target-agent-id=1208849]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLEET_SPEC } from '../config/fleet.mjs';
import { callX402Endpoint } from '../lib/x402-client.mjs';
import { buildReputationFeedbackTx, computeDeliveryScoreBps } from '../lib/erc8004.mjs';
import { formatMicroUsdc } from '../lib/money.mjs';
import {
  appendTwinLedgerEntry,
  makeUnykornChainClient,
  resolveChain37332Rpc,
  submitFeedbackOn37332,
} from '../lib/unykorn-chain.mjs';
import { promptPassphraseWithRetries, unsealEvmPrivateKey } from '../lib/vault-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'fleet-wallets.json');
const LEDGER_PATH = path.join(ROOT, 'reports', 'unykorn-chain-37332-ledger.jsonl');

function parseArgs(argv) {
  const opts = {
    agentId: 'x402-buyer-markets',
    url: 'https://twin.unykorn.org/status',
    method: 'GET',
    body: null,
    pay: false,
    target8004AgentId: null,
    anchor37332: false,
    rpc37332: null,
  };
  for (const arg of argv) {
    if (arg === '--pay') opts.pay = true;
    else if (arg === '--dry-run') opts.pay = false;
    else if (arg === '--anchor-37332') opts.anchor37332 = true;
    else if (arg.startsWith('--agent=')) opts.agentId = arg.slice(8).trim();
    else if (arg.startsWith('--url=')) opts.url = arg.slice(6).trim();
    else if (arg.startsWith('--method=')) opts.method = arg.slice(9).trim().toUpperCase();
    else if (arg.startsWith('--body=')) opts.body = arg.slice(7);
    else if (arg.startsWith('--target-agent-id=')) opts.target8004AgentId = arg.slice(18).trim();
    else if (arg.startsWith('--rpc-37332=')) opts.rpc37332 = arg.slice(12).trim();
  }
  opts.rpc37332 = resolveChain37332Rpc(opts.rpc37332);
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const spec = FLEET_SPEC.find((s) => s.id === opts.agentId);
  if (!spec) {
    throw new Error(`Unknown fleet agent "${opts.agentId}".`);
  }

  let payConfig = null;
  let buyerAddress = null;
  let buyerTwinId = null;
  let passphrase = null;
  let manifest = null;

  if (fs.existsSync(MANIFEST_PATH)) {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    const entry = manifest.agents.find((a) => a.id === opts.agentId);
    if (entry) {
      buyerAddress = entry.address;
      buyerTwinId = entry.chain37332AgentId ?? null;
    }
  }

  if (opts.pay || opts.anchor37332) {
    if (!buyerAddress) {
      throw new Error('Buyer wallet not provisioned. Run `npm run fleet:provision` first.');
    }
    passphrase = await promptPassphraseWithRetries(`UnyKorn Wallet Vault (${opts.agentId})`);
  }

  let privateKey = null;
  if (opts.pay && passphrase) {
    privateKey = await unsealEvmPrivateKey(buyerAddress, passphrase);
    payConfig = {
      privateKey,
      perCallCapMicro: spec.perCallCapMicro,
      dailyCapMicro: spec.dailyCapMicro,
      dailySpentMicro: 0n,
    };
  }

  const result = await callX402Endpoint(opts.url, {
    method: opts.method,
    body: opts.body,
    payConfig,
  });

  const scoreBps = computeDeliveryScoreBps({
    httpOk: result.ok,
    schemaValid: Boolean(result.bodyPreview && result.bodyPreview.trim().startsWith('{')),
    receiptPresent: Boolean(result.paymentResponseHeader),
    latencyMs: result.paidLatencyMs ?? result.latencyMs,
  });

  let reputationTx = null;
  if (result.paid && opts.target8004AgentId) {
    reputationTx = buildReputationFeedbackTx({
      targetAgentId: opts.target8004AgentId,
      scoreBps,
      tag1: 'x402-delivery',
      tag2: spec.role,
      endpoint: opts.url,
      evidenceObject: {
        buyerAgent: spec.id,
        buyerWallet: buyerAddress,
        endpoint: opts.url,
        amountMicro: result.amountMicro,
        status: result.status,
        latencyMs: result.paidLatencyMs ?? result.latencyMs,
        checkedAt: new Date().toISOString(),
      },
    });
  }

  let chain37332Anchor = null;
  if (opts.anchor37332 && passphrase && result.paid) {
    const targetTwinId = opts.target8004AgentId || buyerTwinId;
    const raterEntry = manifest?.agents?.find((a) => a.id === 'x402-rater-8004');
    if (targetTwinId && raterEntry) {
      const raterPriv = await unsealEvmPrivateKey(raterEntry.address, passphrase);
      const chainClient = makeUnykornChainClient(opts.rpc37332);
      chain37332Anchor = await submitFeedbackOn37332({
        publicClient: chainClient,
        privateKey: raterPriv,
        targetAgentId: targetTwinId,
        scoreBps,
        tag1: 'x402-buy',
        tag2: spec.role,
        endpoint: opts.url,
        evidenceObject: {
          buyerAgent: spec.id,
          buyerWallet: buyerAddress,
          endpoint: opts.url,
          amountMicro: result.amountMicro,
          status: result.status,
          latencyMs: result.paidLatencyMs ?? result.latencyMs,
          checkedAt: new Date().toISOString(),
        },
        rpcUrl: opts.rpc37332,
      });
      appendTwinLedgerEntry(LEDGER_PATH, {
        kind: 'buyer_purchase_37332',
        summary: `${spec.id} paid ${result.amountMicro || 0} micro-USDC for ${opts.url} (status=${result.status})`,
        chain37332TxHash: chain37332Anchor.txHash,
        details: {
          buyerAgent: spec.id,
          targetTwinId,
          feedbackHash: chain37332Anchor.feedbackHash,
          scoreBps: chain37332Anchor.scoreBps,
        },
      });
    } else {
      chain37332Anchor = {
        skipped: true,
        reason: 'Missing Chain 37332 twin ID. Run `npm run twin:sync-37332` first.',
      };
    }
  }

  console.log(
    JSON.stringify(
      {
        agent: spec.id,
        buyerAddress,
        mode: opts.pay ? 'pay' : 'dry_run_probe',
        budgetCaps: {
          perCall: formatMicroUsdc(spec.perCallCapMicro),
          daily: formatMicroUsdc(spec.dailyCapMicro),
        },
        result,
        reputationTx,
        chain37332Anchor,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('BUYER_AGENT_ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
