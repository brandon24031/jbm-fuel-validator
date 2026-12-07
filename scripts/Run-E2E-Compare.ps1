<#
  End-to-end test of the comparison workflow against a THROWAWAY database, without touching the live app.

    powershell -ExecutionPolicy Bypass -File scripts\Run-E2E-Compare.ps1

  - Reads .env for the connection; uses the same server with the database name fuel_validator_e2e
    (it must exist and belong to the app's role; it is wiped and rebuilt on every run).
  - Builds this working copy into %TEMP%\fv-e2e-compare\app (never the repo's .next, which production serves).
  - Uploaded files and the seeded admin password go to %TEMP%\fv-e2e-compare, not C:\FuelValidator.
  - Runs scripts\e2e-compare.ts against the app on 127.0.0.1:3092, then stops it.
#>
$ErrorActionPreference = "Continue"
$Repo = Split-Path $PSScriptRoot -Parent
$Work = Join-Path $env:TEMP "fv-e2e-compare"
$App = Join-Path $Work "app"
$Port = 3092

function Fail($msg) { Write-Host "STOPPED: $msg" -ForegroundColor Red; exit 1 }

# --- environment: .env, then point everything at throwaway locations -------------------------------
foreach ($line in Get-Content (Join-Path $Repo ".env")) {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$') { Set-Item -Path "env:$($matches[1])" -Value ($matches[2].Trim('"').Trim("'")) }
}
$prod = $env:DATABASE_URL
$env:DATABASE_URL = $prod -replace '/fuel_validator(?=\?|$)', '/fuel_validator_e2e'
if (-not $prod -or $env:DATABASE_URL -eq $prod -or $env:DATABASE_URL -notmatch '/fuel_validator_e2e') { Fail "could not derive the e2e database URL from DATABASE_URL in .env" }
$env:FILE_STORAGE_PATH = Join-Path $Work "files"
$env:SECRETS_DIR = Join-Path $Work "secrets"
$env:CROSSCHECK_WORKER = "off"
$env:COOKIE_SECURE = "false"
$env:NODE_ENV = "production"
New-Item -ItemType Directory -Force $Work, $env:FILE_STORAGE_PATH, $env:SECRETS_DIR | Out-Null

Push-Location $Repo
try {
  # --- fresh e2e database -------------------------------------------------------------------------
  Write-Host "== Resetting fuel_validator_e2e"
  node -e "const pg=require('pg');const c=new pg.Client({connectionString:process.env.DATABASE_URL});c.connect().then(()=>c.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;')).then(()=>c.end()).catch(e=>{console.error(e.message);process.exit(1)})"
  if ($LASTEXITCODE -ne 0) { Fail "could not reset fuel_validator_e2e (does it exist, owned by the app's role?)" }
  npx prisma migrate deploy
  if ($LASTEXITCODE -ne 0) { Fail "migrations failed" }
  npx tsx prisma/seed.ts
  if ($LASTEXITCODE -ne 0) { Fail "seed failed" }

  # --- build a copy of this working tree (not the live .next) -------------------------------------
  Write-Host "== Building the app in $App"
  if (Test-Path $App) { cmd /c rmdir /s /q "$App" }
  robocopy $Repo $App /E /XD .next node_modules sample_data .git /XF .env tsconfig.tsbuildinfo /NFL /NDL /NJH /NJS /NP | Out-Null
  New-Item -ItemType Junction -Path (Join-Path $App "node_modules") -Target (Join-Path $Repo "node_modules") | Out-Null
  Push-Location $App
  npx prisma generate | Out-Null
  npx next build --webpack
  $built = $LASTEXITCODE
  Pop-Location
  if ($built -ne 0) { Fail "build failed" }

  # --- start, test, stop --------------------------------------------------------------------------
  Write-Host "== Starting the app on 127.0.0.1:$Port"
  $server = Start-Process -FilePath "cmd.exe" -ArgumentList "/c npx next start -p $Port -H 127.0.0.1 > `"$Work\server.log`" 2>&1" -WorkingDirectory $App -PassThru -WindowStyle Hidden
  $up = $false
  for ($i = 0; $i -lt 60 -and -not $up; $i++) {
    Start-Sleep -Seconds 2
    try { Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/login" -TimeoutSec 5 | Out-Null; $up = $true } catch { }
  }
  if (-not $up) { taskkill /PID $server.Id /T /F | Out-Null; Get-Content "$Work\server.log" -Tail 30; Fail "the app did not start" }

  $env:BASE_URL = "http://127.0.0.1:$Port"
  $env:APP_DIR = $App
  npx tsx scripts/e2e-compare.ts
  $result = $LASTEXITCODE
  taskkill /PID $server.Id /T /F | Out-Null
  Write-Host ""
  if ($result -eq 0) { Write-Host "E2E COMPARISON: ALL PASSED" -ForegroundColor Green } else { Write-Host "E2E COMPARISON: FAILURES (server log: $Work\server.log)" -ForegroundColor Red }
  exit $result
}
finally {
  Pop-Location
}
