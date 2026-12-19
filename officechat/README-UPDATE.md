# Office Chat – update 3 (admin fixed, department channels, 50+ users, Android app)

Code only. No data, uploads, certificates or accounts are included, so nothing live is overwritten.
This update contains everything from the earlier ones (new design, Help Desk, Ethiopian calendar, fast file transfer).

## Install (about 3 minutes)
1. Run `backup-chat.ps1` once as a safety copy.
2. PowerShell as Administrator: `Stop-ScheduledTask OfficeChat`
3. Copy into the Office Chat folder, replacing the old ones:
   `server.js`, `start-office-chat.ps1`, `backup-chat.ps1` and the whole `public` folder (it now contains `public\app\OfficeConnect.apk`).
   (No `npm install` needed.)
4. `Start-ScheduledTask OfficeChat`
5. The first start converts `messages.json` into daily files by itself (see "Messages" below). Everyone signs in once more.

## What was wrong, and is fixed
- **Administrator link did nothing** – the admin portal opened *behind* the new sign-in screen. It now opens on top.
  Also fixed a script error inside the admin Dashboard (`bars is not defined`) that came from the redesign.
- **"No channel"** – your departments IT and Procurment had no channel, because adding a department never created one.
  Every department now gets its own channel (#it, #procurment, ...): created when the department is added, and at
  start-up for departments that are missing one. The users in those departments now see their channel.
- **Backups** now include the daily message files.

## Built for 50+ users (measured)
Test: 60 people signing in at the same moment, 25 chatting, on a server that already held 150,000 messages
(on a single-core test machine – your server will be faster):
- start-up 0.9 s, memory about 330 MB, message round trip about 11 ms (95% under 30 ms), page stayed responsive;
- an earlier version ran out of memory in this test (read receipts for old messages were sent to everybody): fixed;
- password checks no longer freeze the server for everybody during the morning sign-in rush;
- sign-in no longer scans every message ever sent; image/file permission checks use an index;
- the page files are sent compressed (about 4x smaller, good for phones on mobile data).

## Messages
Messages are now stored one file per day (`messages-2026-12-05.json` ...). Saving a message only rewrites today's small file,
so the server stays fast after years of chat. `messages.json` is converted automatically and kept as
`messages.json.pre-daily-files.bak`. To go back to the old version: stop the task, copy the old `server.js` and `public`,
rename the `.bak` file back to `messages.json` (messages written after the update would be missing), start the task.

## Android app (APK)
File: `public\app\OfficeConnect.apk` (also given separately). Phones open `https://your-server/` and tap **Get the Android app**
on the sign-in screen, or you send the file by WhatsApp / USB.
1. Open the APK and allow "Install unknown apps" for the browser/WhatsApp when Android asks. If Google Play Protect says it
   has not scanned the app, choose **Install anyway** (the app is signed by us, not published on Google Play).
2. First start: type the server address (for example `https://chat.yourcompany.com`). It is remembered. Staying signed in
   for 12 hours means no sign-in at every launch.
3. If your server uses its own security certificate the app asks once whether to trust it.
What the app does: sign in, chat, Help Desk, Library, calendar; attach files and photos; record voice messages
(needs an `https://` address); downloads are saved in the Downloads folder with the original name; Android notifications
(urgent messages use their own loud channel); a small "connected" notification keeps the connection alive while the screen
is off; Android asks once to allow background running – tap **Allow**, and set the app's battery option to "Unrestricted"
on phones from Xiaomi, Tecno, Infinix, Samsung or Huawei, which stop background apps aggressively.
Honest limit: without Google's push service (not available for a private server) alerts while the phone sleeps deeply are
"best effort". Keeping the app signed in with background allowed works well on most phones.
Source code and the build script are in `android\`. **Keep `android\KEEP-PRIVATE\` secret and safe**: it holds the signing
key; a future update of the app must be signed with the same key or phones must uninstall first.

## Notes
- The department name "Procurment" is spelled that way in your data, so its channel is #procurment.
- Browsers: Chrome/Edge also ask "Save as" for downloads; phones save to Downloads.
