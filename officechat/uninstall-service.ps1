# Removes the Office Connect background tasks. Data, library, uploads and backups are NOT touched.
$ErrorActionPreference = 'SilentlyContinue'
foreach ($n in @('OfficeChat', 'OfficeChat Backup', 'OfficeChat Watchdog')) {
  Stop-ScheduledTask -TaskName $n
  Unregister-ScheduledTask -TaskName $n -Confirm:$false
}
Write-Host 'Office Connect tasks removed. Your data was not changed.'
