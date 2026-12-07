/**
 * Isolated x402 + ERC-8004 Buyer, Verifier & Rater Fleet Configuration.
 *
 * Non-negotiable invariants:
 *  - Strictly separate wallets and ERC-8004 identities from Genesis402 / UnyKorn seller infra.
 *  - Integer-only financial math (BigInt micro-USDC 1e-6 and wei 1e-18; zero floats).
 *  - Non-custodial: every wallet is sealed in UnyKorn Wallet Vault (~/.unykorn/keygen-vaults)
 *    under Kevan's passphrase lock.
 */
import os from 'node:os';
import path from 'node:path';

export const BASE_CHAIN_ID = 8453;

export const BASE_RPCS = [
  'https://mainnet.base.org',
  'https://base-rpc.publicnode.com',
  'https://base.llamarpc.com',
  'https://1rpc.io/base',
];

export const CONTRACTS = Object.freeze({
  USDC: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  ERC8004_IDENTITY_REGISTRY: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
  ERC8004_REPUTATION_REGISTRY: '0x8004BAa17C55a88189AE136b182e5fdA19dE9b63',
});

export const UNYKORN_CHAIN_37332 = Object.freeze({
  chainId: 37332,
  name: 'UnyKorn Record Chain',
  rpcUrl: 'https://proof.unykorn.org/api/evm',
  explorerUrl: 'https://explorer.unykorn.org/',
  identityRegistry: '0x13047a858cf02bea3ab1dfced675ecb800cb4451',
  reputationRegistry: '0x20599ff082ff47f336fcb4642d82bba67fa1b539',
  validationRegistry: '0xc9b24e186bebcf0d5737afa0b1ce84fa3773442a',
});

export const SOURCE_WALLETS = Object.freeze({
  KEVAN_DESK: '0x05b8D5f54aD106AFa8f48AA9F832bECd3C5be944',
  TREASURY: '0x7d9a65d06dcc435a52D5880C6310Bd6E96c156DB',
});

export const UNYKORN_VAULT_LIB_PATH = path.join(
  os.homedir(),
  'GitHub_Audit',
  'UnyKorn-X402-aws',
  'tools',
  'keygen',
  'vault-lib.mjs'
);

export const CATALOG_TARGETS = Object.freeze([
  {
    id: 'twin-openapi',
    name: 'UnyKorn Genesis402 Rail (380 routes)',
    type: 'openapi',
    url: 'https://twin.unykorn.org/openapi.json',
    baseUrl: 'https://twin.unykorn.org',
  },
  {
    id: 'genesis402-openapi',
    name: 'Genesis402 OpenAPI Catalog',
    type: 'openapi',
    url: 'https://genesis402.com/openapi.json',
    baseUrl: 'https://genesis402.com',
  },
  {
    id: 'twin-status',
    name: 'Twin UnyKorn Status',
    type: 'status',
    url: 'https://twin.unykorn.org/status',
    baseUrl: 'https://twin.unykorn.org',
  },
  {
    id: '3fs-x402',
    name: '3FS AI Well-Known x402',
    type: 'well-known-x402',
    url: 'https://ai.3fs.app/.well-known/x402.json',
    baseUrl: 'https://ai.3fs.app',
  },
]);

/**
 * 6 isolated fleet agents.
 * All ETH targets are in wei (BigInt) and all USDC targets/caps are in micro-USDC (BigInt, 6 decimals).
 */
export const FLEET_SPEC = Object.freeze([
  {
    id: 'x402-verifier-core',
    role: 'verifier',
    name: 'UnyKorn Independent x402 Verifier Core',
    vaultLabel: 'x402-fleet: x402-verifier-core',
    description: 'Independent x402 v1/v2 catalog sweeper, 402 quote validator, and EIP-3009 settlement verifier.',
    targetEthWei: 2_000_000_000_000_000n,      // 0.0020 ETH
    targetUsdcMicro: 5_000_000n,               // 5.00 USDC
    perCallCapMicro: 250_000n,                 // 0.25 USDC max per endpoint test
    dailyCapMicro: 5_000_000n,                 // 5.00 USDC max per day
    tags: ['x402', 'verifier', 'qa', 'base'],
  },
  {
    id: 'x402-verifier-redteam',
    role: 'redteam',
    name: 'UnyKorn Independent x402 Adversarial Prober',
    vaultLabel: 'x402-fleet: x402-verifier-redteam',
    description: 'Adversarial edge-case prober testing expired authorizations, underpayment rejection, and replay guards.',
    targetEthWei: 2_000_000_000_000_000n,      // 0.0020 ETH
    targetUsdcMicro: 2_000_000n,               // 2.00 USDC
    perCallCapMicro: 100_000n,                 // 0.10 USDC max per call
    dailyCapMicro: 2_000_000n,                 // 2.00 USDC max per day
    tags: ['x402', 'security', 'redteam', 'base'],
  },
  {
    id: 'x402-buyer-compliance',
    role: 'buyer',
    name: 'UnyKorn Autonomous Buyer — Compliance & Counterparty',
    vaultLabel: 'x402-fleet: x402-buyer-compliance',
    description: 'Autonomous x402 buyer acquiring sanctions screening, counterparty reports, entity lookups, and SEC financials.',
    targetEthWei: 2_000_000_000_000_000n,      // 0.0020 ETH
    targetUsdcMicro: 5_000_000n,               // 5.00 USDC
    perCallCapMicro: 500_000n,                 // 0.50 USDC max per call
    dailyCapMicro: 5_000_000n,                 // 5.00 USDC max per day
    tags: ['x402', 'buyer', 'compliance', 'kyb', 'base'],
  },
  {
    id: 'x402-buyer-markets',
    role: 'buyer',
    name: 'UnyKorn Autonomous Buyer — Markets & On-Chain',
    vaultLabel: 'x402-fleet: x402-buyer-markets',
    description: 'Autonomous x402 buyer acquiring wallet briefs, token briefs, DeFi yields, and multi-chain scans.',
    targetEthWei: 2_000_000_000_000_000n,      // 0.0020 ETH
    targetUsdcMicro: 5_000_000n,               // 5.00 USDC
    perCallCapMicro: 500_000n,                 // 0.50 USDC max per call
    dailyCapMicro: 5_000_000n,                 // 5.00 USDC max per day
    tags: ['x402', 'buyer', 'markets', 'defi', 'base'],
  },
  {
    id: 'x402-buyer-research',
    role: 'buyer',
    name: 'UnyKorn Autonomous Buyer — Web & Academic Research',
    vaultLabel: 'x402-fleet: x402-buyer-research',
    description: 'Autonomous x402 buyer acquiring web extraction, structured JSON extraction, WHOIS, and paper search.',
    targetEthWei: 2_000_000_000_000_000n,      // 0.0020 ETH
    targetUsdcMicro: 5_000_000n,               // 5.00 USDC
    perCallCapMicro: 500_000n,                 // 0.50 USDC max per call
    dailyCapMicro: 5_000_000n,                 // 5.00 USDC max per day
    tags: ['x402', 'buyer', 'research', 'extraction', 'base'],
  },
  {
    id: 'x402-rater-8004',
    role: 'rater',
    name: 'UnyKorn Independent ERC-8004 Reputation Attester',
    vaultLabel: 'x402-fleet: x402-rater-8004',
    description: 'Publishes verifiable ERC-8004 Reputation Registry attestations backed by signed x402 delivery receipts.',
    targetEthWei: 2_000_000_000_000_000n,      // 0.0020 ETH
    targetUsdcMicro: 1_000_000n,               // 1.00 USDC
    perCallCapMicro: 100_000n,                 // 0.10 USDC max per call
    dailyCapMicro: 1_000_000n,                 // 1.00 USDC max per day
    tags: ['erc8004', 'reputation', 'attestation', 'base'],
  },
]);
