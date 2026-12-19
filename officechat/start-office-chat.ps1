# Office Connect launcher.
#   .\start-office-chat.ps1            asks for the administrator code and runs in this window (for testing)
#   .\start-office-chat.ps1 -Service   used by the Windows startup task: waits for the D: drive, starts the server,
#                                       and starts it again if it ever stops
param([switch]$Service)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$Root = $PSScriptRoot
$LogDir = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir 'server.log'

function Write-Log([string]$Message) {
  $line = '[{0}] {1}' -f (Get-Date -Format 's'), $Message
  Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
  if (-not $Service) { Write-Host $line }
}

# Only one launcher at a time (a double-click while the background task runs must not start a second server).
$script:mutex = $null
try {
  $created = $false
  $script:mutex = New-Object System.Threading.Mutex($true, 'Global\OfficeConnectLauncher', [ref]$created)
  if (-not $created) {
    Write-Log 'Another Office Connect launcher is already running; this one exits.'
    if (-not $Service) { Write-Host 'Office Connect is already running in the background.' -ForegroundColor Yellow }
    exit 0
  }
} catch { Write-Log ('Could not create the single-instance lock (' + $_.Exception.Message + '); continuing.') }

# The exact Node.js used by the background task (the task runs as SYSTEM, which has no user PATH).
$nodeFile = Join-Path $Root 'node-path.txt'
$nodeExe = $null
if (Test-Path -LiteralPath $nodeFile) { $nodeExe = (Get-Content -LiteralPath $nodeFile -Raw).Trim() }
if (-not $nodeExe -or -not (Test-Path -LiteralPath $nodeExe)) {
  $found = Get-Command node -ErrorAction SilentlyContinue
  if ($found) { $nodeExe = $found.Source }
}
if (-not $nodeExe -or -not (Test-Path -LiteralPath $nodeExe)) {
  Write-Log 'Node.js was not found. Run install-service.ps1 as administrator.'
  throw 'Node.js was not found. Run install-service.ps1 as administrator.'
}

# Administrator code (the server will not start without a strong one).
$domain = ''
if (Test-Path -LiteralPath (Join-Path $Root 'domain.txt')) { $domain = (Get-Content -LiteralPath (Join-Path $Root 'domain.txt') -Raw).Trim() }
$adminFile = Join-Path $Root 'admin.code'
if (Test-Path -LiteralPath $adminFile) { $env:ADMIN_CODE = (Get-Content -LiteralPath $adminFile -Raw).Trim() }
elseif ($Service) { Write-Log 'admin.code is missing. Run install-service.ps1 again.'; throw 'admin.code is missing. Run install-service.ps1 again.' }
else {
  $sec = Read-Host 'Administrator code' -AsSecureString
  $env:ADMIN_CODE = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}

# Storage folders (IT Library and chat uploads) come from storage.json; the server reads the same file.
$libraryDir = ''; $uploadsDir = ''
$storageFile = Join-Path $Root 'storage.json'
if (Test-Path -LiteralPath $storageFile) {
  $st = (Get-Content -LiteralPath $storageFile -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json
  if ($st.libraryDir) { $libraryDir = [string]$st.libraryDir } elseif ($st.library) { $libraryDir = [string]$st.library }
  if ($st.uploadsDir) { $uploadsDir = [string]$st.uploadsDir } elseif ($st.uploads) { $uploadsDir = [string]$st.uploads }
  if ($libraryDir) { $env:LIBRARY_DIR = $libraryDir }
  if ($uploadsDir) { $env:UPLOADS_DIR = $uploadsDir }
}

# After a reboot the D: drive can take a moment (or an encrypted drive needs unlocking). Wait for it instead of
# giving up, and never fall back to writing big files on C:.
function Wait-ForFolder([string]$Path, [string]$Label) {
  if (-not $Path) { return }
  $driveRoot = [IO.Path]::GetPathRoot($Path)
  $waited = 0
  while (-not (Test-Path -LiteralPath $driveRoot)) {
    if (-not $Service) { throw "The drive $driveRoot for the $Label is not available. Connect it and try again." }
    if ($waited % 60 -eq 0) { Write-Log "Waiting for drive $driveRoot ($Label)..." }
    Start-Sleep -Seconds 5; $waited += 5
  }
  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -ItemType Directory -Force -Path $Path | Out-Null
    Write-Log "WARNING: the $Label folder $Path was missing and has been created empty. Check that the drive holds the expected data."
  }
}
Wait-ForFolder $libraryDir 'IT Library'
Wait-ForFolder $uploadsDir 'chat uploads'

$secure = (Test-Path -LiteralPath (Join-Path $Root 'certs/cert.pem')) -or (Test-Path -LiteralPath (Join-Path $Root 'certs/server.pfx'))
if ($domain) {
  $env:APP_DOMAIN = $domain
  if ($secure) { $env:PORT = '443'; $env:HTTP_PORT = '80' } else { $env:PORT = '80' }
}
$env:NODE_ENV = 'production'

if (-not $Service) {
  Write-Log 'Starting Office Connect (testing mode: close this window to stop it).'
  & $nodeExe server.js
  exit $LASTEXITCODE
}

# ---- background mode: keep the server running forever ----
$ErrorActionPreference = 'Continue'   # node writes normal messages to stderr; that must not stop the loop
$delay = 5
while ($true) {
  if ((Test-Path -LiteralPath $LogFile) -and ((Get-Item -LiteralPath $LogFile).Length -gt 10MB)) { Move-Item -LiteralPath $LogFile -Destination (Join-Path $LogDir 'server.old.log') -Force }
  # Never start a broken server.js: check it first and fall back to the last copy that worked.
  & $nodeExe --check server.js 2>$null
  if ($LASTEXITCODE -eq 0) { Copy-Item -LiteralPath 'server.js' -Destination 'server.last-good.js' -Force }
  elseif (Test-Path -LiteralPath 'server.last-good.js') {
    Write-Log 'server.js has an error: the broken file was saved as server.broken.js and the last working copy was restored.'
    Copy-Item -LiteralPath 'server.js' -Destination 'server.broken.js' -Force
    Copy-Item -LiteralPath 'server.last-good.js' -Destination 'server.js' -Force
  }
  $started = Get-Date
  Write-Log ('Starting Office Connect (Node ' + (& $nodeExe --version) + ')')
  & $nodeExe server.js 2>&1 | Out-File -LiteralPath $LogFile -Append -Encoding utf8
  Write-Log ('Office Connect stopped (exit code ' + $LASTEXITCODE + ').')
  # If it keeps dying within seconds, wait longer each time (up to 60 s) instead of spinning.
  if (((Get-Date) - $started).TotalSeconds -lt 20) { $delay = [Math]::Min($delay * 2, 60) } else { $delay = 5 }
  Start-Sleep -Seconds $delay
}
