# Deployment guide (Windows server)

Office Connect runs as a background task on a Windows PC or server. It starts by itself when Windows starts, keeps the IT Library,
chat uploads and backups on the **D:** drive, and is backed up every night.

## 1. What you need
| Item | Notes |
|---|---|
| Windows 10/11 or Windows Server 2016+ | always on; the installer disables sleep |
| **Node.js 22.19 or newer, installed for ALL users** | from nodejs.org (LTS). Normally `C:\Program Files\nodejs`. A per-user install (nvm, AppData) cannot be used by the startup task; the installer detects this and tells you |
| A **D:** drive (or other data drive) | holds the library, uploads and backups. For real protection put `backupsDir` on a different disk or a network share |
| Administrator rights | to register the startup task |
| (optional) a name such as `officechat.local` | for HTTPS; without it the site is `http://SERVER-IP:3000` |

The GitHub source repository does not include `node_modules`. A deployment bundle may include preinstalled production dependencies; otherwise the first install needs access to the npm registry for `npm ci --omit=dev`. After dependencies are installed, normal LAN operation does not require internet access.

## 2. New installation
1. Copy the whole folder to `C:\officechat` (any folder works; the scripts use their own location).
2. Open **PowerShell as administrator**: `cd C:\officechat`
3. `powershell -ExecutionPolicy Bypass -File .\install-service.ps1`
   - checks Node.js, prepares `D:\OfficeChat\library`, `D:\OfficeChat\uploads`, `D:\OfficeConnect\Backups`,
     asks once for the administrator code (8+ characters), registers the tasks, opens the firewall, starts the server and tests it.
   - another data drive: `.\install-service.ps1 -StorageRoot E:\`
4. (Recommended) HTTPS so phones and voice messages work: run `.\setup-https.ps1`, then create `domain.txt` containing the name users will
   type (for example `officechat.local`), and run `.\install-service.ps1` again. The server then listens on 443 (secure) and 80/3080 (setup page).
5. Open the site, click **Administrator**, enter the code and create departments and users. Each department automatically gets its own channel.
6. **Prove the automatic start:** restart the server (Start > Restart). Wait two minutes. Run `.\check-office-connect.ps1`. Everything must be `[ OK ]`.

## 3. Upgrading the existing server (data is kept)
The package contains **no data files**, so copying it over the old folder cannot overwrite accounts, messages, certificates or settings.
1. Run a backup first: `.\backup-chat.ps1` (or copy the old folder).
2. Stop the old server: `Stop-ScheduledTask -TaskName OfficeChat` (administrator PowerShell). If you started it by hand, close that window.
3. Copy the new package over `C:\officechat` (replace files when asked).
4. `powershell -ExecutionPolicy Bypass -File .\install-service.ps1`
   - existing `admin.code`, `domain.txt`, `certs\` are kept;
   - if `storage.json` already points to folders on D: they are **kept** (nothing is moved); anything still sitting in `C:\officechat\library` or `\uploads`
     is **copied** (never deleted) to D:;
   - the old `messages.json` is imported once into `data\messages` and set aside as `messages.json.imported-DATE.bak`.
5. `.\check-office-connect.ps1`, then restart the server once to prove the automatic start.
6. Everybody signs in again once. Phones: reopen the app/page once.
Rollback: stop the task, restore the old folder from step 1, rename `messages.json.imported-*.bak` back to `messages.json`, start the task.

## 4. How the automatic start works
Task **OfficeChat** (runs as SYSTEM, no login needed) has three triggers: *when Windows starts*, *when anyone logs on* and *every 5 minutes*.
If the server is already running the extra starts are ignored; if it is not, it is started. The launcher `start-office-chat.ps1 -Service`
- uses the exact Node.js saved by the installer (`node-path.txt`),
- **waits for the D: drive** after a reboot instead of failing (and never falls back to writing big files on C:),
- checks `server.js` before every start and restores `server.last-good.js` if an edit broke it,
- restarts the server within seconds if it stops, backing off if it crashes repeatedly,
- allows only one copy at a time, and writes `logs\server.log`.
Task **OfficeChat Backup** runs every night at 02:00.

## 5. Where everything lives
| What | Where |
|---|---|
| Program | `C:\officechat` (can be replaced at any time) |
| Accounts, channels, departments, tickets, cases, library list, settings | JSON files next to the program |
| Messages | `C:\officechat\data\messages\messages-YYYY-MM-DD.json` (one file per day; days older than 30 days move to `...\archive\YYYY-MM\`) |
| **IT Library files** | `D:\OfficeChat\library` (from `storage.json`) |
| **Chat and help-desk attachments** | `D:\OfficeChat\uploads` |
| **Backups** | `D:\OfficeConnect\Backups` : nightly `office-chat-backup-DATE.zip` (data and all messages, 30 days) plus `uploads-mirror\` and `library-mirror\` (additive copies, nothing is deleted) |
| Logs | `C:\officechat\logs\server.log`, `backup.log` |
| Secrets | `admin.code`, `certs\` : never copy these to GitHub or e-mail |

## 6. Backups and restore
- Test it once: `Start-ScheduledTask -TaskName 'OfficeChat Backup'`, then look in the Backups folder and `logs\backup.log`.
- Restore: `.\restore-backup.ps1 -Archive D:\OfficeConnect\Backups\office-chat-backup-DATE.zip` extracts to a staging folder and overwrites nothing. Follow the printed steps.
- Uploads and library files are restored by copying them back from `uploads-mirror` / `library-mirror`.
- A second copy on the same disk does not survive a disk failure. Point `backupsDir` (in `storage.json`) to another disk or a share, or copy the Backups folder to an external drive weekly.

## 7. Daily operations
- Health: `.\check-office-connect.ps1` (tasks, answering, folders and free space, last backup, recent log).
- Update the program: stop the task, copy the new files over, run `install-service.ps1`.
- Disk space: watch `D:`; the Admin Portal dashboard shows free space and warns below 10 GB / 10%.
- Change the administrator code: delete `admin.code`, run `install-service.ps1`.
- Remove the tasks: `.\uninstall-service.ps1` (data is not touched).

## 8. Troubleshooting
| Symptom | Cause / fix |
|---|---|
| Not running after a reboot | `check-office-connect.ps1`. Usually Node.js is installed for one user only: install it for all users and run `install-service.ps1` again |
| "Waiting for drive D:" in the log | the drive is not ready (encrypted/offline disk). The server starts by itself when it appears |
| `Nothing answers on port ...` | read `logs\server.log`. Port in use: another copy is running (`Get-Process node`) |
| "server.js has an error" in the log | the file was restored from `server.last-good.js`; the bad one is `server.broken.js` |
| Phones show a certificate warning | install the office certificate from the http setup page (port 3080) or use the Android/Windows app |
| Backup shows `BACKUP FAILED` | read `logs\backup.log` (drive missing, no space) |
| Cleared messages reappear | fixed in 2.2.0; make sure no old `messages.json` is left in the program folder |

## 9. Capacity
Tested with 60 people signing in at once and 25 chatting, on a server holding 150,000 messages (single-core test machine): sign-in about 3 s each in
the rush, 11 ms message delivery, 340 MB memory. These are reported project test results, not an independent production-capacity certification. Validate with a representative office pilot before broad rollout.
