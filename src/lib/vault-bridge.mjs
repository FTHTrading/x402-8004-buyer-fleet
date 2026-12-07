/**
 * UnyKorn Wallet Vault Bridge (~/.unykorn/keygen-vaults).
 *
 * Uses Kevan's existing X25519 + scrypt + AES-256-GCM passphrase-locked vault:
 *  - Creating & sealing new EVM wallets requires NO passphrase and returns PUBLIC info only.
 *  - Opening/signing requires interactive hidden passphrase prompt (never stored in env/files).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { UNYKORN_VAULT_LIB_PATH } from '../config/fleet.mjs';

let cachedVaultLib = null;

export async function loadVaultLib() {
  if (cachedVaultLib) return cachedVaultLib;
  if (!fs.existsSync(UNYKORN_VAULT_LIB_PATH)) {
    throw new Error(`UnyKorn Wallet Vault library not found at ${UNYKORN_VAULT_LIB_PATH}`);
  }
  cachedVaultLib = await import(pathToFileURL(UNYKORN_VAULT_LIB_PATH).href);
  return cachedVaultLib;
}

export async function getVaultStatus() {
  const V = await loadVaultLib();
  return V.status(V.defaultDir());
}

/**
 * Find an active EVM wallet by exact vault label, or create & seal a new one.
 * Returns public metadata only (address, label, file, created). Never touches private key.
 */
export async function ensureSealedEvmWallet({ label, createdBy = 'x402-8004-buyer-fleet' }) {
  const V = await loadVaultLib();
  const dir = V.defaultDir();
  const st = V.status(dir);
  if (!st.initialized) {
    throw new Error(`UnyKorn Wallet Vault at ${dir} is not initialized.`);
  }
  const existing = V.list(dir).find(
    (w) => w.status === 'active' && w.chain === 'evm' && w.label === label
  );
  if (existing) {
    return {
      created: false,
      chain: 'evm',
      address: existing.address,
      label: existing.label,
      file: existing.file,
      lockFingerprint: st.fingerprint,
    };
  }
  const created = V.createWallet('evm', { label, createdBy }, dir);
  return {
    created: true,
    chain: 'evm',
    address: created.address,
    label: created.label,
    file: created.file,
    lockFingerprint: st.fingerprint,
  };
}

export function promptHidden(question) {
  if (!process.stdin.isTTY) {
    return Promise.reject(new Error('Interactive TTY is required for passphrase entry.'));
  }

  // On Windows, use PowerShell's native Read-Host -AsSecureString so typing, backspace,
  // and Ctrl+V / right-click paste are natively masked with '*' and never corrupted by
  // Windows Terminal bracketed-paste ANSI sequences or readline stdin leftovers.
  if (process.platform === 'win32') {
    const cleanPrompt = String(question).replace(/:\s*$/, '').replace(/'/g, "''");
    const psCmd =
      `$s = Read-Host -Prompt '${cleanPrompt}' -AsSecureString; ` +
      `$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); ` +
      `try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringAuto($b)) } ` +
      `finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }`;
    const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
      stdio: ['inherit', 'pipe', 'inherit'],
      encoding: 'utf8',
    });
    if (res.error) return Promise.reject(res.error);
    if (res.status !== 0) return Promise.reject(new Error('Passphrase entry cancelled.'));
    return Promise.resolve(String(res.stdout || ''));
  }

  return new Promise((resolve, reject) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    let value = '';
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
    };

    const onData = (chunk) => {
      const cleaned = chunk.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, '');
      for (const ch of cleaned) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          process.stdout.write('\n');
          reject(new Error('Aborted by user (Ctrl+C).'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    };

    stdin.on('data', onData);
  });
}

/**
 * Verify a candidate passphrase against vault-master.json (trying exact and trimmed,
 * matching vault-check.mjs). Returns the matching passphrase string or throws.
 */
export async function resolveValidVaultPassphrase(candidate) {
  const V = await loadVaultLib();
  const dir = V.defaultDir();
  const variants = [candidate, String(candidate || '').trim()].filter(
    (v, i, a) => v.length > 0 && a.indexOf(v) === i
  );
  for (const v of variants) {
    try {
      V.unlock(dir, v);
      return v;
    } catch {
      // try next variant
    }
  }
  throw new Error('wrong passphrase');
}

/**
 * Prompt up to `maxAttempts` times for the UnyKorn Wallet Vault passphrase and verify against vault-master.json.
 */
export async function promptPassphraseWithRetries(label = 'UnyKorn Wallet Vault', maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const rawPass = await promptHidden(`Enter ${label} passphrase (attempt ${attempt}/${maxAttempts}): `);
    try {
      return await resolveValidVaultPassphrase(rawPass);
    } catch {
      console.error(`Vault did not open (attempt ${attempt}/${maxAttempts}). Vault lock was last updated 2026-11-27 10:23 AM EST.`);
    }
  }
  throw new Error(`Vault did not open after ${maxAttempts} attempts.`);
}

export function promptVisible(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}

/**
 * Unseal a specific EVM wallet private key in memory using Kevan's vault passphrase.
 * Caller MUST never log or persist the returned secret.
 */
export async function unsealEvmPrivateKey(address, passphrase) {
  const V = await loadVaultLib();
  const dir = V.defaultDir();
  const target = String(address || '').toLowerCase();
  const entry = V.list(dir).find(
    (w) => w.status === 'active' && w.chain === 'evm' && String(w.address || '').toLowerCase() === target
  );
  if (!entry) {
    throw new Error(`Active EVM wallet ${address} not found in UnyKorn Wallet Vault (${dir}).`);
  }
  const priv = V.openWallet(entry.file, passphrase, dir);
  if (typeof priv === 'string') return priv;
  if (priv && typeof priv.secret === 'string') return priv.secret;
  throw new Error(`Unexpected vault openWallet return format for ${address}`);
}
