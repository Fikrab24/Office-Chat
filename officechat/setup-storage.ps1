# Puts the big folders on the D: drive and records them in storage.json.
#   IT Library    D:\OfficeChat\library
#   Chat uploads  D:\OfficeChat\uploads
#   Backups       D:\OfficeConnect\Backups
# Safe to run again. It only COPIES (never deletes or overwrites newer files), and if storage.json already points to
# folders on the same drive it keeps them, so nothing is moved needlessly.
param(
  [string]$Root = 'D:\',            # the drive (or folder) that should hold the data
  [string]$Library = '',            # optional explicit folders
  [string]$Uploads = '',
  [string]$Backups = ''
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Test-Path -LiteralPath $Root)) { throw "The drive $Root is not available. Connect or unlock it, then run this again. (Nothing was changed.)" }
$rootFull = [IO.Path]::GetFullPath($Root)
$driveRoot = [IO.Path]::GetPathRoot($rootFull)

$configPath = Join-Path $PSScriptRoot 'storage.json'
$cfg = $null
if (Test-Path -LiteralPath $configPath) { $cfg = (Get-Content -LiteralPath $configPath -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json }
function Pick([string]$Explicit, $Current, [string]$Default) {
  if ($Explicit) { return $Explicit }
  if ($Current -and ([IO.Path]::GetPathRoot([string]$Current) -ieq $driveRoot)) { return [string]$Current }   # already on the right drive: keep it
  return $Default
}
$curLib = $null; $curUp = $null; $curBk = $null
if ($cfg) {
  if ($cfg.libraryDir) { $curLib = $cfg.libraryDir } elseif ($cfg.library) { $curLib = $cfg.library }
  if ($cfg.uploadsDir) { $curUp = $cfg.uploadsDir } elseif ($cfg.uploads) { $curUp = $cfg.uploads }
  if ($cfg.backupsDir) { $curBk = $cfg.backupsDir } elseif ($cfg.backups) { $curBk = $cfg.backups }
}
$targetLib = Pick $Library $curLib ([IO.Path]::GetFullPath((Join-Path $rootFull 'OfficeChat/library')))
$targetUp  = Pick $Uploads $curUp  ([IO.Path]::GetFullPath((Join-Path $rootFull 'OfficeChat/uploads')))
$targetBk  = Pick $Backups $curBk  ([IO.Path]::GetFullPath((Join-Path $rootFull 'OfficeConnect/Backups')))
foreach ($d in @($targetLib, $targetUp, $targetBk)) { New-Item -ItemType Directory -Force -Path $d | Out-Null }

function Copy-Additive([string]$Source, [string]$Destination, [string]$Label) {
  if (-not $Source -or -not (Test-Path -LiteralPath $Source)) { return }
  $src = [IO.Path]::GetFullPath($Source).TrimEnd('\', '/'); $dst = [IO.Path]::GetFullPath($Destination).TrimEnd('\', '/')
  if ($src -ieq $dst) { return }
  Write-Host "Copying $Label : $src  ->  $dst"
  & robocopy $src $dst /E /XO /COPY:DAT /DCOPY:DAT /R:2 /W:2 /XJ /NP /NFL /NDL | Out-Host   # never /MIR: nothing is ever deleted
  if ($LASTEXITCODE -ge 8) { throw "Copying the $Label failed (robocopy code $LASTEXITCODE). The original files are untouched at $src." }
}
# Old locations: wherever storage.json used to point, plus the folders inside the application folder.
Copy-Additive $curLib $targetLib 'IT Library'
Copy-Additive (Join-Path $PSScriptRoot 'library') $targetLib 'IT Library (application folder)'
Copy-Additive $curUp $targetUp 'chat uploads'
Copy-Additive (Join-Path $PSScriptRoot 'uploads') $targetUp 'chat uploads (application folder)'

# Write storage.json (UTF-8 without BOM). Keep a dated copy of the old one.
if (Test-Path -LiteralPath $configPath) { Copy-Item -LiteralPath $configPath -Destination ($configPath + '.backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
$json = ([ordered]@{ libraryDir = $targetLib; uploadsDir = $targetUp; backupsDir = $targetBk } | ConvertTo-Json)
[IO.File]::WriteAllText($configPath, $json, (New-Object System.Text.UTF8Encoding($false)))

# Check that every file listed in the IT Library is really there.
$libJson = Join-Path $PSScriptRoot 'library.json'
if (Test-Path -LiteralPath $libJson) {
  $items = (Get-Content -LiteralPath $libJson -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json
  $missing = 0
  foreach ($it in @($items)) { if ($it.file -and $it.file.url) { if (-not (Test-Path -LiteralPath (Join-Path $targetLib (Split-Path $it.file.url -Leaf)))) { $missing++ } } }
  if ($missing -gt 0) { Write-Warning "$missing IT Library item(s) listed in library.json were not found in $targetLib. Look for the files in the old library folder and copy them over." }
  else { Write-Host ('All ' + @($items).Count + ' IT Library items found in ' + $targetLib) -ForegroundColor Green }
}
Write-Host "`nStorage configuration (storage.json):" -ForegroundColor Green
Write-Host "  IT Library   : $targetLib"
Write-Host "  Chat uploads : $targetUp"
Write-Host "  Backups      : $targetBk"
Write-Host 'Original folders were not deleted. Remove old copies only after you have checked the application.' -ForegroundColor Yellow
