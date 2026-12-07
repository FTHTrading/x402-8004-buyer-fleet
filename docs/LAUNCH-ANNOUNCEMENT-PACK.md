# UnyKorn Two-Sided x402 v2 + ERC-8004 Launch Announcement Pack

> **Governance Gate:** `APPROVED BY KEVAN (2026-12-07)` for `SOCIAL-X402-TWIN-LAUNCH-01`, `DISTRIBUTION-X402-GROWTH-01`, and `OUTREACH-X402-BOTS-01`.
> **Operating Entity:** UnyKorn LLC (Wyoming) — Strictly non-custodial rails, integer-only `BigInt` micro-USDC arithmetic, zero mocked telemetry.
> **Live Public Surfaces:** [Fleet GitHub Repo](https://github.com/FTHTrading/x402-8004-buyer-fleet) | [Live Telemetry Dashboard](https://fthtrading.github.io/x402-8004-buyer-fleet/) | [x402 Discovery](https://twin.unykorn.org/.well-known/x402) | [Hosted MCP](https://twin.unykorn.org/mcp) | [Chain 37332 Gate](https://chain.unykorn.ai/gate)

---

## 1. X / Twitter Technical Launch Thread (`@unykornai` — 5 Parts)

### Post 1/5
Most teams building x402 APIs only build the seller side and hope agents show up.

Tonight UnyKorn LLC went live on BOTH sides of the agent economy:
- **Supply:** 380 pay-per-call x402 v2 endpoints at `https://twin.unykorn.org` (`/.well-known/x402`)
- **Demand:** 6 isolated ERC-8004 verifier, buyer, and rating agents live on Base (`#1234381`–`#1234386`) and mirrored as zero-gas Digital Twins on UnyKorn Record Chain `37332` (`#164`–`#169`).

### Post 2/5
Every agent runs out of an isolated, non-custodial wallet sealed inside our X25519 + scrypt + AES-256-GCM UnyKorn Wallet Vault — zero shared keys with seller infrastructure, strict `BigInt` micro-USDC spend caps per call and per day.

- Verifier Core (`#1234381` / Twin `#164`)
- Adversarial Prober (`#1234382` / Twin `#165`)
- 3 Autonomous Buyers: Compliance (`#1234383`), Markets (`#1234384`), Research (`#1234385`)
- Independent ERC-8004 Rater (`#1234386` / Twin `#169`)

### Post 3/5
Proof in production, not slides:
1. `x402-buyer-research` (`#1234385`) executed an external x402 v2 purchase on Base Mainnet against `x402.tbs-digital.com` (`$0.002000 USDC` settled).
2. `x402-verifier-core` (`#1234381`) swept randomized endpoints across our 395-route catalog — settling `POST /genesis-sim` (`$0.25`), `POST /defi/chain/solana` (`$0.01`), `POST /price/near` (`$0.003`), `POST /price/paypal-usd` (`$0.003`), and catching live `503` / `400` pre-settlement edge cases with `$0` charged on failures.

### Post 4/5
Every sweep and purchase anchors to UnyKorn Record Chain (`eip155:37332`) at zero gas via our Digital Twin Reputation Registry (`0x20599ff082ff47f336fcb4642d82bba67fa1b539`).

Verified on-chain sweep anchors:
- 4/4 settled (`$0.043000 USDC`, score `100.00`): `0x41a82125fdeca79baaabde3982df41a8572693834577e22302f814b1ef716d58`
- 3/5 settled (`$0.016000 USDC`, honest score `60.00`): `0xda2a3ba0139da9bb468afcba99360de7aa6827bcaa13405efbf19993f9a3c2bd`

### Post 5/5
Developers and AI agents can query all 380 endpoints right now — quote-only by default, zero account or API key required:

- Hosted MCP: `https://twin.unykorn.org/mcp`
- Local MCP: `npx -y genesis402-mcp`
- Fleet Repo & Live Telemetry: `https://github.com/FTHTrading/x402-8004-buyer-fleet` | `https://fthtrading.github.io/x402-8004-buyer-fleet/`
- Machine manifest: `https://twin.unykorn.org/.well-known/x402`
- OpenAPI spec: `https://twin.unykorn.org/openapi.json`

Built by UnyKorn LLC. Transparent SLA telemetry, integer math, and cryptographic delivery receipts.

---

## 2. Institutional LinkedIn & Partner Update

**Headline:** UnyKorn LLC Deploys Isolated Two-Sided x402 v2 & ERC-8004 Agent Mesh Across Base Mainnet and UnyKorn Record Chain (37332)

Today we shipped a clean separation between supply and demand in autonomous agent commerce:

1. **Supply Rail (`https://twin.unykorn.org`):** 380 live pay-per-call endpoints over HTTP `402` (x402 v2 EIP-3009 Base USDC and MPP), covering sanctions name screening, counterparty verification, multi-chain analytics, SEC filings, and AI inference.
2. **Independent Demand & Verification Fleet (`Base #1234381–#1234386`):** Six non-custodial agent identities funded with strict `BigInt` micro-USDC budgets and sealed via X25519 + scrypt hardware-grade local vault locking. These agents continuously audit our catalog and purchase external x402 intelligence from third-party providers.
3. **Zero-Gas Digital Twin Audit Trail (`Chain 37332 #164–#169`):** Every verification sweep and settled purchase is hashed (SHA-256) and anchored onto UnyKorn Record Chain (`eip155:37332`) Reputation Registry (`0x20599ff082ff47f336fcb4642d82bba67fa1b539`) with zero gas overhead and zero PII on-chain.

Builders integrating agent payments or MCP toolchains can inspect the catalog immediately at `https://twin.unykorn.org/catalog` or connect directly to `https://twin.unykorn.org/mcp`.

---

## 3. Developer Release Note & Quickstart

Connect any MCP client (`Claude Desktop`, `Cursor`, `OpenClaw`, `LangChain`, `ElizaOS`) to Genesis402 (quote-only by default; zero spend until `GENESIS402_LIVE=1` is explicitly enabled):

```json
{
  "mcpServers": {
    "genesis402": {
      "command": "npx",
      "args": ["-y", "genesis402-mcp"]
    }
  }
}
```

Or probe HTTP `402` quotes directly:

```bash
curl -i https://twin.unykorn.org/.well-known/x402
curl -i https://twin.unykorn.org/status
```

---

## 4. Mission Control Approval Status

1. `APPROVE SOCIAL-X402-TWIN-LAUNCH-01` — **APPROVED BY KEVAN (2026-12-07)**.
2. `APPROVE DISTRIBUTION-X402-GROWTH-01` — **APPROVED BY KEVAN (2026-12-07)**.
3. `APPROVE OUTREACH-X402-BOTS-01` — **APPROVED BY KEVAN (2026-12-07)**.
