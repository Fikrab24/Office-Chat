OFFICE CONNECT - WINDOWS APP FOR YOUR USERS
===========================================

WHY THIS EXISTS
Your server uses its own "office certificate". Only the server PC trusts it, so every other PC shows
"Your connection is not private". The Windows app installs that certificate for the user automatically
(Windows asks once; they click Yes) and then opens Office Connect in its own window, like any other program.
No warning, nothing to type, an icon on the desktop.

FOR YOU (ONCE, ON THE SERVER PC - about 2 minutes)
1. Make sure Office Chat is running and HTTPS is set up (setup-https.ps1 was run).
2. Double-click   client\build-client.bat
   - It suggests the address people use. Press Enter to accept it, or type another one.
   - It CHECKS the certificate for you. If it shows [PROBLEM], read the message: it says exactly what to fix
     (usually: run setup-https.ps1 again and restart Office Chat).
   - When it says DONE, the app is in the folder  download\   (OfficeConnect.exe)
3. Restart Office Chat so the setup page shows the download button:
       Stop-ScheduledTask OfficeChat; Start-ScheduledTask OfficeChat

HOW USERS GET IT (pick one)
A) They open the setup page in their browser and click "Download Office Connect for Windows":
       http://officechat.local          (if you use a name)      or      http://SERVER-IP:3080
   (That page is plain http on purpose, so it opens without a warning.)
B) You copy  download\OfficeConnect.exe  to them (USB stick, shared folder, WhatsApp/Telegram on PC...).

WHAT THE USER DOES
- Double-click OfficeConnect.exe. Click Yes when Windows asks to trust the office certificate (once).
- Choose whether to put an icon on the desktop. Sign in with their own name and password.
- If Windows says "protected your PC": click More info, then Run anyway (the program is not signed with a
  paid publisher certificate; that message is normal for in-house programs).
- Needs Microsoft Edge (already on every Windows 10/11 PC) or Google Chrome.

PHONES AND TABLETS
The Windows app is for Windows PCs. Phones keep using the browser: open the setup page, install the certificate
(steps are on that page), then open the chat.

IMPORTANT: AFTER RE-RUNNING setup-https.ps1
That makes a NEW certificate. Run build-client.bat again and give users the new OfficeConnect.exe
(they just open it; it replaces the old copy and trusts the new certificate).

IF build-client.bat SAYS "Windows could not compile the app"
Use  download\OfficeConnect.bat  instead. It does the same job (trusts the certificate, opens the chat window)
without needing to be built. Send the error text to whoever supports you.

REMOVING THE APP FROM A PC
Delete the folder  %LOCALAPPDATA%\OfficeConnect  and the "Office Connect" icons on the desktop / Start menu.
(To also remove the certificate: Windows key, type "certmgr.msc", Trusted Root Certification Authorities,
 Certificates, delete "Office Chat Local CA".)

SECURITY NOTES
- The app only ever opens the one address it was built for.
- The certificate is installed for that Windows user only (no administrator rights needed).
- OfficeConnect.exe contains the office certificate (a public file), not any password or secret.
