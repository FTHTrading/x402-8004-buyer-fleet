# Registers all 6 isolated fleet agents as Digital Twins on UnyKorn Record Chain (37332)
# and anchors the latest sweep digest via a temporary Tailscale SSH tunnel to the Besu node.
# Zero gas price. Prompts interactively for CONFIRM and your hidden UnyKorn Wallet Vault passphrase.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$tunnel = Start-Process ssh -ArgumentList '-N','-o','BatchMode=yes','-o','ExitOnForwardFailure=yes','-L','18545:127.0.0.1:8545','ubuntu@100.81.127.25' -PassThru -WindowStyle Hidden
try {
  Start-Sleep -Seconds 4
  node src/runners/sync-twin-37332.mjs --execute --rpc=http://127.0.0.1:18545
} finally {
  if ($tunnel -and -not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force }
}
