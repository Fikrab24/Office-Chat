# Security notice

**Never commit or share:** `admin.code`, `certs/`, `storage.json`, the data files (`accounts.json`, `data/`, ...), uploads, backups,
and the Android signing key (`*.jks`) with its password. `.gitignore` already excludes them; check `git status` before every push.

## Android signing key
The first Android build was signed with a key whose password was shipped inside an earlier zip file. That key is retired.
**Version 1.1 of the APK is signed with a new key.** The key file and its password are delivered separately from this package and must be
kept offline (IT manager's safe or password manager). Without the key nobody can publish an update that phones will accept.
If a phone has the old 1.0 APK installed, uninstall it once, then install 1.1.

## Rotate if exposed
- Administrator code: delete `admin.code` and run `install-service.ps1` (it asks for a new one).
- Signing key: create a new one with `keytool` and rebuild (`android/build-apk.sh`); phones must reinstall once.
- User passwords: administrators can reset them in the Admin Portal; users can change their own.

## What the application protects
Passwords are salted scrypt hashes; session tokens are stored only as SHA-256 hashes; files are downloadable only by people who may see
the chat, ticket, case or library item they belong to; uploads that could run code are blocked; sign-in is rate limited; the admin portal
needs the administrator code. There is no end-to-end encryption and no single sign-on (see docs/ARCHITECTURE.md, "Limits").
