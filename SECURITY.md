# Security

Report a vulnerability privately through GitHub private vulnerability reporting for this repository:
https://github.com/FTHTrading/x402-8004-buyer-fleet/security/advisories/new

Please do not open a public issue for security reports. Reports are acknowledged within 3 business days.

## Key-Handling & Isolation Model
- **Isolated buyer wallets:** Each ERC-8004 buyer agent operates with its own isolated wallet and strict per-call spend caps. Never reuse treasury or collector keys in buyer-fleet environments.
- **No secrets in repo:** Private keys and RPC credentials are supplied only at runtime via environment variables (never committed or logged).
- **Non-custodial x402 v2 settlement:** Payments sign EIP-3009 `TransferWithAuthorization` typed-data payloads matching the server's quoted `PAYMENT-REQUIRED` challenge.

## Supported versions
Only the latest `main` branch receives fixes.
