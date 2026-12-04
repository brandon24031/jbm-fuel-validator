<#
  Registers the two scheduled tasks (run once, as Administrator):
    "JBM Fuel Validator"          - at boot, runs the app on 127.0.0.1:3060 + its ngrok tunnel, restarts on failure
    "JBM Fuel Validator - Backup" - daily 02:15, pg_dump + mirror of stored files to C:\FuelValidator\backups
#>
$root = Split-Path -Parent $PSScriptRoot

# Stop any copy started by hand so the task can own the port and the tunnel.
& (Join-Path $PSScriptRoot "Stop-FuelValidator.ps1")
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest

$a1 = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$root\ops\Start-FuelValidator.ps1`""
$s1 = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName "JBM Fuel Validator" -Description "JBM Fuel Validator web app (port 3060) + its ngrok tunnel" -Action $a1 -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Settings $s1 -Force | Out-Null

$a2 = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$root\ops\Backup-FuelValidator.ps1`""
$s2 = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Hours 2) -StartWhenAvailable -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "JBM Fuel Validator - Backup" -Description "Nightly pg_dump + stored files mirror for JBM Fuel Validator" -Action $a2 -Trigger (New-ScheduledTaskTrigger -Daily -At "02:15") -Principal $principal -Settings $s2 -Force | Out-Null

Start-ScheduledTask -TaskName "JBM Fuel Validator"
Get-ScheduledTask -TaskName "JBM Fuel Validator*" | Format-Table TaskName, State -AutoSize
