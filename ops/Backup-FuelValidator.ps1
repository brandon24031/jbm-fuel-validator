<#
  Nightly backup: pg_dump of the database (custom format) plus a mirror of the
  stored original files. Dumps older than $KeepDays are removed.
  Restore: pg_restore --clean --if-exists -d <database url> <dump file>
#>
param(
  [string]$AppRoot = (Split-Path -Parent $PSScriptRoot),
  [string]$PgBin = "C:\Program Files\PostgreSQL\18\bin",
  [string]$BackupDir = "C:\FuelValidator\backups",
  [int]$KeepDays = 30
)
$ErrorActionPreference = "Stop"
$envVars = @{}
Get-Content (Join-Path $AppRoot ".env") | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"?([^"]*)"?\s*$') { $envVars[$Matches[1]] = $Matches[2] }
}
$url = ($envVars["DATABASE_URL"] -split '\?')[0]   # pg_dump rejects Prisma's ?schema= parameter
$files = $envVars["FILE_STORAGE_PATH"]
New-Item -ItemType Directory -Force (Join-Path $BackupDir "db") | Out-Null
$log = Join-Path $BackupDir "backup.log"
$out = Join-Path $BackupDir ("db\fuel_validator_{0}.dump" -f (Get-Date -Format "yyyyMMdd_HHmmss"))

& (Join-Path $PgBin "pg_dump.exe") --format=custom --no-owner --file="$out" --dbname="$url"
if ($LASTEXITCODE) { "$(Get-Date -Format s)  FAILED pg_dump ($LASTEXITCODE)" | Add-Content $log; exit 1 }
# Verify the dump is readable.
& (Join-Path $PgBin "pg_restore.exe") --list "$out" | Out-Null
if ($LASTEXITCODE) { "$(Get-Date -Format s)  FAILED verify $out" | Add-Content $log; exit 1 }

if ($files -and (Test-Path $files)) {
  robocopy $files (Join-Path $BackupDir "files") /MIR /NFL /NDL /NJH /NJS /R:2 /W:5 | Out-Null
  if ($LASTEXITCODE -ge 8) { "$(Get-Date -Format s)  FAILED file mirror ($LASTEXITCODE)" | Add-Content $log; exit 1 }
}
Get-ChildItem (Join-Path $BackupDir "db") -Filter *.dump | Where-Object LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) | Remove-Item -Force
"$(Get-Date -Format s)  OK $out ($([math]::Round((Get-Item $out).Length / 1KB)) KB)" | Add-Content $log
exit 0
