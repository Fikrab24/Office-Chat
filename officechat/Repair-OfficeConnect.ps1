# Office Connect repair: reconcile npm lockfile and register reliable Windows startup.
# Run from an elevated PowerShell window on the Office Connect server.
$ErrorActionPreference = 'Stop'
$AppRoot = 'C:\officechat'
Set-Location -LiteralPath $AppRoot

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Open PowerShell using Run as administrator, then run this script again.'
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$programFiles = [Environment]::GetFolderPath("ProgramFiles")
if (-not $node.StartsWith($programFiles, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Node.js appears to be installed per-user at $node. Install Node.js LTS for all users (normally under $programFiles\nodejs), reopen elevated PowerShell, and rerun this repair so the SYSTEM startup task can access it."
}
Write-Host "Node: $node" -ForegroundColor Cyan
& $node --version
& $npm --version

foreach ($required in @('server.js','package.json','package-lock.json','start-office-chat.ps1','storage.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $AppRoot $required))) {
        throw "Required file is missing: $required. No changes made beyond this point."
    }
}

# Preserve the current dependency manifests before repairing the lockfile.
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item package.json "package.json.before-repair-$stamp.bak" -Force
Copy-Item package-lock.json "package-lock.json.before-repair-$stamp.bak" -Force

Write-Host "`n[1/5] Updating package-lock.json to match package.json..." -ForegroundColor Cyan
& $npm install --package-lock-only --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
    throw 'Lockfile update failed. Check internet/DNS access to the npm registry, then rerun. The original package files were backed up.'
}

Write-Host "`n[2/5] Installing exactly the dependencies in the repaired lockfile..." -ForegroundColor Cyan
& $npm ci --omit=dev --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
    throw 'npm ci failed. Do not delete the backup manifests. Check the npm error and network access, then rerun.'
}

Write-Host "`n[3/5] Validating application syntax..." -ForegroundColor Cyan
& $npm run check
if ($LASTEXITCODE -ne 0) { throw 'Application syntax check failed. Startup task was not changed.' }

# Persist the exact Node executable path so the SYSTEM scheduled task does not depend on
# the interactive administrator's user-specific PATH.
Set-Content -LiteralPath (Join-Path $AppRoot 'node-path.txt') -Value $node -Encoding ASCII

# Update the launcher to call the absolute Node path, including in its crash-recovery loop.
$launcherPath = Join-Path $AppRoot 'start-office-chat.ps1'
$launcher = Get-Content -LiteralPath $launcherPath -Raw
if ($launcher -notmatch '\$nodeExe') {
    $anchor = 'Set-Location $PSScriptRoot'
    if (-not $launcher.Contains($anchor)) { throw 'Could not safely patch start-office-chat.ps1: expected location line not found.' }
    $nodeInit = @'
Set-Location $PSScriptRoot
$nodePathFile = Join-Path $PSScriptRoot 'node-path.txt'
if (Test-Path -LiteralPath $nodePathFile) { $nodeExe = (Get-Content -LiteralPath $nodePathFile -Raw).Trim() }
else { $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source }
if (-not (Test-Path -LiteralPath $nodeExe)) { throw "Node.js executable is unavailable: $nodeExe" }
'@
    $launcher = $launcher.Replace($anchor, $nodeInit.TrimEnd())
    $launcher = $launcher.Replace('node --check server.js', '& $nodeExe --check server.js')
    $launcher = $launcher.Replace('node server.js 2>&1', '& $nodeExe server.js 2>&1')
    $launcher = $launcher.Replace('node server.js', '& $nodeExe server.js')
    if ($launcher -match '(?m)^\s*node\s+(--check\s+server\.js|server\.js)') {
        throw 'Could not safely replace all Node commands in start-office-chat.ps1.'
    }
    Copy-Item -LiteralPath $launcherPath -Destination "$launcherPath.before-repair-$stamp.bak" -Force
    Set-Content -LiteralPath $launcherPath -Value $launcher -Encoding UTF8
}

# Ensure configured data locations exist and are available before scheduling the service.
$storage = Get-Content -LiteralPath (Join-Path $AppRoot 'storage.json') -Raw | ConvertFrom-Json
foreach ($p in @([string]$storage.libraryDir,[string]$storage.uploadsDir,[string]$storage.backupsDir)) {
    if ([string]::IsNullOrWhiteSpace($p)) { continue }
    if (-not (Test-Path -LiteralPath $p)) { New-Item -ItemType Directory -Path $p -Force | Out-Null }
}

# The service requires admin.code. If it is absent, prompt securely without echoing it.
$adminCodePath = Join-Path $AppRoot 'admin.code'
if (-not (Test-Path -LiteralPath $adminCodePath)) {
    $secure = Read-Host 'Set a NEW Office Connect administrator code (8+ characters)' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    if ($plain.Length -lt 8) { throw 'Administrator code must be at least 8 characters.' }
    Set-Content -LiteralPath $adminCodePath -Value $plain -NoNewline -Encoding UTF8
    Remove-Variable plain -ErrorAction SilentlyContinue
}
& icacls $adminCodePath /inheritance:r /grant:r 'SYSTEM:(R)' 'BUILTIN\Administrators:(F)' | Out-Null

Write-Host "`n[4/5] Registering OfficeChat automatic startup task..." -ForegroundColor Cyan
$ps = (Get-Command powershell.exe).Source
$taskArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcherPath`" -Service"
$action = New-ScheduledTaskAction -Execute $ps -Argument $taskArgs -WorkingDirectory $AppRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$principalTask = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'OfficeChat' -Action $action -Trigger $trigger -Principal $principalTask -Settings $settings -Force | Out-Null

# Register nightly backup only if its script exists; do not create a broken task.
$backupScript = Join-Path $AppRoot 'backup-chat.ps1'
if (Test-Path -LiteralPath $backupScript) {
    $backupArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$backupScript`""
    $backupAction = New-ScheduledTaskAction -Execute $ps -Argument $backupArgs -WorkingDirectory $AppRoot
    $backupTrigger = New-ScheduledTaskTrigger -Daily -At 2am
    Register-ScheduledTask -TaskName 'OfficeChat Backup' -Action $backupAction -Trigger $backupTrigger -Principal $principalTask -Force | Out-Null
} else {
    Write-Warning 'backup-chat.ps1 was not found; the startup task will be installed, but nightly backup task was skipped.'
}

New-NetFirewallRule -DisplayName 'Office Connect web' -Direction Inbound -Protocol TCP -LocalPort 80,443,3000,3080 -Action Allow -ErrorAction SilentlyContinue | Out-Null

Write-Host "`n[5/5] Starting and verifying the background task..." -ForegroundColor Cyan
Start-ScheduledTask -TaskName 'OfficeChat'
Start-Sleep -Seconds 8
$task = Get-ScheduledTask -TaskName 'OfficeChat'
$info = Get-ScheduledTaskInfo -TaskName 'OfficeChat'
$task | Select-Object TaskName,State | Format-Table -AutoSize
$info | Select-Object LastRunTime,LastTaskResult,NextRunTime | Format-List
$task.Triggers | Format-List *
$task.Principal | Format-List UserId,LogonType,RunLevel

$secureCert = (Test-Path (Join-Path $AppRoot 'certs\cert.pem')) -or (Test-Path (Join-Path $AppRoot 'certs\server.pfx'))
$hasDomain = (Test-Path (Join-Path $AppRoot 'domain.txt')) -and -not [string]::IsNullOrWhiteSpace((Get-Content (Join-Path $AppRoot 'domain.txt') -Raw).Trim())
$port = 3000
if ($hasDomain) { if ($secureCert) { $port = 443 } else { $port = 80 } }
$tcp = Test-NetConnection -ComputerName 127.0.0.1 -Port $port -WarningAction SilentlyContinue
if ($tcp.TcpTestSucceeded) {
    Write-Host "SUCCESS: Office Connect is listening on port $port. The OfficeChat task is registered for Windows startup." -ForegroundColor Green
} else {
    Write-Warning "The task is registered, but port $port is not listening yet. Review C:\officechat\logs\server.log and the task's LastTaskResult."
}
Write-Host "Dependency manifests backed up with suffix: $stamp" -ForegroundColor Gray
Write-Host 'After confirming LAN access, reboot the server once to test automatic startup.' -ForegroundColor Yellow
