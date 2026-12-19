# Office Connect — Deployment Guide

## Standard deployment layout
- Application: `C:\officechat` (or another local application folder)
- Active chat history: `C:\officechat\data\messages`
- Archived chat history: `C:\officechat\data\messages\archive\YYYY-MM`
- IT Library: `D:\OfficeChat\library`
- Chat uploads: `D:\OfficeChat\uploads`
- Backups: `D:\OfficeConnect\Backups`

## Requirements
- Windows 10/11 or Windows Server with Node.js 20.11+ installed
- D: drive available and writable by the Windows account running the service
- LAN access to TCP port 3000 (or the configured HTTPS port)

## Install / update
1. Back up the existing application folder and its data before replacing files. Do not overwrite live data files such as `accounts.json`, `users.json`, `channels.json`, `departments.json`, `library.json`, or `data\messages`.
2. Extract this package to the application folder.
3. From an elevated PowerShell window, run `Set-ExecutionPolicy -Scope Process Bypass`, then `\.\setup-storage.ps1`. It copies existing library and upload files to the agreed D: folders without deleting the originals.
4. Install dependencies with `npm ci`.
5. Run `\.\start-office-chat.ps1`; enter a strong administrator code when prompted. For service installation, follow `install-service.ps1`.
6. Open `http://SERVER-IP:3000` from a device on the office LAN. For browser features requiring a secure context, configure HTTPS with `setup-https.ps1`.

## Message retention and archive
Messages are stored as one JSON file per day in `data\messages`. Files older than 30 days are moved into `data\messages\archive\YYYY-MM`. Archiving does not delete messages; the server loads both active and archived shards into the same message index, so conversation history and message search continue to include archived messages. The original legacy root `messages.json`, if present, is retained as a recovery copy after import. Backups include the complete `data\messages` tree.

## Verify after deployment
- Confirm startup output shows `D:\OfficeChat\library` and `D:\OfficeChat\uploads`.
- Test login, direct messages, department channels, file upload/download, message search, and old conversation history.
- Confirm a test message survives a server restart.
- Confirm the scheduled backup creates a ZIP and includes `data\messages` and uploads.
- Do not delete old C: data or backups until the new deployment has been verified.

## Important
This package is source/deployment material, not proof that the user's live server has been migrated. Run the storage setup on the target machine and validate it before production use. Keep HTTPS enabled for browser features that require a secure context.
