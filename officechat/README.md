# Office Connect

Private office chat, **IT Help Desk** and **IT Library** for a company network. Runs on one Windows PC/server (Node.js), used from browsers, an
**Android app**, an installable web app (iPhone) and a Windows app. Ethiopian and Gregorian calendar built in.

![Chat](docs/screenshots/01-chat.png)

| | |
|---|---|
| ![Help Desk](docs/screenshots/03-helpdesk-home.png) | ![Request](docs/screenshots/04-helpdesk-request.png) |
| ![Calendar](docs/screenshots/02-ethiopian-calendar.png) | ![Library](docs/screenshots/06-library.png) |

![Phone](docs/screenshots/08-phone.png)

## Features
Every message: Reply, Share, Copy, Pin, Edit, Delete; pasted text keeps its lines, spacing and alignment · Department/shared channels (created automatically per department), private chats and groups, files, photos and voice messages, urgent messages that must be
acknowledged, quick replies, search, reactions and pins · Help Desk with categories, priority, screenshots, live conversation, status tracker, ratings, IT queue, SLA, statistics and CSV export ·
IT Library with fast resumable uploads up to 10 GB · client cases · Ethiopian calendar, clock and holidays · downloads keep the original name and ask where to save ·
Admin Portal (users, departments, channels, sessions, logs) · light/dark mode · works offline-first as a web app.

## Quick start (development, any OS)
```
npm ci
ADMIN_CODE=choose-a-code-8+ npm start          # Windows PowerShell:  $env:ADMIN_CODE='choose-a-code'; npm start
```
Open http://localhost:3000, click **Administrator**, create a department and a user, then sign in. `npm test` runs the automated tests.

## Production on Windows
See **[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**: `install-service.ps1` makes it start automatically with Windows and keeps the library, uploads and backups on D:.

## Documentation
[Deployment](docs/DEPLOYMENT.md) · [Architecture](docs/ARCHITECTURE.md) · [Android app](docs/ANDROID.md) · [Validation and test results](docs/VALIDATION.md) · [Project summary](docs/PROJECT-SUMMARY.md) · [Security notice](SECURITY-NOTICE.md) · [Changelog](CHANGELOG.md)

## Project layout
```
server.js              the whole server
public/                web app (app.js, helpdesk.js, files.js, ethcal.js, styles.css, sw.js) and public/app/OfficeConnect.apk
install-service.ps1    installer / repair (automatic start, D: storage, backup task)
start-office-chat.ps1  launcher used by the startup task        backup-chat.ps1  restore-backup.ps1  check-office-connect.ps1
setup-storage.ps1      D: folders and storage.json              setup-https.ps1  (office certificate)
android/               Android app source + build script        client/  Windows app builder
tests/                 automated tests (npm test)               docs/    documentation and screenshots
```

## Licence
Internal company software; no open-source licence is granted. Add a `LICENSE` file before sharing outside the organisation.
