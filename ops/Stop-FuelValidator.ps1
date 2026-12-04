<#
  Stops the JBM Fuel Validator: the scheduled task / supervisor, the app on
  127.0.0.1:$Port and this app's own ngrok agent. Other ngrok agents on the
  machine are left alone (matched by this app's config path only).
  -ChildrenOnly is used by the supervisor at start-up to clear stale processes.
#>
param(
  [switch]$ChildrenOnly,
  [int]$Port = 3060,
  [string]$NgrokConfig = "C:\FuelValidator\secrets\ngrok.yml"
)
if (-not $ChildrenOnly) {
  Stop-ScheduledTask -TaskName "JBM Fuel Validator" -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" |
    Where-Object { $_.CommandLine -like "*Start-FuelValidator.ps1*" -and $_.ProcessId -ne $PID } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
Get-CimInstance Win32_Process -Filter "Name='ngrok.exe'" |
  Where-Object { $_.CommandLine -like "*$NgrokConfig*" } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
