<#
  Runs the JBM Fuel Validator in production and keeps it running:
    - the Next.js standalone server on 127.0.0.1:$Port
    - its own ngrok agent (config outside the repo, it holds the authtoken)
  Either process is restarted if it exits. Started at boot by the
  "JBM Fuel Validator" scheduled task.
#>
param(
  [string]$AppRoot = (Split-Path -Parent $PSScriptRoot),
  [string]$NodePath = "C:\AutoforceWorkshop\runtime\node\node.exe",
  [string]$NgrokPath = "C:\Users\Administrator\.local\bin\ngrok.exe",
  [string]$NgrokConfig = "C:\FuelValidator\secrets\ngrok.yml",
  [int]$Port = 3060,
  [string]$LogDir = "C:\FuelValidator\logs"
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $LogDir | Out-Null
$log = Join-Path $LogDir "supervisor.log"
function Write-Log($m) { "$(Get-Date -Format s)  $m" | Add-Content -Path $log }

# Load .env into the process environment (KEY=VALUE, optional quotes, # comments).
Get-Content (Join-Path $AppRoot ".env") | ForEach-Object {
  if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$') {
    $v = $Matches[2].Trim()
    if ($v.Length -ge 2 -and (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'")))) { $v = $v.Substring(1, $v.Length - 2) }
    [Environment]::SetEnvironmentVariable($Matches[1], $v, "Process")
  }
}
$env:NODE_ENV = "production"
$env:PORT = "$Port"
$env:HOSTNAME = "127.0.0.1"
$env:COOKIE_SECURE = "true"

$server = Join-Path $AppRoot ".next\standalone\server.js"
if (-not (Test-Path $server)) { Write-Log "missing $server - run ops\Build-FuelValidator.ps1"; exit 1 }

# Clear out a previous run's children (stopping the task ends only this script, not what it started).
& (Join-Path $PSScriptRoot "Stop-FuelValidator.ps1") -ChildrenOnly -Port $Port -NgrokConfig $NgrokConfig

function Start-App {
  Start-Process -FilePath $NodePath -ArgumentList "`"$server`"" -WorkingDirectory (Split-Path $server) -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $LogDir "app.out.log") -RedirectStandardError (Join-Path $LogDir "app.err.log") -PassThru
}
function Start-Tunnel {
  Start-Process -FilePath $NgrokPath -ArgumentList "start --all --config `"$NgrokConfig`" --log `"$(Join-Path $LogDir 'ngrok.log')`" --log-format logfmt" -WindowStyle Hidden -PassThru
}

Write-Log "supervisor starting (port $Port)"
$app = Start-App;    Write-Log "app started pid $($app.Id)"
Start-Sleep -Seconds 3
$tun = Start-Tunnel; Write-Log "ngrok started pid $($tun.Id)"
try {
  while ($true) {
    Start-Sleep -Seconds 10
    if ($app.HasExited) { Write-Log "app exited ($($app.ExitCode)); restarting"; $app = Start-App; Write-Log "app pid $($app.Id)" }
    if ($tun.HasExited) { Write-Log "ngrok exited ($($tun.ExitCode)); restarting"; Start-Sleep -Seconds 5; $tun = Start-Tunnel; Write-Log "ngrok pid $($tun.Id)" }
  }
} finally {
  foreach ($p in @($app, $tun)) { if ($p -and -not $p.HasExited) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } }
  Write-Log "supervisor stopped"
}
