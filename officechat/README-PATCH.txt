PATCH 2.2.2 - MESSAGE EDITOR UPDATE
===================================

Based on PATCH-2.2.1-message-options-and-paste.zip.

Changes
  - Edit is available only on your own text messages for 30 minutes after sending.
  - The server enforces the 30-minute limit using the original message timestamp (ts).
  - The Edit button is hidden after the 30-minute window.
  - Removed the old erroneous 10-minute timer that could remove message action controls.
  - The edit textarea is wider, taller, and expands to fit existing multi-line text.
  - Ctrl+Enter, Cmd+Enter, and Shift+Enter insert a new line while editing.
  - Plain Enter saves on desktop; Escape cancels. Save and Cancel buttons remain available.
  - Existing data, accounts, uploads, and storage paths are not modified.

Install
  1. Back up C:\officechat\server.js and C:\officechat\public\app.js and styles.css.
  2. In an elevated PowerShell window, stop the existing task:
       Stop-ScheduledTask -TaskName OfficeChat
  3. Copy server.js to C:\officechat\server.js.
  4. Copy public\app.js and public\styles.css to C:\officechat\public\ (replace).
  5. Start the task:
       Start-ScheduledTask -TaskName OfficeChat
  6. On each client, hard-refresh the browser with Ctrl+F5.

Only these three application files need replacing. Do not replace the database, uploads, library, configuration, or other folders.
