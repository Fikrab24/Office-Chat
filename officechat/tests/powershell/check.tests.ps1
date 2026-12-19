# Runs check-office-connect.ps1 with stand-ins for Task Scheduler. -Expect up|down
param([Parameter(Mandatory = $true)][string]$RepoRoot, [Parameter(Mandatory = $true)][ValidateSet('up', 'down')][string]$Expect)
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) ('oc-check-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory -Path $work | Out-Null
Copy-Item (Join-Path $RepoRoot 'check-office-connect.ps1') $work
foreach ($d in 'lib', 'upl', 'bk') { New-Item -ItemType Directory -Path (Join-Path $work $d) | Out-Null }
Set-Content (Join-Path $work 'node-path.txt') ((Get-Command node).Source); Set-Content (Join-Path $work 'admin.code') 'x'
([ordered]@{ libraryDir = (Join-Path $work 'lib'); uploadsDir = (Join-Path $work 'upl'); backupsDir = (Join-Path $work 'bk') } | ConvertTo-Json) | Set-Content (Join-Path $work 'storage.json')
Set-Content (Join-Path $work 'bk/office-chat-backup-2026-12-09_02-00.zip') 'zip'
function Get-ScheduledTask { param($TaskName) [pscustomobject]@{ State = 'Running'; Triggers = @([pscustomobject]@{ CimClass = [pscustomobject]@{ CimClassName = 'MSFT_TaskBootTrigger' } }); Principal = [pscustomobject]@{ UserId = 'SYSTEM' } } }
function Get-ScheduledTaskInfo { param($TaskName) [pscustomobject]@{ LastRunTime = (Get-Date); LastTaskResult = 0; NextRunTime = (Get-Date).AddHours(1) } }
$out = & (Join-Path $work 'check-office-connect.ps1') 6>&1 | Out-String
$code = $LASTEXITCODE
Write-Host $out
$fail = 0
if ($Expect -eq 'up') {
  if ($code -eq 0 -and $out -match 'Answering on port 3000' -and $out -match 'Everything looks good') { Write-Host 'PASS health check reports a running server as healthy (exit code 0)' } else { Write-Host "FAIL health check for a running server (exit $code)"; $fail++ }
  if ($out -match 'Last data backup') { Write-Host 'PASS health check shows the last backup' } else { Write-Host 'FAIL last backup not shown'; $fail++ }
} else {
  if ($code -eq 1 -and $out -match 'Nothing answers on port 3000') { Write-Host 'PASS health check reports a stopped server as a problem (exit code 1)' } else { Write-Host "FAIL health check for a stopped server (exit $code)"; $fail++ }
}
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
exit $fail
