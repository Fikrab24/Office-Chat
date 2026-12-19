# Office Connect: project summary

## Purpose
One private application for internal communication and IT support, running on the company's own server. No subscriptions, no data leaving the office network.

## What people get
- **Chat**: department channels (every department gets one automatically), shared channels, private chats and groups, files, photos, voice messages, replies, reactions, pins, search.
- **Urgent messages**: a message that must be acknowledged before the recipient continues; escalates if ignored.
- **IT Help Desk**: requests with category, priority and screenshot; live conversation with IT; status tracker; rating when resolved; queue, SLA and statistics for the IT team.
- **IT Library**: tools, documents and training videos shared by IT (files up to 10 GB, fast resumable upload).
- **Client cases**: payment confirmations and receipts between departments.
- **Ethiopian and Gregorian calendar**, Ethiopian clock and public holidays in the app.
- **Everywhere**: browsers on laptops and desktops, an **Android app**, an installable web app for iPhone, and a Windows app.

## For the organisation
| | |
|---|---|
| Cost | no licences; runs on an existing Windows PC/server |
| Data | stays on company servers; library, uploads and backups on the D: drive |
| Availability | starts automatically after every restart; restarts itself if it stops; health-check script |
| Backups | nightly, verified, 30 days of data plus copies of all files |
| Administration | Admin Portal: users, departments, channels, groups, sessions, activity log, clearing messages |

## Status
Reported test suite: 190 automated checks (server, storage, files, browser behaviour, Android bridge, Windows scripts), a load test with 60 simultaneous sign-ins on a 150,000-message history, and a dependency audit (0 known vulnerabilities in production packages).
The project owner reports a successful APK installation and use on a physical Android phone, with a recording available. The Windows installer, scheduled startup, firewall and backup/restore still need acceptance testing on the actual server.

## Recommended rollout
1. Install on the server, run the restart test, run one backup and one restore test.
2. Pilot with IT and 5-10 users for one week (phones included).
3. Fix what the pilot shows, then invite the departments.

## Known limits
Single server (no failover), no end-to-end encryption, no Active Directory sign-in, Android alerts while the phone sleeps deeply are best effort. See `docs/ARCHITECTURE.md`.
