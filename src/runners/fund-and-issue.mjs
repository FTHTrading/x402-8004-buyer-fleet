#!/usr/bin/env node
/**
 * Live Base Mainnet (eip155:8453) Balance Audit, Funding Distributor & ERC-8004 Issuer
 * for the isolated x402 + ERC-8004 Buyer / Verifier / Rater Fleet.
 *
 * Default: --dry-run (safe read-only RPC + gas estimation; zero prompts, zero txs).
 * Execution: --execute requires interactive TTY + hidden UnyKorn Vault passphrase + typed CONFIRM.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createWalletClient,
  fallback,
  getAddress,
  http,
  parseAbi,
  parseSignature,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { base } from 'viem/chains';
import { BASE_CHAIN_ID, BASE_RPCS, CONTRACTS, FLEET_SPEC, SOURCE_WALLETS } from '../config/fleet.mjs';
import { computeDeficit, formatMicroUsdc, formatWeiToEth } from '../lib/money.mjs';
import { buildAgentRegistrationPayload, encodeRegisterAgentCalldata, ERC8004_IDENTITY_ABI } from '../lib/erc8004.mjs';
import { promptHidden, promptVisible, resolveValidVaultPassphrase, unsealEvmPrivateKey } from '../lib/vault-bridge.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'fleet-wallets.json');

const TEST_PAYER = getAddress('0x68ed1E5B90a6262d43335b2E8Aaa668cD0038821');

const ERC20_ABI = parseAbi([
  'function balanceOf(address owner) view returns (uint256)',
  'function transfer(address to, uint256 value) returns (bool)',
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)',
]);

const USDC_EIP712_DOMAIN = {
  name: 'USD Coin',
  version: '2',
  chainId: BASE_CHAIN_ID,
  verifyingContract: CONTRACTS.USDC,
};

const USDC_EIP3009_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

const STARTER_ALLOCATION = Object.freeze({
  'x402-verifier-core':    { ethWei: 200_000_000_000_000n, usdcMicro: 500_000n },
  'x402-verifier-redteam': { ethWei: 200_000_000_000_000n, usdcMicro: 250_000n },
  'x402-buyer-compliance': { ethWei: 200_000_000_000_000n, usdcMicro: 350_000n },
  'x402-buyer-markets':    { ethWei: 200_000_000_000_000n, usdcMicro: 350_000n },
  'x402-buyer-research':   { ethWei: 200_000_000_000_000n, usdcMicro: 350_000n },
  'x402-rater-8004':       { ethWei: 200_000_000_000_000n, usdcMicro: 200_000n },
});

function parseArgs(argv) {
  let execute = false;
  let mode = 'all'; // all | fund | register
  let tier = 'full'; // full | starter
  for (const arg of argv) {
    if (arg === '--execute') execute = true;
    else if (arg === '--dry-run') execute = false;
    else if (arg.startsWith('--mode=')) mode = arg.slice(7).trim().toLowerCase();
    else if (arg.startsWith('--tier=')) tier = arg.slice(7).trim().toLowerCase();
  }
  if (!['all', 'fund', 'register'].includes(mode)) {
    throw new Error(`Invalid --mode="${mode}". Use all, fund, or register.`);
  }
  if (!['full', 'starter'].includes(tier)) {
    throw new Error(`Invalid --tier="${tier}". Use full or starter.`);
  }
  return { execute, mode, tier };
}

function makePublicClient() {
  return createPublicClient({
    chain: base,
    transport: fallback(BASE_RPCS.map((u) => http(u, { timeout: 10000 }))),
  });
}

async function readWalletState(client, address) {
  const addr = getAddress(address);
  const [ethWei, usdcMicro, nonce, erc8004Balance] = await Promise.all([
    client.getBalance({ address: addr }),
    client.readContract({ address: CONTRACTS.USDC, abi: ERC20_ABI, functionName: 'balanceOf', args: [addr] }),
    client.getTransactionCount({ address: addr }),
    client.readContract({
      address: CONTRACTS.ERC8004_IDENTITY_REGISTRY,
      abi: ERC8004_IDENTITY_ABI,
      functionName: 'balanceOf',
      args: [addr],
    }),
  ]);
  return { address: addr, ethWei, usdcMicro, nonce, erc8004Balance };
}

async function main() {
  const { execute, mode, tier } = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error('fleet-wallets.json not found. Run `npm run fleet:provision` first.');
  }

  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const client = makePublicClient();
  const [blockNumber, gasPriceWei] = await Promise.all([
    client.getBlockNumber(),
    client.getGasPrice(),
  ]);

  const [deskState, treasuryState, testPayerState] = await Promise.all([
    readWalletState(client, SOURCE_WALLETS.KEVAN_DESK),
    readWalletState(client, SOURCE_WALLETS.TREASURY),
    readWalletState(client, TEST_PAYER),
  ]);

  let totalEthDeficitWei = 0n;
  let totalUsdcDeficitMicro = 0n;
  const agentStatuses = [];

  for (const agent of manifest.agents) {
    const spec = FLEET_SPEC.find((s) => s.id === agent.id);
    if (!spec) continue;
    const state = await readWalletState(client, agent.address);
    const alloc = tier === 'starter' ? STARTER_ALLOCATION[spec.id] : { ethWei: spec.targetEthWei, usdcMicro: spec.targetUsdcMicro };
    const ethDeficitWei = computeDeficit(alloc.ethWei, state.ethWei);
    const usdcDeficitMicro = computeDeficit(alloc.usdcMicro, state.usdcMicro);
    totalEthDeficitWei += ethDeficitWei;
    totalUsdcDeficitMicro += usdcDeficitMicro;

    const reg = buildAgentRegistrationPayload(spec, state.address);
    const regCalldata = encodeRegisterAgentCalldata(reg.dataUri);

    agentStatuses.push({
      id: spec.id,
      role: spec.role,
      address: state.address,
      vaultLabel: spec.vaultLabel,
      currentEthWei: state.ethWei.toString(),
      currentEth: formatWeiToEth(state.ethWei),
      currentUsdcMicro: state.usdcMicro.toString(),
      currentUsdc: formatMicroUsdc(state.usdcMicro),
      nonce: state.nonce,
      erc8004NftCount: state.erc8004Balance.toString(),
      ethDeficitWei: ethDeficitWei.toString(),
      ethDeficit: formatWeiToEth(ethDeficitWei),
      usdcDeficitMicro: usdcDeficitMicro.toString(),
      usdcDeficit: formatMicroUsdc(usdcDeficitMicro),
      needs8004Registration: state.erc8004Balance === 0n,
      registrationCalldataBytes: (regCalldata.length - 2) / 2,
    });
  }

  const deskRetentionWei = tier === 'starter' ? 400_000_000_000_000n : 2_000_000_000_000_000n;
  const deskEthAvailable = deskState.ethWei > deskRetentionWei ? deskState.ethWei - deskRetentionWei : 0n;
  const ethShortfallAtDesk = computeDeficit(totalEthDeficitWei, deskEthAvailable);

  // In starter tier, if Desk lacks USDC, automatically pull USDC gaslessly via EIP-3009 from Genesis402 test payer
  const useTestPayerForUsdc =
    tier === 'starter' &&
    deskState.usdcMicro < totalUsdcDeficitMicro &&
    testPayerState.usdcMicro >= totalUsdcDeficitMicro;

  const usdcSourceAddress = useTestPayerForUsdc ? testPayerState.address : deskState.address;
  const usdcSourceAvailable = useTestPayerForUsdc ? testPayerState.usdcMicro : deskState.usdcMicro;
  const usdcShortfallAtSource = computeDeficit(totalUsdcDeficitMicro, usdcSourceAvailable);
  const fundingReady = ethShortfallAtDesk === 0n && usdcShortfallAtSource === 0n;

  const summary = {
    ok: true,
    chainId: BASE_CHAIN_ID,
    blockNumber: blockNumber.toString(),
    gasPriceWei: gasPriceWei.toString(),
    executionMode: execute ? 'execute' : 'dry_run',
    mode,
    tier,
    fundingReady,
    usdcFundingSource: useTestPayerForUsdc ? 'Genesis402 test payer (EIP-3009 via Desk gas)' : 'Kevan Desk (direct ERC20)',
    sources: {
      kevanDesk: {
        address: deskState.address,
        ethWei: deskState.ethWei.toString(),
        eth: formatWeiToEth(deskState.ethWei),
        usdcMicro: deskState.usdcMicro.toString(),
        usdc: formatMicroUsdc(deskState.usdcMicro),
      },
      testPayer: {
        address: testPayerState.address,
        ethWei: testPayerState.ethWei.toString(),
        eth: formatWeiToEth(testPayerState.ethWei),
        usdcMicro: testPayerState.usdcMicro.toString(),
        usdc: formatMicroUsdc(testPayerState.usdcMicro),
      },
      treasury: {
        address: treasuryState.address,
        ethWei: treasuryState.ethWei.toString(),
        eth: formatWeiToEth(treasuryState.ethWei),
        usdcMicro: treasuryState.usdcMicro.toString(),
        usdc: formatMicroUsdc(treasuryState.usdcMicro),
      },
    },
    totalsNeeded: {
      ethDeficitWei: totalEthDeficitWei.toString(),
      ethDeficit: formatWeiToEth(totalEthDeficitWei),
      usdcDeficitMicro: totalUsdcDeficitMicro.toString(),
      usdcDeficit: formatMicroUsdc(totalUsdcDeficitMicro),
      deskEthShortfallWei: ethShortfallAtDesk.toString(),
      deskEthShortfall: formatWeiToEth(ethShortfallAtDesk),
      usdcSourceAddress,
      usdcShortfallMicro: usdcShortfallAtSource.toString(),
      usdcShortfall: formatMicroUsdc(usdcShortfallAtSource),
    },
    agents: agentStatuses,
  };

  console.log(JSON.stringify(summary, null, 2));

  if (!execute) return;

  if (!process.stdin.isTTY) {
    throw new Error('--execute requires an interactive TTY for UnyKorn Wallet Vault passphrase entry.');
  }

  if ((mode === 'all' || mode === 'fund') && !fundingReady) {
    throw new Error(
      `Insufficient funds at ${usdcSourceAddress}. Shortfall: ${formatWeiToEth(ethShortfallAtDesk)} and ${formatMicroUsdc(usdcShortfallAtSource)}.`
    );
  }

  const confirm = await promptVisible('Type CONFIRM to authorize live Base Mainnet execution: ');
  if (confirm !== 'CONFIRM') {
    throw new Error('Aborted: CONFIRM not entered.');
  }

  let passphrase = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const rawPass = await promptHidden(`Enter UnyKorn Wallet Vault passphrase (attempt ${attempt}/3): `);
    try {
      passphrase = await resolveValidVaultPassphrase(rawPass);
      break;
    } catch {
      console.error(`Vault did not open (attempt ${attempt}/3). Vault lock was last updated 2026-11-27 10:23 AM EST.`);
    }
  }
  if (!passphrase) {
    throw new Error('Vault did not open after 3 attempts. Test candidates with: node ~/unykorn-control/scripts/vault-check.mjs');
  }

  if (mode === 'all' || mode === 'fund') {
    const deskPriv = await unsealEvmPrivateKey(SOURCE_WALLETS.KEVAN_DESK, passphrase);
    const deskAccount = privateKeyToAccount(deskPriv);
    const deskWallet = createWalletClient({
      account: deskAccount,
      chain: base,
      transport: fallback(BASE_RPCS.map((u) => http(u, { timeout: 15000 }))),
    });

    let testPayerAccount = null;
    if (useTestPayerForUsdc) {
      const tpPriv = await unsealEvmPrivateKey(TEST_PAYER, passphrase);
      testPayerAccount = privateKeyToAccount(tpPriv);
    }

    for (const a of agentStatuses) {
      const ethAmt = BigInt(a.ethDeficitWei);
      if (ethAmt > 0n) {
        const hash = await deskWallet.sendTransaction({ to: a.address, value: ethAmt });
        await client.waitForTransactionReceipt({ hash });
        console.log(`FUNDED_ETH ${a.id} (${a.address}) +${a.ethDeficit} tx=${hash}`);
      }
      const usdcAmt = BigInt(a.usdcDeficitMicro);
      if (usdcAmt > 0n) {
        let hash;
        if (useTestPayerForUsdc && testPayerAccount) {
          const validBefore = BigInt(Math.floor(Date.now() / 1000) + 900);
          const nonce = `0x${crypto.randomBytes(32).toString('hex')}`;
          const sigHex = await testPayerAccount.signTypedData({
            domain: USDC_EIP712_DOMAIN,
            types: USDC_EIP3009_TYPES,
            primaryType: 'TransferWithAuthorization',
            message: {
              from: TEST_PAYER,
              to: a.address,
              value: usdcAmt,
              validAfter: 0n,
              validBefore,
              nonce,
            },
          });
          const { v, r, s } = parseSignature(sigHex);
          hash = await deskWallet.writeContract({
            address: CONTRACTS.USDC,
            abi: ERC20_ABI,
            functionName: 'transferWithAuthorization',
            args: [TEST_PAYER, a.address, usdcAmt, 0n, validBefore, nonce, Number(v), r, s],
          });
        } else {
          hash = await deskWallet.writeContract({
            address: CONTRACTS.USDC,
            abi: ERC20_ABI,
            functionName: 'transfer',
            args: [a.address, usdcAmt],
          });
        }
        await client.waitForTransactionReceipt({ hash });
        console.log(`FUNDED_USDC ${a.id} (${a.address}) +${a.usdcDeficit} tx=${hash}`);
      }
    }
  }

  if (mode === 'all' || mode === 'register') {
    for (const a of agentStatuses) {
      if (!a.needs8004Registration) {
        console.log(`SKIP_8004 ${a.id} already holds ERC-8004 identity NFT`);
        continue;
      }
      const spec = FLEET_SPEC.find((s) => s.id === a.id);
      const agentPriv = await unsealEvmPrivateKey(a.address, passphrase);
      const agentAccount = privateKeyToAccount(agentPriv);
      const agentWallet = createWalletClient({
        account: agentAccount,
        chain: base,
        transport: fallback(BASE_RPCS.map((u) => http(u, { timeout: 15000 }))),
      });
      const reg = buildAgentRegistrationPayload(spec, a.address);
      const hash = await agentWallet.writeContract({
        address: CONTRACTS.ERC8004_IDENTITY_REGISTRY,
        abi: ERC8004_IDENTITY_ABI,
        functionName: 'register',
        args: [reg.dataUri],
      });
      await client.waitForTransactionReceipt({ hash });
      console.log(`REGISTERED_8004 ${a.id} (${a.address}) tx=${hash}`);
    }
  }
}

main().catch((err) => {
  console.error('FUND_ISSUE_ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
