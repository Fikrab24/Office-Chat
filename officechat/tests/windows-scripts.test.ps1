# Dry-runs the Windows scripts with PowerShell (7 on Linux/macOS/Windows). Windows-only commands (scheduled tasks, firewall, icacls...)
# are replaced by stubs that record what would have happened, so the real logic of each script is executed.
#   pwsh -File tests/windows-scripts.test.ps1
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$script:fails = 0
function Ok([bool]$c, [string]$m) { if ($c) { Write-Host "PASS $m" } else { Write-Host "FAIL $m"; $script:fails++ } }
function New-App([string]$name) {
  $d = Join-Path ([IO.Path]::GetTempPath()) ("office-connect-ps-" + $name); if (Test-Path $d) { Remove-Item $d -Recurse -Force }
  New-Item -ItemType Directory -Force $d | Out-Null
  foreach ($f in Get-ChildItem $root -Filter '*.ps1') { Copy-Item $f.FullName $d }
  Copy-Item (Join-Path $root 'server.js'), (Join-Path $root 'package.json') $d
  Copy-Item (Join-Path $root 'public') $d -Recurse
  New-Item -ItemType SymbolicLink -Path (Join-Path $d 'node_modules') -Target (Join-Path $root 'node_modules') | Out-Null
  return $d
}
# ---- stubs for Windows-only commands ----
$global:calls = New-Object System.Collections.ArrayList
function New-ScheduledTaskPrincipal { $global:calls.Add("principal $($args -join ' ')") | Out-Null; [pscustomobject]@{ UserId = 'SYSTEM' } }
function New-ScheduledTaskSettingsSet { $global:calls.Add("settings $($args -join ' ')") | Out-Null; [pscustomobject]@{ Args = ($args -join ' ') } }
function New-ScheduledTaskAction { $global:calls.Add("action $($args -join ' ')") | Out-Null; [pscustomobject]@{ Args = ($args -join ' ') } }
function New-ScheduledTaskTrigger { $global:calls.Add("trigger $($args -join ' ')") | Out-Null; [pscustomobject]@{ Kind = ($args -join ' ') } }
function Register-ScheduledTask { $global:calls.Add("REGISTER $($args -join ' ')") | Out-Null }
function Unregister-ScheduledTask { $global:calls.Add("UNREGISTER $($args -join ' ')") | Out-Null }
function Start-ScheduledTask { $global:calls.Add("START $($args -join ' ')") | Out-Null }
function Stop-ScheduledTask { $global:calls.Add("STOP $($args -join ' ')") | Out-Null }
function Get-ScheduledTask { [pscustomobject]@{ State = 'Ready'; Principal = [pscustomobject]@{ UserId = 'SYSTEM' }; Triggers = @([pscustomobject]@{ CimClass = [pscustomobject]@{ CimClassName = 'MSFT_TaskBootTrigger' } }) } }
function Get-ScheduledTaskInfo { [pscustomobject]@{ LastRunTime = (Get-Date) } }
function New-NetFirewallRule { $global:calls.Add("FIREWALL $($args -join ' ')") | Out-Null }
function Get-NetFirewallRule { $null }
function Get-NetTCPConnection { @() }
function Test-NetConnection { [pscustomobject]@{ TcpTestSucceeded = $true } }
function icacls { $global:calls.Add("ICACLS $($args -join ' ')") | Out-Null }
function powercfg { $global:calls.Add("POWERCFG $($args -join ' ')") | Out-Null }

# ======================= 1. installer + storage on "D:" =======================
$app = New-App 'install'; $fakeD = Join-Path ([IO.Path]::GetTempPath()) 'office-connect-ps-D'; if (Test-Path $fakeD) { Remove-Item $fakeD -Recurse -Force }; New-Item -ItemType Directory $fakeD | Out-Null
Set-Content (Join-Path $app 'admin.code') 'a-strong-code-1' -NoNewline
New-Item -ItemType Directory -Force (Join-Path $app 'library'), (Join-Path $app 'uploads') | Out-Null
Set-Content (Join-Path $app 'library\tool-setup.exe') 'LIBFILE'; Set-Content (Join-Path $app 'uploads\photo.png') 'UPFILE'   # files still on the "C:" side
Push-Location $app
try { & (Join-Path $app 'install-service.ps1') -DriveRoot ($fakeD + [IO.Path]::DirectorySeparatorChar) -TestMode | Out-Null; Ok $true 'installer runs to the end' } catch { Ok $false ("installer failed: " + $_.Exception.Message) }
$cfg = Get-Content (Join-Path $app 'storage.json') -Raw | ConvertFrom-Json
Ok ($cfg.libraryDir -like "$fakeD*" -and $cfg.uploadsDir -like "$fakeD*" -and $cfg.backupsDir -like "$fakeD*") 'storage.json points library, uploads and backups to the data drive'
Ok ((Test-Path (Join-Path $cfg.libraryDir 'tool-setup.exe')) -and (Test-Path (Join-Path $cfg.uploadsDir 'photo.png'))) 'files from the old folders were copied to the data drive'
Ok ((Test-Path (Join-Path $app 'library\tool-setup.exe')) -and (Test-Path (Join-Path $app 'uploads\photo.png'))) 'the old files were NOT deleted'
Ok ([IO.File]::ReadAllBytes((Join-Path $app 'storage.json'))[0] -ne 0xEF) 'storage.json has no BOM (the server and PowerShell both read it)'
Ok ((Get-Content (Join-Path $app 'node-path.txt') -Raw).Trim() -ne '') 'node-path.txt written (the SYSTEM task does not depend on PATH)'
$reg = @($global:calls | Where-Object { $_ -like 'REGISTER*' })
Ok ($reg.Count -eq 3 -and ($reg -join '|') -match 'OfficeChat Backup' -and ($reg -join '|') -match 'OfficeChat Watchdog') 'three tasks registered: server, backup, watchdog'
Ok (($global:calls | Where-Object { $_ -like 'trigger*' -and $_ -match 'AtStartup' }).Count -ge 1 -and (($global:calls | Where-Object { $_ -match 'principal' }) -join '|') -match 'SYSTEM') 'server task starts with Windows and runs as SYSTEM'
Ok ((($global:calls | Where-Object { $_ -like 'settings*' }) -join '|') -match 'RestartCount 999') 'server task restarts itself on failure'
Ok (($global:calls | Where-Object { $_ -like 'START*' }).Count -ge 1) 'server task is started after installing'
$before = Get-Content (Join-Path $app 'storage.json') -Raw
& (Join-Path $app 'install-service.ps1') -DriveRoot ($fakeD + [IO.Path]::DirectorySeparatorChar) -TestMode | Out-Null
Ok ((Get-Content (Join-Path $app 'storage.json') -Raw) -eq $before) 'running the installer again changes nothing (safe repair)'
Ok ((Get-ChildItem $cfg.libraryDir -Recurse -File).Count -eq 1) 'running it again does not duplicate files'
# an existing configuration that is already on the data drive is kept
$keepLib = Join-Path (Join-Path $fakeD 'OfficeConnect') 'IT-Library'; New-Item -ItemType Directory -Force $keepLib | Out-Null
([ordered]@{ libraryDir = $keepLib; uploadsDir = $cfg.uploadsDir; backupsDir = $cfg.backupsDir } | ConvertTo-Json) | Set-Content (Join-Path $app 'storage.json')
& (Join-Path $app 'setup-storage.ps1') -DriveRoot ($fakeD + [IO.Path]::DirectorySeparatorChar) | Out-Null
Ok ((Get-Content (Join-Path $app 'storage.json') -Raw | ConvertFrom-Json).libraryDir -eq $keepLib) 'a library already configured on the data drive is kept where it is'
Pop-Location

# ======================= 2. backup =======================
$app = New-App 'backup'; Push-Location $app
$cfg = [ordered]@{ libraryDir = (Join-Path $fakeD 'bk-lib'); uploadsDir = (Join-Path $fakeD 'bk-up'); backupsDir = (Join-Path $fakeD 'bk-dest') }
$cfg | ConvertTo-Json | Set-Content storage.json
New-Item -ItemType Directory -Force $cfg.libraryDir, $cfg.uploadsDir, 'data\messages\archive\2026-09' | Out-Null
Set-Content accounts.json '{"a":1}'; Set-Content channels.json '[]'; Set-Content 'data\messages\messages-2026-12-01.json' '[]'; Set-Content 'data\messages\archive\2026-09\messages-2026-09-01.json' '[]'
Set-Content (Join-Path $cfg.uploadsDir 'a.png') 'x'; Set-Content (Join-Path $cfg.libraryDir 'big.iso') 'y'
New-Item -ItemType Directory -Force $cfg.backupsDir | Out-Null
foreach ($i in 1..9) { $z = Join-Path $cfg.backupsDir "office-chat-data-2020-01-0$i`_00-00.zip"; Set-Content $z 'old'; (Get-Item $z).LastWriteTime = (Get-Date).AddDays(-100 - $i) }
& (Join-Path $app 'backup-chat.ps1') | Out-Null
$zips = @(Get-ChildItem $cfg.backupsDir -Filter 'office-chat-data-2026*.zip'); Ok ($zips.Count -eq 1) 'data backup zip created in the backup folder on the data drive'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$names = [IO.Compression.ZipFile]::OpenRead($zips[0].FullName); $entryNames = ($names.Entries | ForEach-Object { $_.FullName }) -join '|'; $names.Dispose()
Ok ($entryNames -match 'accounts.json' -and $entryNames -match 'messages-2026-12-01.json' -and $entryNames -match 'messages-2026-09-01.json') 'zip contains accounts and BOTH active and archived messages'
Ok ((Test-Path (Join-Path $cfg.backupsDir 'uploads-mirror\a.png')) -and (Test-Path (Join-Path $cfg.backupsDir 'library-mirror\big.iso'))) 'uploads and library are copied to the backup folder'
Ok ((Get-Content backup-status.json -Raw | ConvertFrom-Json).ok -eq $true) 'backup-status.json says ok'
Ok (@(Get-ChildItem $cfg.backupsDir -Filter 'office-chat-data-2020*.zip').Count -eq 7) 'old zips are pruned but the newest 7 are always kept'
Remove-Item (Join-Path $cfg.uploadsDir 'a.png'); & (Join-Path $app 'backup-chat.ps1') | Out-Null
Ok (Test-Path (Join-Path $cfg.backupsDir 'uploads-mirror\a.png')) 'a file deleted from uploads stays in the backup (never deletes)'
# unreachable backup drive -> clear failure, non-zero exit
([ordered]@{ libraryDir = $cfg.libraryDir; uploadsDir = $cfg.uploadsDir; backupsDir = '/proc/nope/backups' } | ConvertTo-Json) | Set-Content storage.json
$p = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-File', (Join-Path $app 'backup-chat.ps1') -Wait -PassThru -RedirectStandardOutput (Join-Path $app 'o.txt') -RedirectStandardError (Join-Path $app 'e.txt')
Ok ($p.ExitCode -ne 0) 'an unreachable backup folder makes the backup fail loudly (exit code ' + $p.ExitCode + ')'
Pop-Location

# ======================= 3. restore =======================
$app = New-App 'restore'; Push-Location $app
Set-Content accounts.json '{"live":1}'; New-Item -ItemType Directory -Force 'data\messages' | Out-Null; Set-Content 'data\messages\messages-2026-12-02.json' '["live"]'; Set-Content sessions.json '{}'
$stage = Join-Path $app 'src'; New-Item -ItemType Directory -Force (Join-Path $stage 'data\messages') | Out-Null; Set-Content (Join-Path $stage 'accounts.json') '{"restored":1}'; Set-Content (Join-Path $stage 'data\messages\messages-2026-11-30.json') '["old"]'
$zip = Join-Path $app 'b.zip'; [IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip)
& (Join-Path $app 'restore-backup.ps1') -Archive $zip | Out-Null
Ok ((Get-Content accounts.json -Raw) -match 'live') 'restore without -Apply leaves live data untouched'
& (Join-Path $app 'restore-backup.ps1') -Archive $zip -Apply -Yes | Out-Null
Ok ((Get-Content accounts.json -Raw) -match 'restored' -and (Test-Path 'data\messages\messages-2026-11-30.json') -and -not (Test-Path 'data\messages\messages-2026-12-02.json')) 'restore -Apply replaces accounts and messages with the backup'
Ok ((Get-ChildItem -Directory -Filter 'backup-before-restore-*').Count -eq 1 -and (Test-Path (Join-Path (Get-ChildItem -Directory -Filter 'backup-before-restore-*')[0].FullName 'data\messages\messages-2026-12-02.json'))) 'a safety copy of the previous data was kept'
Ok (-not (Test-Path sessions.json)) 'sessions are reset so everyone signs in again'
Pop-Location

# ======================= 4. launcher =======================
$app = New-App 'launch'; Push-Location $app
Set-Content admin.code 'a-strong-code-1' -NoNewline
$lib = Join-Path $fakeD 'l-lib'; $up = Join-Path $fakeD 'l-up'   # folders that do not exist yet; the drive does
([ordered]@{ libraryDir = $lib; uploadsDir = $up; backupsDir = (Join-Path $fakeD 'x') } | ConvertTo-Json) | Set-Content storage.json
Set-Content server.js 'console.log("ENV " + process.env.LIBRARY_DIR + " | " + process.env.UPLOADS_DIR + " | " + (process.env.ADMIN_CODE ? "code-set" : "no-code"));'
& (Join-Path $app 'start-office-chat.ps1') -Service -MaxRuns 1 | Out-Null
$log = Get-Content (Join-Path $app 'logs\server.log') -Raw
Ok ($log -match [regex]::Escape("ENV $lib | $up | code-set")) 'launcher gives the server the D: folders and the admin code'
Ok ((Test-Path $lib) -and (Test-Path $up)) 'launcher creates a missing folder when the drive itself is there'
Ok (Test-Path server.last-good.js) 'launcher keeps a last-good copy of server.js'
Set-Content server.js 'this is not ( valid javascript'
& (Join-Path $app 'start-office-chat.ps1') -Service -MaxRuns 1 | Out-Null
$log = Get-Content (Join-Path $app 'logs\server.log') -Raw
Ok ($log -match 'last working copy was restored' -and (Test-Path server.broken.js) -and ((Get-Content server.js -Raw) -match 'ENV')) 'a broken server.js is replaced by the last good copy automatically'
Pop-Location

# ======================= 5. health check script =======================
$app = New-App 'check'; Push-Location $app
$cfg = [ordered]@{ libraryDir = (Join-Path $fakeD 'c-lib'); uploadsDir = (Join-Path $fakeD 'c-up'); backupsDir = (Join-Path $fakeD 'c-bk') }; $cfg | ConvertTo-Json | Set-Content storage.json
New-Item -ItemType Directory -Force $cfg.libraryDir, $cfg.uploadsDir, $cfg.backupsDir | Out-Null; Set-Content admin.code 'a-strong-code-1'; Set-Content node-path.txt '/usr/bin/node'
$out = (& (Join-Path $app 'check-office-connect.ps1') 6>&1 *>&1 | Out-String)
Ok ($out -match 'task OfficeChat' -and $out -match 'IT Library' -and $out -match 'last backup') 'check script lists tasks, storage and backup'
Ok ($out -match 'PROBLEM\s+last backup') 'check script reports a missing backup as a problem'
Pop-Location

Write-Host ''
if ($script:fails) { Write-Host "$($script:fails) FAILED"; exit 1 } else { Write-Host 'ALL PASSED' }
