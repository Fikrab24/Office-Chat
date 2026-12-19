Office Connect

Office Connect is a self-hosted, local-network communication, IT helpdesk ticketing, and department workflow platform built for fast, reliable internal office collaboration without external cloud dependencies.

✨ Key Features

• Real-Time Office Messaging: Instant local-network chat with department channels, threaded replies, message formatting, and offline fallback support.
• Integrated IT Helpdesk & Ticketing: Submit, track, and resolve internal IT support requests with a dedicated IT queue and status workflow.
• Built-In Ethiopian Calendar: Native Ethiopian calendar (ethcal.js) integration right inside the workspace for local scheduling and date tracking.
• Shared File & Knowledge Library: Centralized repository for internal documents, guides, and quick file sharing across departments.
• Multi-Platform Access:
	• Web App & PWA: Accessible from any desktop or mobile browser on the LAN with Progressive Web App (PWA) caching.
	• Windows Desktop Client: Standalone executable (OfficeConnect.exe) for quick desktop access.
	• Android Companion App: Native Android wrapper (OfficeConnect.apk) with background keep-alive and push notifications.
• Automated Windows Deployment: Complete suite of PowerShell scripts for Windows Service installation, HTTPS setup, custom storage relocation, health checks, and automated backups.

📸 Screenshots


Main Chat & Ethiopian Calendar


Team Messaging	Ethiopian Calendar	

Main Chat & Ethiopian CalendarExport to Sheets

IT Helpdesk & Ticketing System


Helpdesk Home	Submit New Request	

IT Helpdesk & Ticketing SystemExport to Sheets

Ticket Details	IT Support Queue	

Table 3Export to Sheets

Knowledge Library & Mobile Experience


Shared Library	Android Mobile View	

Knowledge Library & Mobile ExperienceExport to Sheets

🚀 Quick Start & Deployment


Prerequisites

• OS: Windows 10 / 11 or Windows Server
• Runtime: Node.js (for running the backend server.js)
• Permissions: Administrator privileges (for Windows Service & firewall setup)

1. Start the Server Locally

Run the startup script from the project root:
cmd
start-office-chat.cmd
Use code with caution.
Or via PowerShell:
powershell
.\start-office-chat.ps1
Use code with caution.

2. Install as a Background Windows Service

To keep Office Connect running automatically in the background on your host PC or server:
powershell
.\install-service.ps1
Use code with caution.

3. Configure Storage & HTTPS (Optional)

• Move storage off C: drive: Run .\setup-storage.ps1 to relocate chat attachments, backups, and the IT library to a secondary drive or network share.
• Enable local HTTPS: Run .\setup-https.ps1 to generate and bind local SSL certificates.

📂 Project Structure

Show Code
Download diagram SVG

🛠️ Maintenance & Backups

• Check System Health: .\check-office-connect.ps1
• Create a Backup: .\backup-chat.ps1
• Restore from Backup: .\restore-backup.ps1
• Run Automated Tests: node tests/run-all.js