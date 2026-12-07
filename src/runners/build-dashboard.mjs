#!/usr/bin/env node
/**
 * Builds the institutional dual-theme live telemetry dashboard at dashboard/index.html.
 *
 * Reads ONLY verified live Base Mainnet (eip155:8453) & UnyKorn Record Chain (eip155:37332)
 * RPC state plus actual local artifacts (fleet-wallets.json, reports/unykorn-chain-37332-ledger.jsonl,
 * reports/sweep-pay-latest.json, reports/external-x402-targets.json). Zero mocked production data.
 *
 * Themes:
 *  - Default (light-first): Refractive Alabaster Liquid Glass
 *  - Toggle (dark-second):  Obsidian Vault & Molten Copper / Chrome
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, fallback, getAddress, http, parseAbi } from 'viem';
import { base } from 'viem/chains';
import { BASE_RPCS, CONTRACTS, UNYKORN_CHAIN_37332 } from '../config/fleet.mjs';
import { formatMicroUsdc, formatWeiToEth } from '../lib/money.mjs';
import { makeUnykornChainClient, readTwinStatus37332 } from '../lib/unykorn-chain.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'fleet-wallets.json');
const REPORTS_DIR = path.join(ROOT, 'reports');
const LEDGER_PATH = path.join(REPORTS_DIR, 'unykorn-chain-37332-ledger.jsonl');
const SWEEP_PAY_PATH = path.join(REPORTS_DIR, 'sweep-pay-latest.json');
const SWEEP_PROBE_PATH = path.join(REPORTS_DIR, 'sweep-probe-latest.json');
const EXTERNAL_PATH = path.join(REPORTS_DIR, 'external-x402-targets.json');
const DASHBOARD_PATH = path.join(ROOT, 'dashboard', 'index.html');

const ERC20_ABI = parseAbi(['function balanceOf(address owner) view returns (uint256)']);

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortHex(hex, head = 6, tail = 4) {
  const s = String(hex || '');
  if (s.length <= head + tail + 3) return s;
  return `${s.slice(0, head)}...${s.slice(-tail)}`;
}

function verifyLedgerChain(entries) {
  let prev = '0'.repeat(64);
  let validCount = 0;
  for (const e of entries) {
    if (e.prevHash !== prev) break;
    const { entryHash, ...rest } = e;
    const expected = crypto.createHash('sha256').update(JSON.stringify(rest), 'utf8').digest('hex');
    if (expected !== entryHash) break;
    validCount++;
    prev = entryHash;
  }
  return { total: entries.length, validCount, intact: validCount === entries.length && entries.length > 0 };
}

function readJsonIfExists(p) {
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

async function main() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error('fleet-wallets.json not found. Run `npm run fleet:provision` first.');
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));

  const baseClient = createPublicClient({
    chain: base,
    transport: fallback(BASE_RPCS.map((u) => http(u, { timeout: 12000 }))),
  });
  const twinClient = makeUnykornChainClient();

  const [baseBlock, twinBlock, twinGasPrice] = await Promise.all([
    baseClient.getBlockNumber(),
    twinClient.getBlockNumber(),
    twinClient.getGasPrice(),
  ]);

  let totalEthWei = 0n;
  let totalUsdcMicro = 0n;
  const agents = [];

  for (const a of manifest.agents) {
    const addr = getAddress(a.address);
    const [ethWei, usdcMicro, baseNonce, twinState] = await Promise.all([
      baseClient.getBalance({ address: addr }),
      baseClient.readContract({
        address: CONTRACTS.USDC,
        abi: ERC20_ABI,
        functionName: 'balanceOf',
        args: [addr],
      }),
      baseClient.getTransactionCount({ address: addr }),
      readTwinStatus37332(twinClient, addr),
    ]);
    totalEthWei += ethWei;
    totalUsdcMicro += usdcMicro;

    agents.push({
      id: a.id,
      role: a.role,
      name: a.name,
      address: addr,
      baseAgentId: a.erc8004AgentId,
      baseTxHash: a.base8004TxHash || null,
      twinAgentId: a.chain37332AgentId,
      twinTxHash: a.chain37332TxHash || null,
      ethFormatted: formatWeiToEth(ethWei),
      usdcFormatted: formatMicroUsdc(usdcMicro),
      baseNonce,
      twinNonce: twinState.nonce,
      perCallCapFormatted: formatMicroUsdc(BigInt(a.perCallCapMicro)),
      dailyCapFormatted: formatMicroUsdc(BigInt(a.dailyCapMicro)),
    });
  }

  const ledgerEntries = fs.existsSync(LEDGER_PATH)
    ? fs
        .readFileSync(LEDGER_PATH, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const ledgerCheck = verifyLedgerChain(ledgerEntries);

  const sweepPay = readJsonIfExists(SWEEP_PAY_PATH);
  const sweepProbe = readJsonIfExists(SWEEP_PROBE_PATH);
  const externalTargets = readJsonIfExists(EXTERNAL_PATH);
  const builtAt = new Date().toISOString();

  const catalogRoutes = sweepProbe?.discoveredTotal ?? sweepPay?.discoveredTotal ?? 0;
  const externalPayable = externalTargets?.payableUnderCapCount ?? 0;
  const externalList = Array.isArray(externalTargets?.payableUnderCap)
    ? externalTargets.payableUnderCap.slice(0, 10)
    : [];
  const sweepResults = Array.isArray(sweepPay?.results) ? sweepPay.results : [];

  const agentRowsHtml = agents
    .map(
      (a) => `
        <tr>
          <td>
            <div class="agent-id">${esc(a.id)}</div>
            <div class="sub-meta">${esc(a.name)}</div>
          </td>
          <td><span class="pill role-${esc(a.role)}">${esc(a.role)}</span></td>
          <td>
            <div class="mono-cell">
              <a class="ext-link" href="https://basescan.org/address/${esc(a.address)}" target="_blank" rel="noopener">${esc(shortHex(a.address, 8, 6))}</a>
              <button class="copy-btn" type="button" data-copy="${esc(a.address)}" title="Copy address">Copy</button>
            </div>
          </td>
          <td class="num">
            ${a.baseAgentId ? `<span class="badge-ok">#${esc(a.baseAgentId)}</span>` : '<span class="badge-muted">Pending</span>'}
            <div class="sub-meta">nonce ${esc(a.baseNonce)}</div>
          </td>
          <td class="num">
            ${a.twinAgentId ? `<span class="badge-twin">#${esc(a.twinAgentId)}</span>` : '<span class="badge-muted">Pending</span>'}
            <div class="sub-meta">nonce ${esc(a.twinNonce)}</div>
          </td>
          <td class="num">
            <div>${esc(a.usdcFormatted)}</div>
            <div class="sub-meta">${esc(a.ethFormatted)}</div>
          </td>
          <td class="num">
            <div>${esc(a.perCallCapFormatted)}</div>
            <div class="sub-meta">${esc(a.dailyCapFormatted)} / day</div>
          </td>
        </tr>`
    )
    .join('\n');

  const sweepRowsHtml = sweepResults.length
    ? sweepResults
        .map((r) => {
          const okClass = r.paid && r.ok ? 'badge-ok' : r.status >= 400 ? 'badge-warn' : 'badge-muted';
          const statusLabel = r.paid && r.ok ? `${r.status} PAID` : r.status ? `${r.status} REFUSED` : 'SKIPPED';
          const micro = r.amountMicro ? formatMicroUsdc(BigInt(r.amountMicro)) : '0.000000 USDC';
          return `
            <tr data-filter-row="${esc((r.path + ' ' + r.method + ' ' + statusLabel).toLowerCase())}">
              <td><span class="pill">${esc(r.method)}</span></td>
              <td class="mono">${esc(r.path)}</td>
              <td><span class="${okClass}">${esc(statusLabel)}</span></td>
              <td class="num">${esc(micro)}</td>
              <td class="num">${r.scoreBps ? esc(`${r.scoreBps} / 10000`) : '--'}</td>
              <td class="num">${r.latencyMs != null ? esc(`${r.latencyMs} ms`) : '--'}</td>
            </tr>`;
        })
        .join('\n')
    : '<tr><td colspan="6" class="empty-cell">No paid sweep file recorded yet.</td></tr>';

  const ledgerRowsHtml = ledgerEntries.length
    ? ledgerEntries
        .slice()
        .reverse()
        .map(
          (e) => `
          <div class="ledger-item">
            <div class="ledger-head">
              <span class="pill">${esc(e.kind)}</span>
              <span class="sub-meta mono">${esc(e.timestamp)}</span>
            </div>
            <div class="ledger-summary">${esc(e.summary)}</div>
            <div class="ledger-meta">
              <span>Tx: <span class="mono">${esc(shortHex(e.chain37332TxHash, 10, 8))}</span>
                ${e.chain37332TxHash ? `<button class="copy-btn" type="button" data-copy="${esc(e.chain37332TxHash)}">Copy</button>` : ''}
              </span>
              <span>Entry SHA-256: <span class="mono">${esc(shortHex(e.entryHash, 10, 8))}</span></span>
            </div>
          </div>`
        )
        .join('\n')
    : '<div class="empty-cell">No Chain 37332 ledger entries yet.</div>';

  const externalRowsHtml = externalList.length
    ? externalList
        .map(
          (x) => `
          <tr>
            <td><span class="pill">${esc(x.method)}</span></td>
            <td class="mono break">${esc(x.url)}</td>
            <td class="num">${esc(x.amountFormatted || '--')}</td>
            <td class="num">v${esc(x.x402Version ?? 2)}</td>
            <td class="num">${esc(x.latencyMs ?? '--')} ms</td>
          </tr>`
        )
        .join('\n')
    : '<tr><td colspan="5" class="empty-cell">Run `npm run external:discover` to populate external targets.</td></tr>';

  const html = `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>UnyKorn x402 + ERC-8004 Dual-Chain Fleet Telemetry</title>
  <style>
    :root, [data-theme="light"] {
      --bg-canvas: #f6f4ef;
      --bg-radial-1: rgba(180, 83, 9, 0.08);
      --bg-radial-2: rgba(15, 23, 42, 0.06);
      --glass-bg: rgba(255, 255, 255, 0.72);
      --glass-strong: rgba(255, 255, 255, 0.88);
      --glass-border: rgba(18, 21, 28, 0.11);
      --glass-highlight: rgba(255, 255, 255, 0.9);
      --text-primary: #11151d;
      --text-secondary: #4a5568;
      --accent: #b45309;
      --accent-soft: rgba(180, 83, 9, 0.11);
      --ok-fg: #047857;
      --ok-bg: rgba(4, 120, 87, 0.11);
      --twin-fg: #1d4ed8;
      --twin-bg: rgba(29, 78, 216, 0.1);
      --warn-fg: #b45309;
      --warn-bg: rgba(180, 83, 9, 0.12);
      --shadow: 0 18px 42px -20px rgba(17, 21, 29, 0.18);
    }

    [data-theme="dark"] {
      --bg-canvas: #080a0f;
      --bg-radial-1: rgba(217, 119, 6, 0.16);
      --bg-radial-2: rgba(148, 163, 184, 0.09);
      --glass-bg: rgba(16, 20, 29, 0.76);
      --glass-strong: rgba(22, 27, 39, 0.9);
      --glass-border: rgba(203, 213, 225, 0.14);
      --glass-highlight: rgba(255, 255, 255, 0.06);
      --text-primary: #f1f5f9;
      --text-secondary: #94a3b8;
      --accent: #f59e0b;
      --accent-soft: rgba(245, 158, 11, 0.15);
      --ok-fg: #34d399;
      --ok-bg: rgba(52, 211, 153, 0.14);
      --twin-fg: #93c5fd;
      --twin-bg: rgba(147, 197, 253, 0.14);
      --warn-fg: #fbbf24;
      --warn-bg: rgba(251, 191, 36, 0.15);
      --shadow: 0 22px 48px -20px rgba(0, 0, 0, 0.75);
    }

    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
      color: var(--text-primary);
      background-color: var(--bg-canvas);
      background-image:
        radial-gradient(circle at 12% 8%, var(--bg-radial-1), transparent 42%),
        radial-gradient(circle at 88% 12%, var(--bg-radial-2), transparent 45%);
      min-height: 100vh;
      line-height: 1.45;
      transition: background-color 0.25s ease, color 0.25s ease;
    }

    .shell {
      max-width: 1320px;
      margin: 0 auto;
      padding: 28px 22px 56px;
    }

    .topbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      margin-bottom: 24px;
      padding: 18px 22px;
      border-radius: 18px;
      background: var(--glass-strong);
      border: 1px solid var(--glass-border);
      box-shadow: inset 0 1px 0 var(--glass-highlight), var(--shadow);
      backdrop-filter: blur(18px);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .brand-mark {
      width: 40px;
      height: 40px;
      border-radius: 11px;
      background: var(--accent-soft);
      border: 1px solid var(--accent);
      display: grid;
      place-items: center;
      color: var(--accent);
      flex-shrink: 0;
    }

    h1 {
      font-size: 1.22rem;
      letter-spacing: -0.02em;
      margin: 0;
      font-weight: 700;
    }

    .subtitle {
      font-size: 0.84rem;
      color: var(--text-secondary);
      margin-top: 2px;
    }

    .controls {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    .status-chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 7px 12px;
      border-radius: 999px;
      font-size: 0.78rem;
      font-weight: 600;
      background: var(--ok-bg);
      color: var(--ok-fg);
      border: 1px solid transparent;
    }

    .theme-btn {
      appearance: none;
      border: 1px solid var(--glass-border);
      background: var(--glass-bg);
      color: var(--text-primary);
      padding: 8px 14px;
      border-radius: 10px;
      font-size: 0.82rem;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.15s ease, border-color 0.15s ease;
    }
    .theme-btn:hover { border-color: var(--accent); transform: translateY(-1px); }

    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
      gap: 14px;
      margin-bottom: 22px;
    }

    .kpi-card {
      padding: 16px 18px;
      border-radius: 16px;
      background: var(--glass-bg);
      border: 1px solid var(--glass-border);
      box-shadow: inset 0 1px 0 var(--glass-highlight), var(--shadow);
      backdrop-filter: blur(18px);
    }

    .kpi-label {
      font-size: 0.73rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary);
      font-weight: 600;
    }

    .kpi-value {
      font-size: 1.38rem;
      font-weight: 700;
      margin: 6px 0 3px;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.02em;
    }

    .kpi-note {
      font-size: 0.78rem;
      color: var(--text-secondary);
    }

    .panel {
      margin-bottom: 20px;
      padding: 20px 22px;
      border-radius: 18px;
      background: var(--glass-bg);
      border: 1px solid var(--glass-border);
      box-shadow: inset 0 1px 0 var(--glass-highlight), var(--shadow);
      backdrop-filter: blur(18px);
    }

    .panel-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      flex-wrap: wrap;
      gap: 12px;
      margin-bottom: 14px;
    }

    h2 {
      font-size: 1rem;
      margin: 0;
      font-weight: 700;
      letter-spacing: -0.01em;
    }

    .split-grid {
      display: grid;
      grid-template-columns: 1.25fr 1fr;
      gap: 18px;
    }

    @media (max-width: 980px) {
      .split-grid { grid-template-columns: 1fr; }
    }

    .table-wrap { overflow-x: auto; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.85rem;
    }
    th {
      text-align: left;
      font-size: 0.72rem;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-secondary);
      padding: 10px 10px;
      border-bottom: 1px solid var(--glass-border);
      font-weight: 600;
    }
    td {
      padding: 11px 10px;
      border-bottom: 1px solid var(--glass-border);
      vertical-align: top;
    }
    tr:last-child td { border-bottom: none; }
    .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    th.num { text-align: right; }

    .agent-id { font-weight: 650; }
    .sub-meta { font-size: 0.75rem; color: var(--text-secondary); margin-top: 2px; }
    .mono, .mono-cell { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.8rem; }
    .mono-cell { display: inline-flex; align-items: center; gap: 6px; }
    .break { word-break: break-all; }

    .pill {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 0.72rem;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      background: var(--accent-soft);
      color: var(--accent);
    }
    .badge-ok {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 0.74rem;
      font-weight: 650;
      background: var(--ok-bg);
      color: var(--ok-fg);
    }
    .badge-twin {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 0.74rem;
      font-weight: 650;
      background: var(--twin-bg);
      color: var(--twin-fg);
    }
    .badge-warn {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 6px;
      font-size: 0.74rem;
      font-weight: 650;
      background: var(--warn-bg);
      color: var(--warn-fg);
    }
    .badge-muted { color: var(--text-secondary); font-size: 0.78rem; }

    .ext-link { color: var(--text-primary); text-decoration: none; border-bottom: 1px dashed var(--glass-border); }
    .ext-link:hover { color: var(--accent); border-bottom-color: var(--accent); }

    .copy-btn {
      appearance: none;
      border: 1px solid var(--glass-border);
      background: transparent;
      color: var(--text-secondary);
      border-radius: 6px;
      padding: 2px 7px;
      font-size: 0.7rem;
      cursor: pointer;
    }
    .copy-btn:hover { color: var(--accent); border-color: var(--accent); }

    .search-input {
      border: 1px solid var(--glass-border);
      background: var(--glass-strong);
      color: var(--text-primary);
      border-radius: 9px;
      padding: 7px 11px;
      font-size: 0.82rem;
      min-width: 220px;
    }

    .ledger-list { display: flex; flex-direction: column; gap: 10px; max-height: 440px; overflow-y: auto; }
    .ledger-item {
      padding: 12px 14px;
      border-radius: 12px;
      background: var(--glass-strong);
      border: 1px solid var(--glass-border);
    }
    .ledger-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
    .ledger-summary { font-size: 0.85rem; font-weight: 600; margin-bottom: 6px; }
    .ledger-meta { display: flex; flex-wrap: wrap; gap: 12px; font-size: 0.75rem; color: var(--text-secondary); }
    .empty-cell { text-align: center; color: var(--text-secondary); padding: 20px; }
    .footer-note {
      margin-top: 18px;
      font-size: 0.76rem;
      color: var(--text-secondary);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
    }
  </style>
</head>
<body>
  <main class="shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2"></polygon>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
        </div>
        <div>
          <h1>UnyKorn x402 + ERC-8004 Dual-Chain Fleet Telemetry</h1>
          <div class="subtitle">Isolated Demand-Side Verifiers, Autonomous Buyers, &amp; Digital Twin Audit Ledger (Base 8453 + UnyKorn 37332)</div>
        </div>
      </div>
      <div class="controls">
        <a class="theme-btn" style="text-decoration:none" href="https://github.com/FTHTrading/x402-8004-buyer-fleet" target="_blank" rel="noopener">GitHub Repo</a>
        <a class="theme-btn" style="text-decoration:none" href="https://twin.unykorn.org/.well-known/x402" target="_blank" rel="noopener">x402 Catalog</a>
        <a class="theme-btn" style="text-decoration:none" href="https://twin.unykorn.org/mcp" target="_blank" rel="noopener">Hosted MCP</a>
        <a class="theme-btn" style="text-decoration:none" href="https://chain.unykorn.ai/gate" target="_blank" rel="noopener">Chain 37332 Gate</a>
        <span class="status-chip">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><circle cx="5" cy="5" r="5"></circle></svg>
          LIVE RPC VERIFIED · ${esc(builtAt)}
        </span>
        <button id="themeToggle" class="theme-btn" type="button">Switch to Obsidian Dark</button>
      </div>
    </header>

    <section class="kpi-grid">
      <article class="kpi-card">
        <div class="kpi-label">Base Mainnet (eip155:8453)</div>
        <div class="kpi-value">#${esc(baseBlock.toString())}</div>
        <div class="kpi-note">6 ERC-8004 identities live</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">UnyKorn Record Chain (37332)</div>
        <div class="kpi-value">#${esc(twinBlock.toString())}</div>
        <div class="kpi-note">Gas price ${esc(twinGasPrice.toString())} wei · 6 twins (#164–#169)</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">Fleet Live Capital</div>
        <div class="kpi-value">${esc(formatMicroUsdc(totalUsdcMicro))}</div>
        <div class="kpi-note">${esc(formatWeiToEth(totalEthWei))} gas across 6 wallets</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">Catalog Coverage</div>
        <div class="kpi-value">${esc(catalogRoutes)} routes</div>
        <div class="kpi-note">twin.unykorn.org + genesis402 + 3fs</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">Chain 37332 Proof Ledger</div>
        <div class="kpi-value">${esc(ledgerCheck.validCount)} / ${esc(ledgerCheck.total)}</div>
        <div class="kpi-note">${ledgerCheck.intact ? 'SHA-256 hash chain intact' : 'Verify hash chain'}</div>
      </article>
      <article class="kpi-card">
        <div class="kpi-label">External x402 Targets</div>
        <div class="kpi-value">${esc(externalPayable)} ready</div>
        <div class="kpi-note">Third-party Base USDC (&le; $0.05)</div>
      </article>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Isolated Dual-Chain Fleet (UnyKorn Wallet Vault Fingerprint: ${esc(manifest.vaultFingerprint)})</h2>
        <span class="badge-twin">Non-Custodial · BigInt Spend Caps · Zero Shared Seller Keys</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Agent</th>
              <th>Role</th>
              <th>Vault Wallet (BaseScan)</th>
              <th class="num">Base 8004 ID</th>
              <th class="num">Chain 37332 Twin</th>
              <th class="num">Live Balance</th>
              <th class="num">Spend Caps</th>
            </tr>
          </thead>
          <tbody>
            ${agentRowsHtml}
          </tbody>
        </table>
      </div>
    </section>

    <section class="split-grid">
      <article class="panel">
        <div class="panel-head">
          <h2>Latest Paid Canary Sweep (${sweepPay ? esc(sweepPay.checkedAt) : 'Not Run'})</h2>
          <input id="sweepFilter" class="search-input" type="search" placeholder="Filter routes or status...">
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Method</th>
                <th>Endpoint</th>
                <th>Outcome</th>
                <th class="num">Quoted / Paid</th>
                <th class="num">Score</th>
                <th class="num">Latency</th>
              </tr>
            </thead>
            <tbody id="sweepTableBody">
              ${sweepRowsHtml}
            </tbody>
          </table>
        </div>
      </article>

      <article class="panel">
        <div class="panel-head">
          <h2>Chain 37332 Immutable Proof Ledger</h2>
          <span class="${ledgerCheck.intact ? 'badge-ok' : 'badge-warn'}">${ledgerCheck.intact ? 'HASH CHAIN VERIFIED' : 'CHECK CHAIN'}</span>
        </div>
        <div class="ledger-list">
          ${ledgerRowsHtml}
        </div>
      </article>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Verified External Third-Party x402 Targets (Coinbase CDP Discovery &le; $0.05 USDC)</h2>
        <span class="sub-meta">Excludes UnyKorn origins · Ready for external buyer agents (#1234383–#1234385)</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Method</th>
              <th>External Resource URL</th>
              <th class="num">Quote</th>
              <th class="num">Protocol</th>
              <th class="num">Latency</th>
            </tr>
          </thead>
          <tbody>
            ${externalRowsHtml}
          </tbody>
        </table>
      </div>
    </section>

    <footer class="footer-note">
      <span>UnyKorn LLC · Strictly Non-Custodial Software Infrastructure · Integer Micro-USDC Arithmetic Only · <a class="ext-link" href="https://github.com/FTHTrading/x402-8004-buyer-fleet" target="_blank" rel="noopener">GitHub</a> · <a class="ext-link" href="https://twin.unykorn.org/.well-known/x402" target="_blank" rel="noopener">x402 Manifest</a> · <a class="ext-link" href="https://twin.unykorn.org/mcp" target="_blank" rel="noopener">Hosted MCP</a> · <a class="ext-link" href="https://chain.unykorn.ai/gate" target="_blank" rel="noopener">Record Chain Gate</a></span>
      <span>Base Identity Registry: <span class="mono">${esc(CONTRACTS.ERC8004_IDENTITY_REGISTRY)}</span> · Chain 37332 Registry: <span class="mono">${esc(UNYKORN_CHAIN_37332.identityRegistry)}</span></span>
    </footer>
  </main>

  <script>
    (function () {
      var root = document.documentElement;
      var btn = document.getElementById('themeToggle');
      var saved = null;
      try { saved = localStorage.getItem('unykorn_fleet_theme'); } catch (e) {}
      if (saved === 'dark' || saved === 'light') root.setAttribute('data-theme', saved);

      function syncBtn() {
        var dark = root.getAttribute('data-theme') === 'dark';
        btn.textContent = dark ? 'Switch to Refractive Alabaster' : 'Switch to Obsidian Dark';
      }
      syncBtn();

      btn.addEventListener('click', function () {
        var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        try { localStorage.setItem('unykorn_fleet_theme', next); } catch (e) {}
        syncBtn();
      });

      document.addEventListener('click', function (ev) {
        var t = ev.target;
        if (!t || !t.matches('.copy-btn')) return;
        var val = t.getAttribute('data-copy');
        if (!val || !navigator.clipboard) return;
        navigator.clipboard.writeText(val).then(function () {
          var prev = t.textContent;
          t.textContent = 'Copied';
          setTimeout(function () { t.textContent = prev; }, 1200);
        });
      });

      var filterInput = document.getElementById('sweepFilter');
      var tbody = document.getElementById('sweepTableBody');
      if (filterInput && tbody) {
        filterInput.addEventListener('input', function () {
          var q = String(filterInput.value || '').trim().toLowerCase();
          var rows = tbody.querySelectorAll('tr[data-filter-row]');
          for (var i = 0; i < rows.length; i++) {
            var txt = rows[i].getAttribute('data-filter-row') || '';
            rows[i].style.display = !q || txt.indexOf(q) !== -1 ? '' : 'none';
          }
        });
      }
    })();
  </script>
</body>
</html>
`;

  fs.mkdirSync(path.dirname(DASHBOARD_PATH), { recursive: true });
  fs.writeFileSync(DASHBOARD_PATH, html, 'utf8');
  console.log(
    JSON.stringify(
      {
        ok: true,
        dashboardPath: DASHBOARD_PATH,
        builtAt,
        baseBlock: baseBlock.toString(),
        twinBlock: twinBlock.toString(),
        totalUsdcFormatted: formatMicroUsdc(totalUsdcMicro),
        totalEthFormatted: formatWeiToEth(totalEthWei),
        ledgerEntries: ledgerEntries.length,
        ledgerIntact: ledgerCheck.intact,
        externalPayable,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('DASHBOARD_BUILD_ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
