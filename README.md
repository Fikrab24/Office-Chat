<div align="center">
  <img src="officechat/public/icon-192.png" alt="Office Connect Logo" width="84" height="84" />
  <h1>Office Connect</h1>
  <p><strong>Self-hosted LAN team messaging, IT helpdesk ticketing, and workplace coordination platform.</strong></p>

[![Repository](https://img.shields.io/badge/GitHub-Office--Chat-181717?logo=github)](https://github.com/Fikrab24/Office-Chat)
[![Runtime](https://img.shields.io/badge/Node.js-%E2%89%A520.11-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/Server-Windows-0078D4?logo=windows&logoColor=white)](https://www.microsoft.com/windows)
[![License](https://img.shields.io/badge/License-Proprietary-lightgrey)](#license)

  <br />
</div>
Office Connect brings team messaging, department communication, an IT Help Desk, and a shared IT Library into one platform hosted on a Windows PC or server. Staff can connect from a web browser, an installable web app, the Android companion app, or the Windows desktop client.

> **Deployment model:** one office, one server, one local communication platform. The application is designed for use on an organization's LAN and does not require an external cloud service for its core operation.
## Contents

- [Overview](#overview)
- [Features](#features)
- [Live Demo](#live-demo)
- [Screenshots](#screenshots)
- [Technology stack](#technology-stack)
- [Architecture](#architecture)
- [Repository structure](#repository-structure)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Windows production deployment](#windows-production-deployment)
- [Android and desktop clients](#android-and-desktop-clients)
- [Storage, backup and recovery](#storage-backup-and-recovery)
- [Testing and validation](#testing-and-validation)
- [Security notes](#security-notes)
- [Documentation](#documentation)
- [License](#license)

## Overview

Office Connect is an internal office platform with a Node.js server and browser-based user interface. It combines real-time communication and practical IT support workflows in one place.

The complete application is maintained in **`officechat/`**. The repository root contains project-level files, the main README, the Windows desktop executable, and the GitHub Actions workflow. Keeping the application in one clearly defined directory avoids maintaining duplicate source, documentation, and deployment scripts.

## Features

### Communication
- Real-time messaging using Socket.IO.
- Department channels, shared channels, private conversations, and group communication.
- Message reply, share, copy, pin, edit, and delete actions.
- Message search, reactions, read indicators, and file/image sharing.
- Voice messages where secure HTTPS is configured.
- Light and dark appearance.

### IT Help Desk
- Staff can submit and track IT support requests.
- IT queue, assignment, priority, status updates, and service-level tracking.
- Ticket conversation, attachments, ratings, and CSV export.

### IT Library
- Shared internal document and knowledge library.
- Large-file upload support with resumable/parallel transfer.
- Access-controlled downloads.

### Calendar and access
- Ethiopian and Gregorian calendar support, Ethiopian clock, and holidays.
- User, department, channel, session, and administrative management.
- Browser/PWA access, Android companion app, and Windows desktop client.

## Live Demo

| 🖥️ Desktop & Web Walkthrough | 📱 Android Companion App |
| :---: | :---: |
| ![Desktop Walkthrough](officechat/docs/screenshots/01-chat.png) | ![Android Companion App](officechat/docs/screenshots/08-phone.png) |
| **[▶️ Watch Desktop Demo](https://youtu.be/QjpHVBXb9Wc)** | **[▶️ Watch Mobile Demo](https://youtube.com/shorts/e3gdxuPjjes)** |

---

## Screenshots

| Messaging | Ethiopian calendar |
|---|---|
| ![Office Connect messaging](officechat/docs/screenshots/01-chat.png) | ![Ethiopian calendar](officechat/docs/screenshots/02-ethiopian-calendar.png) |

| IT Help Desk | Submit a request |
|---|---|
| ![Help Desk home](officechat/docs/screenshots/03-helpdesk-home.png) | ![Help Desk request](officechat/docs/screenshots/05-new-request.png) |

| IT Library | Mobile experience |
|---|---|
| ![IT Library](officechat/docs/screenshots/06-library.png) | ![Office Connect on a phone](officechat/docs/screenshots/08-phone.png) |

More screenshots are available in [officechat/docs/screenshots/](officechat/docs/screenshots/).

## Technology stack

| Layer | Technologies / components |
|---|---|
| Backend | Node.js, Express 5 |
| Real-time communication | Socket.IO |
| File handling | Multer |
| Frontend | HTML, CSS, vanilla JavaScript |
| Offline web experience | Progressive Web App (PWA), service worker |
| Android client | Java Android WebView shell and native notification/service components |
| Windows client | C# client template and Node.js build tooling |
| Windows operations | PowerShell, Windows Task Scheduler |
| Automated tests | Node.js test scripts, jsdom, Socket.IO client |

The application package declares Node.js **20.11 or newer**. See `officechat/package.json` for the authoritative dependency and script list.

## Architecture

At a high level, browser and installed clients connect to the Windows-hosted Node.js server. Express serves the web interface and handles HTTP operations; Socket.IO provides real-time messaging and updates. Application state is persisted in JSON files, while uploaded files, the IT Library, and backups are stored in configured storage locations.

```mermaid
flowchart LR
    subgraph Clients
        WEB[Web browser / PWA]
        AND[Android companion app]
        WIN[Windows desktop client]
    end

    subgraph HOST["Windows host"]
        HTTP[Express server]
        REALTIME[Socket.IO]
        STORE[(JSON application data)]
        FILES[(Uploads and IT Library)]
        BACKUP[(Backup storage)]
    end

    WEB --> HTTP
    AND --> HTTP
    WIN --> HTTP
    WEB <--> REALTIME
    AND <--> REALTIME
    WIN <--> REALTIME
    HTTP --> STORE
    HTTP --> FILES
    STORE --> BACKUP
    FILES --> BACKUP
```

For implementation details, see [Architecture](officechat/docs/ARCHITECTURE.md).

## Repository structure

The following tree reflects the files and folders currently tracked in this GitHub repository. The **`officechat/` folder is the complete application package and the recommended working/deployment root**.

```text
Office-Chat/
├── .github/
│   └── workflows/
│       └── test.yml                 # CI: install, syntax-check, and test
├── .gitattributes
├── .gitignore
├── CHANGELOG.md
├── DEPLOYMENT-CHANGES.txt
├── OfficeConnect.exe                # Windows desktop executable
├── README.md                        # Main project documentation
└── officechat/                      # Main application package
    ├── README.md                    # Package-specific overview
    ├── README-DEPLOY.md
    ├── README-PATCH.txt
    ├── README-UPDATE.md
    ├── SECURITY-NOTICE.md
    ├── START-HERE.txt
    ├── VALIDATION.txt
    ├── Repair-OfficeConnect.ps1
    ├── .gitattributes
    ├── .gitignore
    ├── CHANGELOG.md
    ├── DEPLOYMENT-CHANGES.txt
    ├── package.json                 # Dependencies and npm scripts
    ├── package-lock.json
    ├── server.js                    # Node.js / Express / Socket.IO server
    ├── public/                      # Browser UI, PWA, and Android APK
    │   ├── app.js
    │   ├── files.js
    │   ├── helpdesk.js
    │   ├── ethcal.js
    │   ├── styles.css
    │   ├── index.html
    │   ├── index_2.html
    │   ├── offline.html
    │   ├── manifest.webmanifest
    │   ├── sw.js
    │   ├── icon and favicon assets
    │   └── app/OfficeConnect.apk
    ├── android/                     # Android source and APK build script
    │   ├── AndroidManifest.xml
    │   ├── build-apk.sh
    │   ├── res/
    │   └── src/com/officeconnect/chat/
    │       ├── KeepAliveService.java
    │       ├── MainActivity.java
    │       └── Notifier.java
    ├── client/                      # Windows client template and build tools
    │   ├── OfficeConnect.cs.template
    │   ├── README-CLIENT.txt
    │   ├── build-client.bat
    │   └── make-client.js
    ├── docs/                        # Technical documentation and screenshots
    │   ├── ANDROID.md
    │   ├── ARCHITECTURE.md
    │   ├── DEPLOYMENT.md
    │   ├── PROJECT-SUMMARY.md
    │   ├── VALIDATION.md
    │   └── screenshots/
    ├── tests/                       # Automated regression and load tests
    │   ├── lib/
    │   ├── powershell/
    │   └── *.test.js / *.test.ps1
    ├── install-service.ps1
    ├── start-office-chat.cmd
    ├── start-office-chat.ps1
    ├── uninstall-service.ps1
    ├── setup-storage.ps1
    ├── setup-https.ps1
    ├── backup-chat.ps1
    ├── restore-backup.ps1
    ├── check-office-connect.ps1
    └── storage.example.json
```

### Important folder guide

| Path | Purpose |
|---|---|
| `officechat/server.js` | Main backend server |
| `officechat/public/` | Web interface, PWA files, and static assets |
| `officechat/android/` | Android application source and build script |
| `officechat/client/` | Windows desktop client source/template and build tools |
| `officechat/tests/` | Automated tests for application and scripts |
| `officechat/docs/` | Architecture, deployment, Android, validation, and project documentation |
| `officechat/storage.example.json` | Example storage configuration; use it as a template, not as live data |
| `officechat/*.ps1` | Windows installation, startup, storage, HTTPS, backup, restore, and health scripts |

## Requirements

### Development
- Node.js 20.11 or newer.
- npm (included with Node.js).
- Windows, Linux, or macOS for the Node.js development workflow.

### Windows production host
- Windows 10/11 or a supported Windows Server installation.
- Node.js 20.11 or newer installed for all users.
- Administrator permissions for scheduled tasks and firewall configuration.
- A data drive for the IT Library, uploads, and backups is recommended.

The production deployment guide describes the supported Windows setup and storage layout.

## Quick start

> Run these commands from the **`officechat/` directory**, not the repository's top-level directory.

1. Clone the repository:

   ```bash
   git clone https://github.com/Fikrab24/Office-Chat.git
   cd Office-Chat/officechat
   ```

2. Install dependencies:

   ```bash
   npm ci
   ```

3. Set an administrator code and start the server:

   **Windows PowerShell**
   ```powershell
   $env:ADMIN_CODE = "choose-a-strong-code"
   npm start
   ```

   **Linux / macOS**
   ```bash
   ADMIN_CODE="choose-a-strong-code" npm start
   ```

4. Open `http://localhost:3000` in a browser. For LAN access, use the Windows host's reachable IP address and the configured port.

5. Open the Administrator area and create the initial departments and user accounts.

For the full production installation, use [Windows production deployment](#windows-production-deployment).

## Windows production deployment

The Windows scripts support background startup, health checks, HTTPS setup, storage configuration, and backup/restore operations.

Open PowerShell **as Administrator**, then:

```powershell
cd C:\officechat
Set-ExecutionPolicy -Scope Process Bypass -Force
.\install-service.ps1
```

The deployment guide covers prerequisites, first-time installation, upgrades that preserve existing data, scheduled tasks, HTTPS, storage paths, and troubleshooting.

**Read before deploying:** [Windows deployment guide](officechat/docs/DEPLOYMENT.md).

## Android and desktop clients

- **Android:** source code is in `officechat/android/`; the packaged APK is in `officechat/public/app/OfficeConnect.apk`. See [Android build and installation](officechat/docs/ANDROID.md).
- **Windows desktop:** client template and build tools are in `officechat/client/`; the repository also contains `OfficeConnect.exe` at its top level.
- **Browser/PWA:** served by the Node.js server from `officechat/public/`.

The Android documentation notes that notification delivery during deep sleep is best-effort without a push-notification service, and recommends testing the APK on target devices before rollout.

## Storage, backup and recovery

The application supports configurable locations for application data, chat uploads, the IT Library, and backups. Keep operational data and secrets outside source control.

Useful scripts (run from the application directory):

| Script | Purpose |
|---|---|
| `setup-storage.ps1` | Configure storage folders and paths |
| `backup-chat.ps1` | Create a backup |
| `restore-backup.ps1` | Restore from a selected backup archive |
| `check-office-connect.ps1` | Check server health and deployment status |
| `setup-https.ps1` | Configure local HTTPS |
| `install-service.ps1` | Install or repair automatic Windows startup |
| `uninstall-service.ps1` | Remove scheduled tasks without deleting application data |

**Always take and verify a backup before upgrading a live installation.** Keep at least one backup copy on a separate disk or network location.

## Testing and validation

From `officechat/`:

```bash
npm run check
npm test
```

Optional load test:

```bash
npm run test:load
```

The GitHub Actions workflow is located at `.github/workflows/test.yml` and runs the Node.js checks from the `officechat/` application directory. Check the **Actions** tab for the result of the latest workflow run.

See [Validation notes](officechat/docs/VALIDATION.md) for the project's documented test scope and known limitations.

## Security notes

- Do not commit administrator codes, passwords, private keys, certificates, live configuration, employee records, messages, uploads, or backup archives.
- Keep `admin.code`, certificate/private-key files, and runtime storage outside public repositories.
- Use HTTPS for features that require a secure browser context and to protect traffic on the office network.
- Restrict server and backup-folder access to authorised administrators.
- The architecture documentation records current limitations, including the absence of end-to-end encryption and single sign-on/Active Directory integration.

## Documentation

| Document | Description |
|---|---|
| [Project summary](officechat/docs/PROJECT-SUMMARY.md) | Scope and project overview |
| [Architecture](officechat/docs/ARCHITECTURE.md) | Application components and design |
| [Windows deployment](officechat/docs/DEPLOYMENT.md) | Installation, upgrade, storage, backup, and troubleshooting |
| [Android guide](officechat/docs/ANDROID.md) | Android installation and build notes |
| [Validation](officechat/docs/VALIDATION.md) | Test coverage and validation notes |
| [Changelog](officechat/CHANGELOG.md) | Version history |
| [Security notice](officechat/SECURITY-NOTICE.md) | Security-related project notes |

## License

This repository is marked as **proprietary / internal company software**. No open-source license is granted by this README. Obtain the owner's permission before redistribution, modification for external use, or publication of derivative builds.
