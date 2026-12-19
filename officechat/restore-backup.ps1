# Safe recovery helper. Extracts a backup zip to a staging folder and NEVER overwrites live data.
#   .\restore-backup.ps1 -Archive "D:\OfficeConnect\Backups\office-chat-backup-2026-12-05_02-00.zip"
# The zip holds: the JSON data files and  data-messages\  (all messages, including the archive).
# Chat files and IT Library files are in  uploads-mirror\  and  library-mirror\  next to the zips (copy them back if needed).
param(
  [Parameter(Mandatory = $true)][string]$Archive,
  [string]$Staging = (Join-Path $PSScriptRoot 'recovery-staging')
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Archive -PathType Leaf)) { throw "Backup archive not found: $Archive" }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $Archive).Path)
try { if ($zip.Entries.Count -lt 1) { throw 'The selected backup is empty or invalid.' } } finally { $zip.Dispose() }
if (Test-Path -LiteralPath $Staging) { $Staging = $Staging + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') }
New-Item -ItemType Directory -Force -Path $Staging | Out-Null
[IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $Archive).Path, $Staging)
Write-Host "Backup extracted to: $Staging" -ForegroundColor Green
Write-Host 'Nothing in the live Office Connect folder was overwritten.' -ForegroundColor Yellow
Write-Host 'To restore: stop the task (Stop-ScheduledTask -TaskName OfficeChat), copy the files you need from the staging folder'
Write-Host 'back into the program folder (data-messages\ goes to data\messages\), then start the task again.'
