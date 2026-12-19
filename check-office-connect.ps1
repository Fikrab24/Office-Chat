# Health check for the Office Connect server. Run it any time (and once after a restart of the server):
#   .\check-office-connect.ps1
# It shows: automatic-start tasks, whether the server answers, the D: folders and free space, the last backup, and recent log lines.
$ErrorActionPreference = 'SilentlyContinue'
Set-Location -LiteralPath $PSScriptRoot
$Root = $PSScriptRoot
$problems = 0
function Ok([string]$t) { Write-Host ('  [ OK ]  ' + $t) -ForegroundColor Green }
function Warn([string]$t) { Write-Host ('  [WARN]  ' + $t) -ForegroundColor Yellow }
function Bad([string]$t) { Write-Host ('  [FAIL]  ' + $t) -ForegroundColor Red; $script:problems++ }
function Head([string]$t) { Write-Host ("`n" + $t) -ForegroundColor Cyan }

Head 'Automatic start'
foreach ($n in @('OfficeChat', 'OfficeChat Backup')) {
  $t = Get-ScheduledTask -TaskName $n
  if (-not $t) { Bad "Task '$n' is not installed. Run install-service.ps1 as administrator."; continue }
  $i = Get-ScheduledTaskInfo -TaskName $n
  $trig = @($t.Triggers | ForEach-Object { $_.CimClass.CimClassName -replace 'MSFT_Task|Trigger', '' }) -join ', '
  if ($n -eq 'OfficeChat') {
    if ($t.State -eq 'Running') { Ok "Task '$n' is running (triggers: $trig)" } else { Bad "Task '$n' is $($t.State) (last result $($i.LastTaskResult)). Start it: Start-ScheduledTask -TaskName OfficeChat" }
    if ($trig -notmatch 'Boot') { Warn 'The task has no start-with-Windows trigger. Run install-service.ps1 again.' }
    if ($t.Principal.UserId -ne 'SYSTEM') { Warn "The task runs as '$($t.Principal.UserId)', not SYSTEM." }
  } else { Ok "Task '$n' installed (last run $($i.LastRunTime), result $($i.LastTaskResult), next $($i.NextRunTime))" }
}
$nodeFile = Join-Path $Root 'node-path.txt'
if (Test-Path -LiteralPath $nodeFile) { $nx = (Get-Content -LiteralPath $nodeFile -Raw).Trim(); if (Test-Path -LiteralPath $nx) { Ok "Node.js: $nx" } else { Bad "Node.js not found at $nx" } } else { Warn 'node-path.txt is missing (run install-service.ps1).' }
if (-not (Test-Path -LiteralPath (Join-Path $Root 'admin.code'))) { Bad 'admin.code is missing (run install-service.ps1).' }

Head 'Server'
$secure = (Test-Path -LiteralPath (Join-Path $Root 'certs/cert.pem')) -or (Test-Path -LiteralPath (Join-Path $Root 'certs/server.pfx'))
$port = 3000; if (Test-Path -LiteralPath (Join-Path $Root 'domain.txt')) { if ($secure) { $port = 443 } else { $port = 80 } }
$answer = $null
try {
  $scheme = 'http'; if ($port -eq 443) { $scheme = 'https' }
  if ($port -eq 443) { [Net.ServicePointManager]::ServerCertificateValidationCallback = { $true } }
  $answer = Invoke-RestMethod -Uri ($scheme + '://127.0.0.1:' + $port + '/health') -TimeoutSec 8
} catch { }
if ($answer -and $answer.ok) { Ok ("Answering on port $port, running for " + [math]::Round($answer.uptime / 60) + ' minutes') } else { Bad "Nothing answers on port $port. See logs\server.log below." }

Head 'Storage (D:)'
$storageFile = Join-Path $Root 'storage.json'
if (Test-Path -LiteralPath $storageFile) {
  $st = (Get-Content -LiteralPath $storageFile -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json
  foreach ($pair in @(@('IT Library', $st.libraryDir), @('Chat uploads', $st.uploadsDir), @('Backups', $st.backupsDir))) {
    $label = $pair[0]; $p = [string]$pair[1]
    if (-not $p) { Bad "$label : not configured in storage.json"; continue }
    if (-not (Test-Path -LiteralPath $p)) { Bad "$label : folder not found ($p)"; continue }
    $free = ''; try { $free = ' - ' + [math]::Round(([IO.DriveInfo]::new([IO.Path]::GetPathRoot($p))).AvailableFreeSpace / 1GB, 1) + ' GB free' } catch { }
    if ($p -match '^[cC]:') { Warn "$label : $p is on C:$free" } else { Ok "$label : $p$free" }
  }
} else { Bad 'storage.json is missing. Run setup-storage.ps1.' }

Head 'Backups'
if ($st -and $st.backupsDir -and (Test-Path -LiteralPath $st.backupsDir)) {
  $last = Get-ChildItem -LiteralPath $st.backupsDir -Filter 'office-chat-backup-*.zip' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($last) {
    $age = [math]::Round(((Get-Date) - $last.LastWriteTime).TotalHours, 1)
    if ($age -le 30) { Ok ("Last data backup: $($last.Name) ($age hours ago, " + [math]::Round($last.Length / 1MB, 1) + ' MB)') } else { Bad "Last data backup is $age hours old. Run:  Start-ScheduledTask -TaskName 'OfficeChat Backup'" }
  } else { Warn "No backup yet. Run:  Start-ScheduledTask -TaskName 'OfficeChat Backup'" }
}

Head 'Recent server log'
$log = Join-Path $Root 'logs/server.log'
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 12 | ForEach-Object { Write-Host ('  ' + $_) -ForegroundColor DarkGray } } else { Warn 'No log yet.' }

Write-Host ''
if ($problems -eq 0) { Write-Host 'Everything looks good.' -ForegroundColor Green; exit 0 } else { Write-Host "$problems problem(s) found (see [FAIL] above)." -ForegroundColor Red; exit 1 }
