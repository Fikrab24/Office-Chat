# Nightly backup of Office Connect. Everything is written to the Backups folder from storage.json (on the D: drive).
#   1) DATA  : one dated zip with accounts, channels, departments, cases, tickets, library list, settings and ALL messages
#              (data\messages including the archive). Small and fast; the last 30 days are kept.
#   2) FILES : chat uploads and IT Library files are copied additively into  uploads-mirror  and  library-mirror
#              (only new or changed files are copied; nothing is ever deleted from the backup).
# Tip: for real protection against a failed disk, point backupsDir in storage.json to a DIFFERENT disk or a network share.
param([string]$Destination = '', [int]$KeepDays = 30)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$Root = $PSScriptRoot
$LogDir = Join-Path $Root 'logs'; New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir 'backup.log'
function Write-Log([string]$Message) { $l = '[{0}] {1}' -f (Get-Date -Format 's'), $Message; Add-Content -LiteralPath $LogFile -Value $l -Encoding UTF8; Write-Host $l }
function Stop-Backup([string]$Message) { Write-Log ('BACKUP FAILED: ' + $Message); exit 1 }

try {
  $lib = Join-Path $Root 'library'; $upl = Join-Path $Root 'uploads'
  $storageFile = Join-Path $Root 'storage.json'
  if (Test-Path -LiteralPath $storageFile) {
    $st = (Get-Content -LiteralPath $storageFile -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json
    if ($st.libraryDir) { $lib = [string]$st.libraryDir } elseif ($st.library) { $lib = [string]$st.library }
    if ($st.uploadsDir) { $upl = [string]$st.uploadsDir } elseif ($st.uploads) { $upl = [string]$st.uploads }
    if (-not $Destination) { if ($st.backupsDir) { $Destination = [string]$st.backupsDir } elseif ($st.backups) { $Destination = [string]$st.backups } }
  }
  if (-not $Destination) { Stop-Backup 'No backup folder is configured. Run setup-storage.ps1 (it sets backupsDir in storage.json).' }
  $destRoot = [IO.Path]::GetPathRoot($Destination)
  if (-not (Test-Path -LiteralPath $destRoot)) { Stop-Backup "The backup drive $destRoot is not available." }
  New-Item -ItemType Directory -Force -Path $Destination | Out-Null

  $freeGb = $null
  try { $freeGb = [math]::Round(([IO.DriveInfo]::new($destRoot)).AvailableFreeSpace / 1GB, 1) } catch { }
  if ($freeGb -ne $null -and $freeGb -lt 5) { Write-Log "WARNING: only $freeGb GB free on $destRoot. Free some space or change backupsDir." }

  # ---------- 1) data zip ----------
  $stamp = Get-Date -Format 'yyyy-MM-dd_HH-mm'
  $stage = Join-Path $Destination ('_staging-' + $stamp)
  New-Item -ItemType Directory -Force -Path $stage | Out-Null
  try {
    $names = @('accounts.json', 'users.json', 'channels.json', 'departments.json', 'cases.json', 'tickets.json', 'library.json', 'storage.json', 'domain.txt', 'admin-log.txt', 'messages.json')
    foreach ($n in $names) { $p = Join-Path $Root $n; if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $stage $n) } }
    $msgRoot = Join-Path (Join-Path $Root 'data') 'messages'
    if (Test-Path -LiteralPath $msgRoot) { Copy-Item -LiteralPath $msgRoot -Destination (Join-Path $stage 'data-messages') -Recurse }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = Join-Path $Destination ('office-chat-backup-' + $stamp + '.zip')
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip)
    $check = [IO.Compression.ZipFile]::OpenRead($zip)
    try { $count = $check.Entries.Count; if ($count -lt 1) { throw 'The backup archive is empty.' } } finally { $check.Dispose() }
    Write-Log ('Data backup created and verified: ' + $zip + ' (' + $count + ' files, ' + [math]::Round((Get-Item -LiteralPath $zip).Length / 1MB, 1) + ' MB)')
  } finally { if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue } }

  # keep the last N days of data zips
  Get-ChildItem -LiteralPath $Destination -Filter 'office-chat-backup-*.zip' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item -Force

  # ---------- 2) files (additive copies) ----------
  function Sync-Folder([string]$Source, [string]$Target, [string]$Label) {
    if (-not (Test-Path -LiteralPath $Source)) { Write-Log "$Label folder not found ($Source); skipped."; return }
    $s = [IO.Path]::GetFullPath($Source).TrimEnd('\', '/'); $t = [IO.Path]::GetFullPath($Target).TrimEnd('\', '/')
    if ($s -ieq $t -or $t.StartsWith($s + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { Write-Log "$Label : the backup folder is inside the source; skipped."; return }
    New-Item -ItemType Directory -Force -Path $Target | Out-Null
    & robocopy $s $t /E /XO /COPY:DAT /DCOPY:DAT /R:1 /W:1 /XJ /NP /NFL /NDL /NJH /NJS | Out-Null   # codes below 8 mean success
    if ($LASTEXITCODE -ge 8) { throw "$Label copy failed (robocopy code $LASTEXITCODE)." }
    Write-Log "$Label copied to $Target"
  }
  Sync-Folder $upl (Join-Path $Destination 'uploads-mirror') 'Chat uploads'
  Sync-Folder $lib (Join-Path $Destination 'library-mirror') 'IT Library'
  Write-Log 'Backup finished.'
  exit 0
} catch { Stop-Backup $_.Exception.Message }
