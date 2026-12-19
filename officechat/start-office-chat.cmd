@echo off
REM Runs Office Connect in this window (for testing). The normal way is the background task made by install-service.ps1.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-office-chat.ps1"
pause
