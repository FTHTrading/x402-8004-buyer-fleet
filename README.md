# UnyKorn x402 + ERC-8004 Isolated Buyer, Verifier & Rater Fleet

Isolated demand-side verification, external x402 purchasing, transparent ERC-8004 reputation attestation, and UnyKorn Record Chain (`eip155:37332`) Digital Twin anchoring for UnyKorn LLC's two-sided agent economy.

## Dual-Chain Fleet Registry (Live on Base `8453` + Chain `37332`)

| Agent ID | Role | Isolated Wallet (BaseScan) | Base `8453` ID | Chain `37332` Twin | Per-Call / Daily Cap |
|---|---|---|---|---|---|
| `x402-verifier-core` | `verifier` | `0x9C17A4d25150D08A59358B80c8988Bb37335531B` | `#1234381` | `#164` | `0.25 / 5.00 USDC` |
| `x402-verifier-redteam` | `redteam` | `0xc67a97620D9a0Ff7B50cDD17694043B24368647b` | `#1234382` | `#165` | `0.10 / 2.00 USDC` |
| `x402-buyer-compliance` | `buyer` | `0x0C44b705b78B207abE7631A2A62634D03193B539` | `#1234383` | `#166` | `0.50 / 5.00 USDC` |
| `x402-buyer-markets` | `buyer` | `0x0584F4163073c4ca9350CBB2699F3B9Cb2ADd6FD` | `#1234384` | `#167` | `0.50 / 5.00 USDC` |
| `x402-buyer-research` | `buyer` | `0x61d1d0785e38692a15D6b71158E147fc58cE947e` | `#1234385` | `#168` | `0.50 / 5.00 USDC` |
| `x402-rater-8004` | `rater` | `0xaa533c0F80cbdaa05C2329809fa30A78BE63A368` | `#1234386` | `#169` | `0.10 / 1.00 USDC` |

Per-agent cards and runbooks live under `agents/<agent-id>/`.

## Core Architectural Invariants
- **Strict Isolation:** Separate repo, separate non-custodial wallets, and distinct ERC-8004 identities with zero shared keys or runtime state against Genesis402 / UnyKorn seller infrastructure.
- **UnyKorn Wallet Vault (`~/.unykorn/keygen-vaults`):** Every wallet is sealed to Kevan's X25519 vault lock (`vault-lib.mjs`). Creating/sealing needs no passphrase; signing requires Kevan's interactive hidden passphrase (`Read-Host -AsSecureString`).
- **Integer-Only Financial Math:** All ETH (`wei`) and USDC (`micro-USDC`, 6 decimals) math uses `BigInt` with explicit per-call and daily caps. Zero floating-point math.
- **Zero-Gas Digital Twin Ledger (`eip155:37332`):** Every verification sweep and external purchase can mirror onto UnyKorn Record Chain `37332` Reputation Registry (`0x20599ff082ff47f336fcb4642d82bba67fa1b539`) at `gasPrice: 0` and append to a SHA-256 hash-chained ledger (`reports/unykorn-chain-37332-ledger.jsonl`).
- **Kevan Hold Rule:** All funding, registration, rating, and outbound publishing commands default to `--dry-run` or Mission Control staging (`APPROVE <id>`).

## Commands
- `npm test` — Run all unit tests (`money`, spend caps, x402 v1/v2 EIP-3009 signing, Chain `37332` twins, external discovery, Base rater tags, nested OpenAPI params).
- `npm run dashboard:build` — Query live Base `8453` + Chain `37332` state and regenerate `dashboard/index.html` (Refractive Alabaster Liquid Glass light theme + Obsidian Dark toggle).
- `npm run balance:check` — Live Base Mainnet balance audit for Desk, Treasury, and all 6 fleet wallets.
- `npm run twin:check-37332` — Read-only audit of all 6 Digital Twins (`#164`–`#169`) on Chain `37332`.
- `npm run sweep:random-probe` — Free randomized 20-route `402`-quote probe across the 395-route catalog (`twin.unykorn.org` + `genesis402.com` + `ai.3fs.app`).
- `.\run-with-37332-tunnel.ps1 node src/runners/sweep-catalog.mjs --pay --random --limit=5 --max-route-usdc=0.02 --max-spend-usdc=0.05 --anchor-37332` — Paid randomized canary sweep with automatic zero-gas Chain `37332` twin anchoring.
- `npm run external:discover` — Discover external third-party x402 Base USDC endpoints (`<= $0.05`).
- `npm run buyer:run -- --agent=x402-buyer-research --url="https://x402.tbs-digital.com/weather/current?city=Atlanta" --pay` — Run an autonomous external x402 buyer call.
- `npm run rate:base -- --dry-run --target-agent-id=<id> --kind=external --url=<url> --status=200 --receipt=true --schema-valid=true` — Build/simulate a transparent receipt-backed Base ERC-8004 Reputation attestation.

## Launch & Distribution
- Live Public Telemetry Dashboard: https://fthtrading.github.io/x402-8004-buyer-fleet/ (`dashboard/index.html`)
- Public GitHub Repository: https://github.com/FTHTrading/x402-8004-buyer-fleet
- Live Supply Discovery Catalog: https://twin.unykorn.org/.well-known/x402 (`https://twin.unykorn.org/mcp`)
- UnyKorn Record Chain Gate: https://chain.unykorn.ai/gate
- Multi-Channel Launch Kit: `docs/LAUNCH-ANNOUNCEMENT-PACK.md`
