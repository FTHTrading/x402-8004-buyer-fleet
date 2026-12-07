# UnyKorn Independent ERC-8004 Reputation Attester

- **Agent ID:** x402-rater-8004 (rater)
- **Isolated Wallet:** 0xaa533c0F80cbdaa05C2329809fa30A78BE63A368 (sealed in UnyKorn Wallet Vault)
- **Base (8453) ERC-8004 ID:** #1234386
- **UnyKorn Record Chain (37332) Twin ID:** #169
- **Caps:** 0.100000 USDC / call, 1.000000 USDC / day

## Quick Run
`powershell
node src/runners/rate-8004-base.mjs --dry-run --target-agent-id=1208849 --kind=canary --url=https://twin.unykorn.org/genesis-sim --status=200
`
