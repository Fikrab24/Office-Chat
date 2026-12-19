# Validation (what was actually checked)

Use Node.js 22.19 or newer. Run `npm ci && npm test`; `npm run test:load` runs the load test (Linux/macOS). The repository does not contain `node_modules`, so installing dependencies requires npm registry access.

| Area | Checks | What it proves |
|---|---|---|
| `server.test.js` | 14 | sign-in, sessions survive a restart, wrong password / expired session messages, ticket numbers, damaged data files are quarantined not overwritten, shutdown saves |
| `delete.test.js` | 14 | Delete next to Reply/Share with confirmation; own messages at any age; managers on any message (activity log); attachment removed from disk; tombstone names who deleted |
| `formatting.test.js` | 21 | pasted line breaks/tabs/indentation kept end to end, 10,000-character messages, Enter / Shift+Enter / Amharic composition, monospaced tables, Copy gives the exact text, all six options present, Edit of old messages, Excel-style paste |
| `storage.test.js` | 13 | **storage.json is honoured** (library and uploads go to the configured D: folders), 30-day archive, reaction on an archived message, one-time import of an old `messages.json`, **cleared messages stay cleared after a restart** |
| `https-setup.test.js` | 5 | with HTTPS, the plain-http setup page offers the Android app, Windows app and certificate |
| `files.test.js` | 17 | original UTF-8 (Amharic) file names on download, parallel resumable library upload, resume after a server restart, byte-identical 40 MB download, Range requests, permissions |
| `browser-regression.test.js` | 19 | message window and "show earlier", row reuse, urgent pop-up (also when `new Notification()` throws as on Android), sign-out confirmation |
| `ui.test.js` | 39 | navigation, Ethiopian calendar and holidays, Help Desk from request to rating, IT workflow, library upload/download |
| `android-bridge.test.js` | 12 | Android bridge calls (sign-in, native notification, change server), image viewer, APK served |
| `scripts.test.js` | 36 | the Windows scripts executed with PowerShell 7 and stand-ins for Task Scheduler/robocopy: tasks registered (SYSTEM; startup + logon + 5-minute triggers), library/uploads/backups all on the data drive, per-user Node refused, missing drive stops install, backup contents, retention, loud failure, launcher passes folders and restarts the server, health check up/down |

Also done during review: ESLint `no-undef` on the server and all browser scripts; `npm audit --omit=dev` = 0 vulnerabilities; headless Chrome run of the admin portal (all 8 sections) and department channels against a copy of real data.

## Load test (single-core test machine)
60 simultaneous sign-ins, 25 people chatting, 150,000 stored messages: start-up 0.9 s, about 340-380 MB memory, message round trip 11-12 ms (95% under 31 ms), no message lost.

## Defects found in the reviewed package and fixed
1. `package.json` (Express 4, old Multer) did not match the old `package-lock.json`, so `npm ci` failed; now pinned to the tested Express 5.3.0 / Multer 2.5.0 / Socket.IO 4.8.4 with a matching lock file; `node_modules` ships in the package.
2. The server ignored `storage.json` unless started through the launcher script (files would land on C:). It now reads it itself.
3. The old `messages.json` was re-imported at every start, so **cleared messages came back after a restart**. It is now imported once and set aside.
4. The backup zipped the whole uploads folder every night (fails above 2 GB with Windows PowerShell and fills the disk in weeks). Data is now zipped; files are copied additively.
5. The launcher stopped for good if D: was not ready at boot and could not find a per-user Node.js. It now waits for D: and uses the Node path saved by the installer.
6. Stray `public/index_2.html` removed; the retired Android signing key replaced.

## Not verified (do these before the wide rollout)
- The scripts have not been independently run on the target Windows server with its real Task Scheduler and PowerShell version. Do the restart test in `docs/DEPLOYMENT.md`.
- The project owner reports that the APK was installed and exercised on a physical Android phone, with an installation/use recording available. This is owner-reported evidence; it has not been independently reproduced in this review.
- Behaviour with many hundreds of simultaneous users, a failing disk, and full backup/restore recovery on the production host.
