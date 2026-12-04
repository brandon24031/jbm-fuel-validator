<#
  Production build: installs deps, applies migrations, builds the standalone
  server and copies the static assets next to it.
  Stops the running app first and starts the scheduled task again afterwards.
#>
param(
  [string]$AppRoot = (Split-Path -Parent $PSScriptRoot),
  [string]$NodeDir = "C:\AutoforceWorkshop\runtime\node"
)
$ErrorActionPreference = "Stop"
$env:Path = "$NodeDir;$env:Path"
Set-Location $AppRoot
& (Join-Path $PSScriptRoot "Stop-FuelValidator.ps1")
npm ci;                       if ($LASTEXITCODE) { throw "npm ci failed" }
npx prisma migrate deploy;    if ($LASTEXITCODE) { throw "migrate failed" }
npm run build;                if ($LASTEXITCODE) { throw "build failed" }
$sa = Join-Path $AppRoot ".next\standalone"
New-Item -ItemType Directory -Force (Join-Path $sa ".next") | Out-Null
robocopy (Join-Path $AppRoot ".next\static") (Join-Path $sa ".next\static") /MIR /NFL /NDL /NJH /NJS | Out-Null
if (Test-Path (Join-Path $AppRoot "public")) { robocopy (Join-Path $AppRoot "public") (Join-Path $sa "public") /MIR /NFL /NDL /NJH /NJS | Out-Null }
Write-Host "Build complete: $sa\server.js"
if (Get-ScheduledTask -TaskName "JBM Fuel Validator" -ErrorAction SilentlyContinue) {
  Start-ScheduledTask -TaskName "JBM Fuel Validator"
  Write-Host "Started task JBM Fuel Validator"
}
