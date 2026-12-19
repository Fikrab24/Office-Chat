# Changelog

## 2.2.1
- Every message now offers **Reply, Share, Copy, Pin, Edit and Delete** (Edit/Delete on your own messages at any time; managers can also delete other people's messages, which is written to the activity log; deleting a message also removes its attachment from the disk when nothing else uses it). A deleted message shows who removed it.
- **Pasted text stays exactly as pasted**: the message box is now multi-line (Enter sends on computers, Shift+Enter or the phone's Enter key makes a new line; Amharic/IME typing is never interrupted), line breaks, tabs and indentation are stored and shown unchanged, tables and indented/code text are shown in a monospaced block so columns stay aligned, long documents up to 10,000 characters are accepted.
- Copying cells from Excel, Word or a web page pastes the **text** (before, the picture of the selection was uploaded instead).
- Fixed: the hover toolbar of your own messages ran off the screen edge and hid Edit and Delete.

## 2.2.0 - release candidate (this package)
- Reviewed deployment package: dependency versions and lock file consistent, `node_modules` included, `storage.json` honoured by the server, old `messages.json` imported only once.
- Installer `install-service.ps1` (also the repair tool): Node.js check for SYSTEM, D: storage, administrator code, startup + logon + 5-minute tasks, nightly backup, firewall, power, verification.
- Launcher waits for D:, single instance, automatic rollback of a broken `server.js`, restart with back-off.
- Backup rewritten (verified data zip + additive file mirrors, 30-day retention, loud failure); health check script.
- Android app 1.1 signed with a new key; app and Windows client offered on the plain-http setup page.
- Automated test suite (155 checks) and CI workflow.

## 2.1.0
- Messages stored as daily files with a 30-day archive; indexes for fast sign-in and file permission checks; asynchronous password checks; read-receipt fan-out fixed.
- Admin portal opened behind the sign-in screen (fixed); every department gets its own channel.
- Android app (WebView shell) with native notifications and downloads.

## 2.0.0
- New design (navigation rail, phone layout, dark mode), Help Desk page, Ethiopian calendar, file transfer with progress / "Save as" / original names / resumable uploads.
