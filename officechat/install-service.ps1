# Installs (or repairs) Office Connect as an always-on Windows background task.
# Run in PowerShell AS ADMINISTRATOR, from the Office Connect folder:   .\install-service.ps1
#
# After this the server:  starts by itself when Windows starts (no one has to log in), is restarted if it stops,
# keeps the IT Library, chat uploads and backups on D:, and is backed up every night at 02:00.
# Safe to run again at any time (it is also the repair tool).
param(
  [string]$StorageRoot = 'D:\',          # where the library, uploads and backups live
  [switch]$ReinstallDependencies,        # force "npm ci" (normally not needed: node_modules is included)
  [switch]$NoStart                       # register everything but do not start it now
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$Root = $PSScriptRoot
$test = ($env:OFFICECONNECT_TEST -eq '1')   # used only by the automatic tests of this script

function Step([string]$Text) { Write-Host ("`n" + $Text) -ForegroundColor Cyan }
function Test-IsAdministrator {
  if ($test) { return $true }
  $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
  return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Test-PortOpen([int]$Port) {
  try { $c = New-Object Net.Sockets.TcpClient; $r = $c.BeginConnect('127.0.0.1', $Port, $null, $null); $ok = $r.AsyncWaitHandle.WaitOne(1500) -and $c.Connected; $c.Close(); return $ok } catch { return $false }
}

if (-not (Test-IsAdministrator)) { throw 'Open PowerShell with "Run as administrator" and run this script again.' }

# ---- 1. Node.js (must be installed for ALL users: the startup task runs as SYSTEM) ----
Step '[1/7] Checking Node.js'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { throw 'Node.js is not installed. Install the LTS version from nodejs.org (choose "for all users"), open a NEW administrator PowerShell and run this again.' }
$node = $nodeCmd.Source
if ($node -match '\\Users\\' -or $node -match '\\AppData\\' -or $node -match '\\\.nvm\\' -or $node -match '\\nvm\\') {
  throw "Node.js is installed for one user only ($node). The startup task runs as SYSTEM and cannot use it. Install Node.js 22.19+ for all users (normally C:\Program Files\nodejs), open a NEW administrator PowerShell and run this again."
}
$ver = (& $node --version).Trim()
if ($ver -notmatch '^v(\d+)\.(\d+)') { throw "Could not read the Node.js version ($ver)." }
if ([int]$Matches[1] -lt 22 -or ([int]$Matches[1] -eq 22 -and [int]$Matches[2] -lt 19)) { throw "Node.js $ver is too old. Install Node.js 22.19 or newer (LTS)." }
Write-Host "  Node.js $ver at $node"
[IO.File]::WriteAllText((Join-Path $Root 'node-path.txt'), $node, (New-Object System.Text.UTF8Encoding($false)))

# ---- 2. Program files ----
Step '[2/7] Checking the program files'
foreach ($f in @('server.js', 'package.json', 'start-office-chat.ps1', 'backup-chat.ps1', 'public/index.html')) { if (-not (Test-Path -LiteralPath (Join-Path $Root $f))) { throw "A program file is missing: $f. Copy the complete Office Connect folder again." } }
$hasModules = Test-Path -LiteralPath (Join-Path $Root 'node_modules/express/package.json')
if ($ReinstallDependencies -or -not $hasModules) {
  $npm = Join-Path (Split-Path $node) 'npm.cmd'
  if (-not (Test-Path -LiteralPath $npm)) { $npm = (Get-Command npm.cmd -ErrorAction Stop).Source }
  Write-Host '  Installing dependencies (needs internet access to the npm registry) ...'
  & $npm ci --omit=dev --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. Check the internet connection, or copy the node_modules folder from the deployment package.' }
} else { Write-Host '  Dependencies are included (node_modules): no download needed.' }
& $node --check (Join-Path $Root 'server.js')
if ($LASTEXITCODE -ne 0) { throw 'server.js has a syntax error. Copy the file from the package again.' }

# ---- 3. D: storage ----
Step '[3/7] Preparing storage on D:'
& (Join-Path $Root 'setup-storage.ps1') -Root $StorageRoot

# ---- 4. Administrator code ----
Step '[4/7] Administrator code'
$adminFile = Join-Path $Root 'admin.code'
if (-not (Test-Path -LiteralPath $adminFile)) {
  while ($true) {
    $s1 = Read-Host 'Choose the administrator code (8 or more characters)' -AsSecureString
    $s2 = Read-Host 'Type it again' -AsSecureString
    $c1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s1))
    $c2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s2))
    if ($c1 -ne $c2) { Write-Warning 'The two entries are different. Try again.'; continue }
    if ($c1.Length -lt 8 -or $c1 -eq 'admin2026') { Write-Warning 'The code must be at least 8 characters and not the old default.'; continue }
    [IO.File]::WriteAllText($adminFile, $c1, (New-Object System.Text.UTF8Encoding($false))); break
  }
  Write-Host '  Administrator code saved.'
} else { Write-Host '  Existing administrator code kept.' }
& icacls $adminFile /inheritance:r /grant:r 'SYSTEM:(R)' 'BUILTIN\Administrators:(F)' | Out-Null

# ---- 5. Windows tasks ----
Step '[5/7] Registering the automatic start (Windows Task Scheduler)'
$ps = (Get-Command powershell.exe -ErrorAction SilentlyContinue)
if ($ps) { $ps = $ps.Source } else { $ps = 'powershell.exe' }
$who = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$startArg = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Root\start-office-chat.ps1`" -Service"
$startAction = New-ScheduledTaskAction -Execute $ps -Argument $startArg -WorkingDirectory $Root
# Three triggers: when Windows starts, when anyone logs on, and every 5 minutes. If the server is already running the extra
# starts are ignored (IgnoreNew); if it is not, it is started. So it always comes back, even after a crash or a failed boot.
$t1 = New-ScheduledTaskTrigger -AtStartup
$t2 = New-ScheduledTaskTrigger -AtLogOn
$t3 = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Unregister-ScheduledTask -TaskName 'OfficeChat' -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName 'OfficeChat' -Action $startAction -Trigger @($t1, $t2, $t3) -Principal $who -Settings $settings -Description 'Office Connect server (starts with Windows, restarts if it stops)' | Out-Null
$backupArg = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Root\backup-chat.ps1`""
$backupAction = New-ScheduledTaskAction -Execute $ps -Argument $backupArg -WorkingDirectory $Root
$backupSettings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 4) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Unregister-ScheduledTask -TaskName 'OfficeChat Backup' -Confirm:$false -ErrorAction SilentlyContinue
Register-ScheduledTask -TaskName 'OfficeChat Backup' -Action $backupAction -Trigger (New-ScheduledTaskTrigger -Daily -At 2am) -Principal $who -Settings $backupSettings -Description 'Nightly Office Connect backup to the D: drive' | Out-Null
Write-Host '  Tasks registered: OfficeChat (server) and OfficeChat Backup (every night 02:00).'

# ---- 6. Firewall and power ----
Step '[6/7] Firewall and power settings'
try { New-NetFirewallRule -DisplayName 'Office Chat web' -Direction Inbound -Protocol TCP -LocalPort 80, 443, 3000, 3080 -Action Allow -ErrorAction SilentlyContinue | Out-Null; Write-Host '  Firewall: ports 80, 443, 3000 and 3080 allowed.' } catch { Write-Warning ('Firewall rule not created: ' + $_.Exception.Message) }
try { & powercfg /change standby-timeout-ac 0 | Out-Null; & powercfg /change hibernate-timeout-ac 0 | Out-Null; Write-Host '  The server will not go to sleep.' } catch { Write-Warning 'Could not change the sleep settings; make sure this PC never sleeps.' }

# ---- 7. Start and verify ----
Step '[7/7] Starting Office Connect'
$secure = (Test-Path -LiteralPath (Join-Path $Root 'certs/cert.pem')) -or (Test-Path -LiteralPath (Join-Path $Root 'certs/server.pfx'))
$port = 3000
if (Test-Path -LiteralPath (Join-Path $Root 'domain.txt')) { if ($secure) { $port = 443 } else { $port = 80 } }
$storage = (Get-Content -LiteralPath (Join-Path $Root 'storage.json') -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json
if ($NoStart) { Write-Host '  Not started (-NoStart). Start it with:  Start-ScheduledTask -TaskName OfficeChat' }
else {
  Start-ScheduledTask -TaskName 'OfficeChat'
  $up = $false
  for ($i = 0; $i -lt 30 -and -not $up; $i++) { Start-Sleep -Seconds 2; $up = Test-PortOpen $port }
  if ($up) { Write-Host "  Office Connect is running on port $port." -ForegroundColor Green }
  else { Write-Warning "Not listening on port $port yet. Look at logs\server.log, then run check-office-connect.ps1." }
}
Write-Host "`nSummary" -ForegroundColor Green
Write-Host "  Program folder : $Root"
Write-Host "  IT Library     : $($storage.libraryDir)"
Write-Host "  Chat uploads   : $($storage.uploadsDir)"
Write-Host "  Backups        : $($storage.backupsDir)   (nightly 02:00, 30 days of data kept)"
Write-Host "  Web address    : port $port"
Write-Host "`nNEXT: restart this server once and check that Office Connect answers by itself (run check-office-connect.ps1)." -ForegroundColor Yellow
