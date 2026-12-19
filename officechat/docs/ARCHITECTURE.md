# Architecture

```mermaid
flowchart LR
  subgraph Clients
    B[Browser / installed web app]
    A[Android app - WebView shell]
    W[Windows app - Edge or Chrome in app mode]
  end
  subgraph Server["Windows server (Node.js)"]
    E[Express: static files, uploads, downloads, library parts]
    S[Socket.IO: chat, tickets, cases, admin]
    L[Launcher + Task Scheduler: auto start, restart, backup]
  end
  B & A & W -->|HTTPS 443 / HTTP 3000| E
  B & A & W -->|WebSocket| S
  S & E --> D1[(JSON files + daily message files)]
  E --> D2[(D: library and uploads)]
  L --> D3[(D: backups)]
```

## Server (`server.js`, one file)
Express 5 + Socket.IO 4 + Multer. State is kept in memory and saved to JSON files by atomic writers (temporary file, then rename; retried when Windows is busy).
| Area | Design |
|---|---|
| Accounts | salted scrypt hashes, checked asynchronously (the server does not freeze during the morning sign-in rush); roles: administrator (code), IT publisher, manager |
| Sessions | random token, only its SHA-256 hash is stored (in memory and `sessions.json`), 12 h, survive a restart; the page keeps it in sessionStorage, the Android app in localStorage |
| Messages | `data/messages/messages-YYYY-MM-DD.json`; indexes by channel, id, day and file; history for sign-in is built from the latest 500 messages of the allowed channels; days older than 30 days are moved to `archive/YYYY-MM` |
| Read receipts | marks only the latest 500 messages and is sent only to the senders and the reader's own devices (sending to the whole room costs users x users) |
| Files | chat uploads (50 MB, executable types blocked) and help-desk screenshots go to the uploads folder; downloads are authorised per chat/ticket/case/library item and keep the original file name; the IT Library takes up to 10 GB as parallel, resumable parts written straight into a pre-allocated file |
| Help desk | tickets with SLA, assignment, status, rating, CSV export; alerts through Socket.IO |
| Static files | gzip-compressed text assets cached in memory (about 4x smaller) |
| Storage folders | `storage.json` (read by the server and the launcher) |

## Web app (`public/`)
Plain JavaScript, no build step. `app.js` (chat, library, cases, admin portal, views), `helpdesk.js` (Help Desk page), `files.js` (downloads with "Save as", uploads with progress),
`ethcal.js` (Ethiopian/Gregorian calendar, holidays, Ethiopian clock; checked against the browser's Ethiopian calendar on 5,479 dates),
`styles.css` (design system, light/dark, phone layout), `sw.js` (offline shell, installable web app).

## Windows operation
`install-service.ps1` registers the **OfficeChat** task (SYSTEM; at startup, at logon and every 5 minutes) and **OfficeChat Backup** (02:00).
`start-office-chat.ps1 -Service` waits for D:, checks and starts the server and restarts it. `backup-chat.ps1` writes a verified data zip and additive file mirrors.
`check-office-connect.ps1` reports health.

## Limits (be aware)
- One server process on one machine: no high availability. A power or disk failure means downtime until it is restored from backup.
- Data lives in JSON files and memory: comfortable for tens to a few hundred users and hundreds of thousands of messages; beyond that move to a database.
- No end-to-end encryption and no single sign-on / Active Directory. Administrators with server access can read all data.
- Android alerts while a phone sleeps deeply are best effort (no push service). The iPhone uses the installable web app (Add to Home Screen).
