#!/usr/bin/env node
/**
 * Provision & seal all 6 isolated x402 + ERC-8004 buyer/verifier/rater EVM wallets
 * inside UnyKorn Wallet Vault (~/.unykorn/keygen-vaults).
 *
 * Safe to run without passphrase: vault-lib.createWallet seals each private key to the
 * vault's X25519 public key and returns PUBLIC metadata only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLEET_SPEC } from '../config/fleet.mjs';
import { ensureSealedEvmWallet, getVaultStatus } from '../lib/vault-bridge.mjs';
import { formatMicroUsdc, formatWeiToEth } from '../lib/money.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'fleet-wallets.json');

async function main() {
  const vault = await getVaultStatus();
  if (!vault.initialized) {
    throw new Error(`UnyKorn Wallet Vault at ${vault.dir} is not initialized.`);
  }

  const agents = [];
  for (const spec of FLEET_SPEC) {
    const wallet = await ensureSealedEvmWallet({
      label: spec.vaultLabel,
      createdBy: 'x402-8004-buyer-fleet',
    });
    agents.push({
      id: spec.id,
      role: spec.role,
      name: spec.name,
      vaultLabel: spec.vaultLabel,
      address: wallet.address,
      vaultFile: path.basename(wallet.file),
      newlyCreated: wallet.created,
      lockFingerprint: wallet.lockFingerprint,
      targetEthWei: spec.targetEthWei.toString(),
      targetEthFormatted: formatWeiToEth(spec.targetEthWei),
      targetUsdcMicro: spec.targetUsdcMicro.toString(),
      targetUsdcFormatted: formatMicroUsdc(spec.targetUsdcMicro),
      perCallCapMicro: spec.perCallCapMicro.toString(),
      dailyCapMicro: spec.dailyCapMicro.toString(),
      erc8004AgentId: null,
    });
  }

  const manifest = {
    schema: 'unykorn-x402-8004-buyer-fleet/1',
    provisionedAt: new Date().toISOString(),
    vaultDir: '~/.unykorn/keygen-vaults',
    vaultFingerprint: vault.fingerprint,
    totalAgents: agents.length,
    agents,
  };

  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(manifest, null, 2));
}

main().catch((err) => {
  console.error('PROVISION_ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
