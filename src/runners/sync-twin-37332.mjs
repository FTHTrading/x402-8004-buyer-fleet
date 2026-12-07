#!/usr/bin/env node
/**
 * Sync & Mirror All 6 Isolated Fleet Agents as Digital Twins on UnyKorn Record Chain (eip155:37332).
 *
 * Modes:
 *   --dry-run   (default) Reads live Chain 37332 block, gasPrice (0), and ERC-8004 twin balance for all 6 agents.
 *   --execute   Interactive TTY + CONFIRM + hidden UnyKorn Vault passphrase (3 attempts):
 *               1. Registers any unregistered agent on Chain 37332 Identity Registry (zero gas).
 *               2. Updates fleet-wallets.json with chain37332AgentId & chain37332TxHash.
 *               3. Anchors genesis twin-sync + latest sweep digest on Chain 37332 Reputation Registry
 *                  via x402-rater-8004 and appends to reports/unykorn-chain-37332-ledger.jsonl.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLEET_SPEC, UNYKORN_CHAIN_37332 } from '../config/fleet.mjs';
import {
  appendTwinLedgerEntry,
  makeUnykornChainClient,
  readTwinStatus37332,
  registerTwinOn37332,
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
const LEDGER_PATH = path.join(REPORTS_DIR, 'unykorn-chain-37332-ledger.jsonl');

function parseArgs(argv) {
  let execute = false;
  let rpc = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--execute') execute = true;
    else if (arg === '--dry-run') execute = false;
    else if (arg.startsWith('--rpc=')) rpc = arg.slice(6).trim();
    else if (arg === '--rpc' && argv[i + 1]) rpc = argv[++i].trim();
  }
  return { execute, rpcUrl: resolveChain37332Rpc(rpc) };
}

function readLatestSweepDigest() {
  for (const name of ['sweep-pay-latest.json', 'sweep-probe-latest.json']) {
    const p = path.join(REPORTS_DIR, name);
    if (fs.existsSync(p)) {
      const raw = fs.readFileSync(p, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        reportFile: name,
        sha256: crypto.createHash('sha256').update(raw, 'utf8').digest('hex'),
        checkedAt: parsed.checkedAt,
        mode: parsed.mode,
        discoveredTotal: parsed.discoveredTotal,
        testedCount: parsed.testedCount,
        summary: parsed.summary,
      };
    }
  }
  return null;
}

async function main() {
  const { execute, rpcUrl } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error('fleet-wallets.json not found. Run `npm run fleet:provision` first.');
  }

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const client = makeUnykornChainClient(rpcUrl);
  const [chainId, blockNumber, gasPriceWei] = await Promise.all([
    client.getChainId(),
    client.getBlockNumber(),
    client.getGasPrice(),
  ]);
  if (chainId !== UNYKORN_CHAIN_37332.chainId) {
    throw new Error(`Unexpected chainId ${chainId} at ${rpcUrl} (expected ${UNYKORN_CHAIN_37332.chainId}).`);
  }

  const statuses = [];
  for (const agent of manifest.agents) {
    const st = await readTwinStatus37332(client, agent.address);
    statuses.push({
      id: agent.id,
      role: agent.role,
      address: agent.address,
      chain37332NftCount: st.balance.toString(),
      chain37332Nonce: st.nonce,
      chain37332AgentId: agent.chain37332AgentId ?? null,
      needs37332Twin: st.balance === 0n,
    });
  }

  const sweepDigest = readLatestSweepDigest();

  console.log(
    JSON.stringify(
      {
        ok: true,
        chainId: UNYKORN_CHAIN_37332.chainId,
        chainName: UNYKORN_CHAIN_37332.name,
        rpcUrl,
        blockNumber: blockNumber.toString(),
        gasPriceWei: gasPriceWei.toString(),
        executionMode: execute ? 'execute' : 'dry_run',
        identityRegistry: UNYKORN_CHAIN_37332.identityRegistry,
        reputationRegistry: UNYKORN_CHAIN_37332.reputationRegistry,
        validationRegistry: UNYKORN_CHAIN_37332.validationRegistry,
        latestSweepDigest: sweepDigest,
        agents: statuses,
      },
      null,
      2
    )
  );

  if (!execute) return;

  if (!process.stdin.isTTY) {
    throw new Error('--execute requires an interactive TTY for UnyKorn Wallet Vault passphrase entry.');
  }

  const confirm = await promptVisible(
    'Type CONFIRM to register Digital Twins & anchor telemetry on UnyKorn Record Chain (37332): '
  );
  if (confirm !== 'CONFIRM') {
    throw new Error('Aborted: CONFIRM not entered.');
  }

  const passphrase = await promptPassphraseWithRetries('UnyKorn Wallet Vault');

  for (const agent of manifest.agents) {
    const st = statuses.find((s) => s.id === agent.id);
    if (!st?.needs37332Twin) {
      console.log(`SKIP_TWIN_37332 ${agent.id} already registered (tokenId=${agent.chain37332AgentId ?? 'on-chain'})`);
      continue;
    }
    const spec = FLEET_SPEC.find((s) => s.id === agent.id);
    const priv = await unsealEvmPrivateKey(agent.address, passphrase);
    const reg = await registerTwinOn37332({
      publicClient: client,
      privateKey: priv,
      agentSpec: spec,
      address: agent.address,
      rpcUrl,
    });
    agent.chain37332AgentId = reg.tokenId;
    agent.chain37332TxHash = reg.txHash;
    appendTwinLedgerEntry(LEDGER_PATH, {
      kind: 'twin_registered_37332',
      summary: `Registered ${agent.id} Digital Twin on UnyKorn Record Chain 37332 (agentId=${reg.tokenId ?? 'unknown'})`,
      chain37332TxHash: reg.txHash,
      details: {
        agentId: agent.id,
        wallet: agent.address,
        tokenId37332: reg.tokenId,
      },
    });
    console.log(`REGISTERED_TWIN_37332 ${agent.id} tokenId=${reg.tokenId ?? 'n/a'} tx=${reg.txHash}`);
  }

  manifest.chain37332SyncedAt = new Date().toISOString();
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  const verifierEntry = manifest.agents.find((a) => a.id === 'x402-verifier-core');
  const raterEntry = manifest.agents.find((a) => a.id === 'x402-rater-8004');
  const targetTwinId = verifierEntry?.chain37332AgentId;

  if (raterEntry && targetTwinId) {
    const raterPriv = await unsealEvmPrivateKey(raterEntry.address, passphrase);
    const fb = await submitFeedbackOn37332({
      publicClient: client,
      privateKey: raterPriv,
      targetAgentId: targetTwinId,
      scoreBps: 10000n,
      tag1: 'twin-sync',
      tag2: 'fleet-37332',
      endpoint: 'https://twin.unykorn.org/openapi.json',
      evidenceObject: {
        event: 'fleet_digital_twin_sync',
        syncedAt: new Date().toISOString(),
        totalAgents: manifest.agents.length,
        latestSweep: sweepDigest,
      },
      rpcUrl,
    });
    appendTwinLedgerEntry(LEDGER_PATH, {
      kind: 'twin_sync_attestation_37332',
      summary: `Anchored fleet twin sync & latest sweep digest on Chain 37332 Reputation Registry`,
      chain37332TxHash: fb.txHash,
      details: {
        raterWallet: raterEntry.address,
        targetTwinId,
        feedbackHash: fb.feedbackHash,
        scoreBps: fb.scoreBps,
        sweepSha256: sweepDigest?.sha256 || null,
      },
    });
    console.log(`ANCHORED_SYNC_37332 targetTwinId=${targetTwinId} tx=${fb.txHash}`);
  } else {
    console.log('NOTE: Target twin ID missing for attestation; check fleet-wallets.json.');
  }
}

main().catch((err) => {
  console.error('SYNC_TWIN_37332_ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
