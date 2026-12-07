/**
 * UnyKorn Record Chain (eip155:37332) Digital Twin & Event Anchoring Library.
 *
 * Mirrors all 6 isolated Base (8453) fleet agents as ERC-8004 Digital Twins on
 * UnyKorn Record Chain (https://proof.unykorn.org/api/evm, gasPrice = 0) and
 * records verifiable Reputation Registry attestations + local hash-chained ledger entries.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  getAddress,
  http,
  parseEventLogs,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { BASE_CHAIN_ID, UNYKORN_CHAIN_37332 } from '../config/fleet.mjs';
import { ERC8004_IDENTITY_ABI, ERC8004_REPUTATION_ABI } from './erc8004.mjs';

export const unykornRecordChain = defineChain({
  id: UNYKORN_CHAIN_37332.chainId,
  name: UNYKORN_CHAIN_37332.name,
  nativeCurrency: { name: 'UnyKorn', symbol: 'UNY', decimals: 18 },
  rpcUrls: {
    default: { http: [UNYKORN_CHAIN_37332.rpcUrl] },
  },
  blockExplorers: {
    default: { name: 'UnyKorn Explorer', url: UNYKORN_CHAIN_37332.explorerUrl },
  },
});

export function resolveChain37332Rpc(rpcUrl) {
  return rpcUrl || process.env.UNYKORN_CHAIN_37332_RPC || UNYKORN_CHAIN_37332.rpcUrl;
}

export function makeUnykornChainClient(rpcUrl) {
  const url = resolveChain37332Rpc(rpcUrl);
  return createPublicClient({
    chain: unykornRecordChain,
    transport: http(url, { timeout: 15000 }),
  });
}

function makeTwinWalletClient(privateKey, rpcUrl) {
  const account = privateKeyToAccount(privateKey);
  const url = resolveChain37332Rpc(rpcUrl);
  return createWalletClient({
    account,
    chain: unykornRecordChain,
    transport: http(url, { timeout: 15000 }),
  });
}

/**
 * Build ERC-8004 Digital Twin registration payload & data URI for Chain 37332.
 */
export function buildDigitalTwinPayload(agentSpec, address, baseChainId = BASE_CHAIN_ID) {
  const checksummed = getAddress(address);
  const doc = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    name: `${agentSpec.name} (Digital Twin)`,
    description: agentSpec.description,
    active: true,
    x402Support: true,
    role: agentSpec.role,
    wallet: checksummed,
    digitalTwinOf: `eip155:${baseChainId}:${checksummed}`,
    mirrorChain: `eip155:${UNYKORN_CHAIN_37332.chainId}`,
    tags: [...(agentSpec.tags || []), 'digital-twin', 'chain-37332'],
    services: [
      {
        name: 'x402-buyer-client',
        protocol: 'x402',
        version: '2.0',
        network: `eip155:${baseChainId}`,
      },
      {
        name: 'unykorn-record-twin',
        protocol: 'erc8004',
        version: '1.0',
        network: `eip155:${UNYKORN_CHAIN_37332.chainId}`,
      },
    ],
    supportedTrust: ['reputation', 'x402-receipt', 'unykorn-record-chain'],
  };
  const json = JSON.stringify(doc);
  const dataUri = `data:application/json;base64,${Buffer.from(json, 'utf8').toString('base64')}`;
  return { doc, dataUri };
}

/**
 * Build Chain 37332 ReputationRegistry.giveFeedback calldata and SHA-256 evidence digest.
 */
export function buildChain37332FeedbackTx({
  targetAgentId,
  scoreBps,
  tag1 = 'x402-sweep',
  tag2 = 'digital-twin',
  endpoint,
  evidenceObject,
}) {
  const canonical = JSON.stringify(evidenceObject);
  const feedbackHash = `0x${crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')}`;
  const feedbackURI = `data:application/json;base64,${Buffer.from(canonical, 'utf8').toString('base64')}`;

  const data = encodeFunctionData({
    abi: ERC8004_REPUTATION_ABI,
    functionName: 'giveFeedback',
    args: [
      BigInt(targetAgentId),
      BigInt(scoreBps),
      2,
      tag1,
      tag2,
      endpoint,
      feedbackURI,
      feedbackHash,
    ],
  });

  return {
    to: UNYKORN_CHAIN_37332.reputationRegistry,
    chainId: UNYKORN_CHAIN_37332.chainId,
    data,
    feedbackHash,
    feedbackURI,
    scoreBps: BigInt(scoreBps).toString(),
    args: [
      BigInt(targetAgentId),
      BigInt(scoreBps),
      2,
      tag1,
      tag2,
      endpoint,
      feedbackURI,
      feedbackHash,
    ],
  };
}

/**
 * Read ERC-8004 NFT balance and account nonce on UnyKorn Record Chain 37332.
 */
export async function readTwinStatus37332(client, address) {
  const addr = getAddress(address);
  const [balance, nonce] = await Promise.all([
    client.readContract({
      address: UNYKORN_CHAIN_37332.identityRegistry,
      abi: ERC8004_IDENTITY_ABI,
      functionName: 'balanceOf',
      args: [addr],
    }),
    client.getTransactionCount({ address: addr }),
  ]);
  return { balance, nonce };
}

const ERC8004_REGISTERED_AND_TRANSFER_ABI = [
  {
    type: 'event',
    name: 'Registered',
    inputs: [
      { indexed: true, name: 'agentId', type: 'uint256' },
      { indexed: false, name: 'agentURI', type: 'string' },
      { indexed: true, name: 'owner', type: 'address' },
    ],
  },
  {
    type: 'event',
    name: 'Transfer',
    inputs: [
      { indexed: true, name: 'from', type: 'address' },
      { indexed: true, name: 'to', type: 'address' },
      { indexed: true, name: 'tokenId', type: 'uint256' },
    ],
  },
];

/**
 * Register an agent as a Digital Twin on UnyKorn Record Chain 37332 (zero gas).
 */
export async function registerTwinOn37332({ publicClient, privateKey, agentSpec, address, rpcUrl }) {
  const checksummed = getAddress(address);
  const { doc, dataUri } = buildDigitalTwinPayload(agentSpec, checksummed, BASE_CHAIN_ID);
  const walletClient = makeTwinWalletClient(privateKey, rpcUrl);

  const txHash = await walletClient.writeContract({
    address: UNYKORN_CHAIN_37332.identityRegistry,
    abi: ERC8004_IDENTITY_ABI,
    functionName: 'register',
    args: [dataUri],
    type: 'legacy',
    gasPrice: 0n,
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
  let tokenId = null;
  try {
    const regLogs = parseEventLogs({
      abi: ERC8004_REGISTERED_AND_TRANSFER_ABI,
      logs: receipt.logs,
      eventName: 'Registered',
    });
    const regEvent = regLogs.find((l) => l.args?.agentId !== undefined);
    if (regEvent?.args?.agentId !== undefined) {
      tokenId = regEvent.args.agentId.toString();
    }
  } catch {
    // fallback to Transfer event below
  }
  if (tokenId === null) {
    try {
      const logs = parseEventLogs({
        abi: ERC8004_REGISTERED_AND_TRANSFER_ABI,
        logs: receipt.logs,
        eventName: 'Transfer',
      });
      const mintLog = logs.find(
        (l) =>
          String(l.args?.from || '').toLowerCase() === '0x0000000000000000000000000000000000000000' &&
          String(l.args?.to || '').toLowerCase() === checksummed.toLowerCase()
      );
      if (mintLog?.args?.tokenId !== undefined) {
        tokenId = mintLog.args.tokenId.toString();
      }
    } catch {
      // non-fatal if log parsing yields nothing
    }
  }

  return { txHash, tokenId, twinDoc: doc };
}

/**
 * Submit an on-chain Reputation attestation on UnyKorn Record Chain 37332 (zero gas).
 */
export async function submitFeedbackOn37332({
  publicClient,
  privateKey,
  targetAgentId,
  scoreBps,
  tag1 = 'x402-sweep',
  tag2 = 'digital-twin',
  endpoint,
  evidenceObject,
  rpcUrl,
}) {
  const built = buildChain37332FeedbackTx({
    targetAgentId,
    scoreBps,
    tag1,
    tag2,
    endpoint,
    evidenceObject,
  });
  const walletClient = makeTwinWalletClient(privateKey, rpcUrl);

  const txHash = await walletClient.writeContract({
    address: UNYKORN_CHAIN_37332.reputationRegistry,
    abi: ERC8004_REPUTATION_ABI,
    functionName: 'giveFeedback',
    args: built.args,
    type: 'legacy',
    gasPrice: 0n,
  });

  await publicClient.waitForTransactionReceipt({ hash: txHash, timeout: 120_000 });
  return {
    txHash,
    feedbackHash: built.feedbackHash,
    scoreBps: built.scoreBps,
  };
}

/**
 * Append a zero-PII hash-chained record to the local Chain 37332 mirror ledger.
 */
export function appendTwinLedgerEntry(ledgerPath, entry) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  let prevHash = '0'.repeat(64);
  if (fs.existsSync(ledgerPath)) {
    const lines = fs.readFileSync(ledgerPath, 'utf8').split(/\r?\n/).filter(Boolean);
    if (lines.length > 0) {
      try {
        const last = JSON.parse(lines[lines.length - 1]);
        if (typeof last.entryHash === 'string') prevHash = last.entryHash;
      } catch {
        // ignore corrupt trailing line
      }
    }
  }

  const record = {
    timestamp: entry.timestamp || new Date().toISOString(),
    chainId: UNYKORN_CHAIN_37332.chainId,
    kind: entry.kind,
    summary: entry.summary,
    chain37332TxHash: entry.chain37332TxHash || null,
    details: entry.details || {},
    prevHash,
  };
  const entryHash = crypto.createHash('sha256').update(JSON.stringify(record), 'utf8').digest('hex');
  const full = { ...record, entryHash };
  fs.appendFileSync(ledgerPath, JSON.stringify(full) + '\n', 'utf8');
  return full;
}
