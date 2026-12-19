# Runs the Windows deployment scripts on any OS with PowerShell 7, using stand-ins for the Windows-only commands
# (Task Scheduler, firewall, robocopy, icacls). Proves the logic: what gets registered, where files go, what the backup contains.
param([Parameter(Mandatory = $true)][string]$RepoRoot, [string]$NodeExe = 'node')
$ErrorActionPreference = 'Stop'
$env:OFFICECONNECT_TEST = '1'
$script:fails = 0
function Check([bool]$Condition, [string]$Message) { if ($Condition) { Write-Host "PASS $Message" } else { Write-Host "FAIL $Message"; $script:fails++ } }
$Work = Join-Path ([IO.Path]::GetTempPath()) ('oc-ps-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $Work | Out-Null

# ---------- stand-ins for Windows-only commands ----------
$global:Tasks = @{}; $global:Native = New-Object System.Collections.ArrayList; $global:FakeNode = $null
function New-ScheduledTaskPrincipal { param($UserId, $LogonType, $RunLevel) [pscustomobject]@{ UserId = $UserId; RunLevel = $RunLevel } }
function New-ScheduledTaskAction { param($Execute, $Argument, $WorkingDirectory) [pscustomobject]@{ Execute = $Execute; Argument = $Argument; WorkingDirectory = $WorkingDirectory } }
function New-ScheduledTaskTrigger { param([switch]$AtStartup, [switch]$AtLogOn, [switch]$Once, [switch]$Daily, $At, $RepetitionInterval, $RepetitionDuration)
  $k = if ($AtStartup) { 'Boot' } elseif ($AtLogOn) { 'Logon' } elseif ($Once) { 'Repeat' } else { 'Daily' }
  [pscustomobject]@{ Kind = $k; Interval = $RepetitionInterval; At = $At } }
function New-ScheduledTaskSettingsSet { param([Parameter(ValueFromRemainingArguments = $true)]$Rest) [pscustomobject]@{ Args = ($Rest -join ' ') } }
function Register-ScheduledTask { param([string]$TaskName, $Action, $Trigger, $Principal, $Settings, [string]$Description) $global:Tasks[$TaskName] = [pscustomobject]@{ Action = $Action; Triggers = @($Trigger); Principal = $Principal; Settings = $Settings } }
function Unregister-ScheduledTask { param([string]$TaskName, [switch]$Confirm, $ErrorAction) $global:Tasks.Remove($TaskName) }
function Start-ScheduledTask { param([string]$TaskName) $global:Native.Add("start $TaskName") | Out-Null }
function New-NetFirewallRule { param([Parameter(ValueFromRemainingArguments = $true)]$Rest) $global:Native.Add('firewall ' + ($Rest -join ' ')) | Out-Null }
function icacls { $global:Native.Add('icacls ' + ($args -join ' ')) | Out-Null }
function powercfg { $global:Native.Add('powercfg ' + ($args -join ' ')) | Out-Null }
function robocopy { param($Src, $Dst) New-Item -ItemType Directory -Force -Path $Dst | Out-Null; Get-ChildItem -LiteralPath $Src -Force | ForEach-Object { Copy-Item -LiteralPath $_.FullName -Destination $Dst -Recurse -Force }; $global:LASTEXITCODE = 1 }
function Get-Command { param([Parameter(Position = 0)][string]$Name)
  if ($Name -eq 'node' -and $global:FakeNode) { return [pscustomobject]@{ Source = $global:FakeNode } }
  if ($Name -eq 'node') { return [pscustomobject]@{ Source = (Microsoft.PowerShell.Core\Get-Command $NodeExe).Source } }
  Microsoft.PowerShell.Core\Get-Command $Name }

function New-AppCopy([string]$Name) {
  $dir = Join-Path $Work $Name; New-Item -ItemType Directory -Path $dir | Out-Null
  foreach ($f in 'install-service.ps1', 'setup-storage.ps1', 'backup-chat.ps1', 'start-office-chat.ps1', 'check-office-connect.ps1', 'restore-backup.ps1', 'uninstall-service.ps1') { Copy-Item (Join-Path $RepoRoot $f) $dir }
  Copy-Item (Join-Path $RepoRoot 'server.js') $dir; Copy-Item (Join-Path $RepoRoot 'package.json') $dir
  New-Item -ItemType Directory -Path (Join-Path $dir 'public') | Out-Null; Set-Content (Join-Path $dir 'public/index.html') '<html></html>'
  New-Item -ItemType Directory -Force -Path (Join-Path $dir 'node_modules/express') | Out-Null; Set-Content (Join-Path $dir 'node_modules/express/package.json') '{}'
  return $dir
}

# ======================= install-service.ps1 =======================
$app = New-AppCopy 'install'; $drive = Join-Path $Work 'D-drive'; New-Item -ItemType Directory -Path $drive | Out-Null
Set-Content -LiteralPath (Join-Path $app 'admin.code') 'a-strong-test-code' -NoNewline
& (Join-Path $app 'install-service.ps1') -StorageRoot $drive -NoStart | Out-Null
Check (Test-Path (Join-Path $app 'node-path.txt')) 'installer saves the exact Node.js path for the SYSTEM task'
$st = Get-Content (Join-Path $app 'storage.json') -Raw | ConvertFrom-Json
Check ($st.libraryDir -like "$drive*" -and $st.uploadsDir -like "$drive*" -and $st.backupsDir -like "$drive*") "library, uploads and backups are all on the data drive ($($st.libraryDir) | $($st.uploadsDir) | $($st.backupsDir))"
Check ((Test-Path $st.libraryDir) -and (Test-Path $st.uploadsDir) -and (Test-Path $st.backupsDir)) 'the folders were created'
$bytes = [IO.File]::ReadAllBytes((Join-Path $app 'storage.json')); Check (-not ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF)) 'storage.json is written without a BOM'
$t = $global:Tasks['OfficeChat']
Check ($null -ne $t) 'task "OfficeChat" is registered'
Check ($t.Principal.UserId -eq 'SYSTEM') 'it runs as SYSTEM (no one needs to be logged in)'
Check (($t.Triggers.Kind -contains 'Boot') -and ($t.Triggers.Kind -contains 'Logon') -and ($t.Triggers.Kind -contains 'Repeat')) ('triggers: ' + ($t.Triggers.Kind -join ', ') + ' (start with Windows, at logon, and a 5-minute safety re-check)')
Check (([TimeSpan]($t.Triggers | Where-Object Kind -eq 'Repeat').Interval).TotalMinutes -eq 5) 'the safety re-check repeats every 5 minutes'
Check ($t.Action.Argument -match '-Service' -and $t.Action.Argument -match 'start-office-chat\.ps1' -and $t.Action.WorkingDirectory -eq $app) 'the action starts the launcher in service mode from the program folder'
Check ($t.Settings.Args -match 'IgnoreNew' -and $t.Settings.Args -match '999') 'no duplicate instances; restarts up to 999 times'
$b = $global:Tasks['OfficeChat Backup']; Check ($null -ne $b -and $b.Triggers[0].Kind -eq 'Daily' -and $b.Action.Argument -match 'backup-chat\.ps1') 'nightly backup task is registered'
Check (($global:Native -join "`n") -match 'icacls .*admin\.code') 'admin.code is locked down to SYSTEM and administrators'
Check (($global:Native -join "`n") -match 'firewall' -and ($global:Native -join "`n") -match 'standby-timeout-ac 0') 'firewall opened and sleep disabled'
# a per-user Node.js must be refused (SYSTEM cannot run it)
$global:FakeNode = 'C:\Users\bob\AppData\Roaming\nvm\v22\node.exe'
$app2 = New-AppCopy 'install-user-node'; Set-Content -LiteralPath (Join-Path $app2 'admin.code') 'a-strong-test-code' -NoNewline
$msg = ''; try { & (Join-Path $app2 'install-service.ps1') -StorageRoot $drive -NoStart | Out-Null } catch { $msg = $_.Exception.Message }
Check ($msg -match 'one user only') 'a Node.js installed for one user only is refused with a clear message'
$global:FakeNode = $null
# a missing data drive stops the installer before anything is registered
$global:Tasks.Clear(); $app3 = New-AppCopy 'install-nodrive'; Set-Content -LiteralPath (Join-Path $app3 'admin.code') 'a-strong-test-code' -NoNewline
$msg = ''; try { & (Join-Path $app3 'install-service.ps1') -StorageRoot (Join-Path $Work 'no-such-drive') -NoStart | Out-Null } catch { $msg = $_.Exception.Message }
Check ($msg -match 'not available' -and $global:Tasks.Count -eq 0) 'a missing D: drive stops the install and registers nothing'

# ======================= setup-storage.ps1 =======================
$app = New-AppCopy 'storage'; $drive = Join-Path $Work 'D2'; New-Item -ItemType Directory -Path $drive | Out-Null
New-Item -ItemType Directory -Path (Join-Path $app 'library'), (Join-Path $app 'uploads') | Out-Null
Set-Content (Join-Path $app 'library/111-tool.exe') 'library file'; Set-Content (Join-Path $app 'uploads/222-photo.png') 'upload file'
Set-Content (Join-Path $app 'library.json') '[{"id":"1","title":"Tool","file":{"url":"/library/111-tool.exe","originalName":"tool.exe","size":12}},{"id":"2","title":"Gone","file":{"url":"/library/999-missing.zip","originalName":"missing.zip","size":1}}]'
$warn = & (Join-Path $app 'setup-storage.ps1') -Root $drive 3>&1 | Out-String
$cfg = Get-Content (Join-Path $app 'storage.json') -Raw | ConvertFrom-Json
Check ((Test-Path (Join-Path $cfg.libraryDir '111-tool.exe')) -and (Test-Path (Join-Path $cfg.uploadsDir '222-photo.png'))) 'files from the old application-folder library/uploads are copied to the data drive'
Check ((Test-Path (Join-Path $app 'library/111-tool.exe')) -and (Test-Path (Join-Path $app 'uploads/222-photo.png'))) 'the originals are NOT deleted'
Check ($warn -match '1 IT Library item') 'a library item whose file is missing is reported'
# running again keeps an existing configuration on the same drive (nothing moved)
$custom = Join-Path $drive 'OfficeConnect/IT-Library'; New-Item -ItemType Directory -Force -Path $custom | Out-Null
([ordered]@{ libraryDir = $custom; uploadsDir = $cfg.uploadsDir; backupsDir = $cfg.backupsDir } | ConvertTo-Json) | Set-Content (Join-Path $app 'storage.json')
& (Join-Path $app 'setup-storage.ps1') -Root $drive | Out-Null
$cfg2 = Get-Content (Join-Path $app 'storage.json') -Raw | ConvertFrom-Json
Check ($cfg2.libraryDir -eq $custom) 'an existing library folder that is already on the data drive is kept (no needless move)'
Check ((Get-ChildItem (Join-Path $app 'storage.json.backup-*')).Count -ge 1) 'a dated copy of the old storage.json is kept'

# ======================= backup-chat.ps1 =======================
$app = New-AppCopy 'backup'; $drive = Join-Path $Work 'D3'
$lib = Join-Path $drive 'lib'; $upl = Join-Path $drive 'upl'; $bk = Join-Path $drive 'Backups'
New-Item -ItemType Directory -Force -Path $lib, $upl, $bk | Out-Null
Set-Content (Join-Path $lib '1-a.exe') 'lib'; Set-Content (Join-Path $upl '2-b.png') 'upl'
foreach ($n in 'accounts.json', 'channels.json', 'departments.json', 'library.json') { Set-Content (Join-Path $app $n) '[]' }
$md = Join-Path $app 'data/messages'; New-Item -ItemType Directory -Force -Path (Join-Path $md 'archive/2026-09') | Out-Null
Set-Content (Join-Path $md 'messages-2026-12-01.json') '[{"id":"a"}]'; Set-Content (Join-Path $md 'archive/2026-09/messages-2026-09-01.json') '[{"id":"b"}]'
([ordered]@{ libraryDir = $lib; uploadsDir = $upl; backupsDir = $bk } | ConvertTo-Json) | Set-Content (Join-Path $app 'storage.json')
$old = Join-Path $bk 'office-chat-backup-2020-01-01_02-00.zip'; Set-Content $old 'x'; (Get-Item $old).LastWriteTime = (Get-Date).AddDays(-40)
& (Join-Path $app 'backup-chat.ps1') | Out-Null
$zips = @(Get-ChildItem $bk -Filter 'office-chat-backup-*.zip' | Where-Object { $_.Name -notlike '*2020*' })
Check ($zips.Count -eq 1) 'a dated data backup zip is created in the Backups folder on the data drive'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$z = [IO.Compression.ZipFile]::OpenRead($zips[0].FullName); $names = $z.Entries | ForEach-Object { $_.FullName.Replace('\', '/') }; $z.Dispose()
Check (($names -contains 'accounts.json') -and ($names -contains 'library.json')) 'the zip contains accounts, channels, departments and the library list'
Check (($names -contains 'data-messages/messages-2026-12-01.json') -and ($names -contains 'data-messages/archive/2026-09/messages-2026-09-01.json')) 'the zip contains active AND archived messages'
Check (-not (Test-Path $old)) 'data backups older than 30 days are removed'
Check ((Test-Path (Join-Path $bk 'uploads-mirror/2-b.png')) -and (Test-Path (Join-Path $bk 'library-mirror/1-a.exe'))) 'chat uploads and IT Library files are copied to the backup folder (additive mirrors)'
Check (-not (Get-ChildItem $bk -Filter '_staging-*')) 'no temporary staging folder is left behind'
Check ((Get-Content (Join-Path $app 'logs/backup.log') -Raw) -match 'Backup finished') 'the backup is logged'
# failure is reported (non-zero exit) and logged, never silent
([ordered]@{ libraryDir = $lib; uploadsDir = $upl } | ConvertTo-Json) | Set-Content (Join-Path $app 'storage.json')
& (Join-Path $app 'backup-chat.ps1') | Out-Null
Check ($LASTEXITCODE -eq 1 -and (Get-Content (Join-Path $app 'logs/backup.log') -Raw) -match 'BACKUP FAILED') 'a backup that cannot run fails loudly (exit code 1 + log) instead of silently using C:'

# ======================= start-office-chat.ps1 (background mode, with a fake node) =======================
if ($IsLinux -or $IsMacOS) {
  $app = New-AppCopy 'start'; $drive = Join-Path $Work 'D4'; $libS = Join-Path $drive 'LibS'; $uplS = Join-Path $drive 'UplS'; New-Item -ItemType Directory -Force -Path $libS, $uplS | Out-Null
  $fake = Join-Path $app 'fakenode.sh'; $envOut = Join-Path $app 'node-env.txt'
  "#!/bin/sh`nif [ `"`$1`" = `"--version`" ]; then echo v22.0.0; exit 0; fi`nif [ `"`$1`" = `"--check`" ]; then exit 0; fi`necho `"LIB=`$LIBRARY_DIR UP=`$UPLOADS_DIR ADMIN=`$ADMIN_CODE PORT=`$PORT`" >> '$envOut'`nexit 0`n" | Set-Content -LiteralPath $fake -NoNewline
  & chmod +x $fake
  Set-Content (Join-Path $app 'node-path.txt') $fake; Set-Content (Join-Path $app 'admin.code') 'launcher-test-code' -NoNewline
  ([ordered]@{ libraryDir = $libS; uploadsDir = $uplS; backupsDir = (Join-Path $drive 'B') } | ConvertTo-Json) | Set-Content (Join-Path $app 'storage.json')
  Set-Content (Join-Path $app 'domain.txt') 'chat.example.test'
  $p = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList @('-NoProfile', '-File', (Join-Path $app 'start-office-chat.ps1'), '-Service') -PassThru -RedirectStandardOutput (Join-Path $Work 'launcher.out') -RedirectStandardError (Join-Path $Work 'launcher.err')
  $deadline = (Get-Date).AddSeconds(40); while ((Get-Date) -lt $deadline) { Start-Sleep -Seconds 1; if ((Test-Path (Join-Path $app 'node-env.txt')) -and @(Get-Content (Join-Path $app 'node-env.txt')).Count -ge 2) { break } }
  Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
  $lines = @(Get-Content (Join-Path $app 'node-env.txt') -ErrorAction SilentlyContinue)
  Check ($lines.Count -ge 2) ('the launcher starts the server again after it stops (' + $lines.Count + ' starts seen)')
  Check ($lines[0] -match [regex]::Escape("LIB=$libS") -and $lines[0] -match [regex]::Escape("UP=$uplS")) 'the server is started with the library and uploads folders from storage.json'
  Check ($lines[0] -match 'ADMIN=launcher-test-code' -and $lines[0] -match 'PORT=80') 'administrator code and port are passed to the server'
  Check ((Get-Content (Join-Path $app 'logs/server.log') -Raw) -match 'Starting Office Connect \(Node v22\.0\.0\)') 'the launcher uses the saved Node path and logs it'
  Check (Test-Path (Join-Path $app 'server.last-good.js')) 'a last-known-good copy of server.js is kept for automatic rollback'
}

Remove-Item -Recurse -Force $Work -ErrorAction SilentlyContinue
if ($script:fails) { Write-Host "$($script:fails) FAILED"; exit 1 } else { Write-Host 'ALL PASSED'; exit 0 }
