# Runs any fleet command with an active Tailscale SSH tunnel to UnyKorn Record Chain (37332)
# so --anchor-37332 automatically mirrors purchases, sweeps, and ratings onto Chain 37332 at zero gas.
param(
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$Command
)

$ErrorActionPreference = 'Stop'
if (-not $Command -or $Command.Count -eq 0) {
  throw 'Usage: .\run-with-37332-tunnel.ps1 <command> [args...]'
}

Set-Location $PSScriptRoot
$tunnel = Start-Process ssh -ArgumentList '-N','-o','BatchMode=yes','-o','ExitOnForwardFailure=yes','-L','18545:127.0.0.1:8545','ubuntu@100.81.127.25' -PassThru -WindowStyle Hidden
$prevRpc = $env:UNYKORN_CHAIN_37332_RPC
try {
  $env:UNYKORN_CHAIN_37332_RPC = 'http://127.0.0.1:18545'
  Start-Sleep -Seconds 4
  $exe = $Command[0]
  if ($Command.Count -gt 1) {
    $rest = $Command[1..($Command.Count - 1)]
    & $exe @rest
  } else {
    & $exe
  }
} finally {
  if ($null -ne $prevRpc) { $env:UNYKORN_CHAIN_37332_RPC = $prevRpc } else { Remove-Item Env:UNYKORN_CHAIN_37332_RPC -ErrorAction SilentlyContinue }
  if ($tunnel -and -not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force }
}
