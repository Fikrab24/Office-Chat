@echo off
title Office Connect - build the Windows app
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 goto nonode
node make-client.js %*
echo.
pause
exit /b
:nonode
echo Node.js was not found on this PC. Install the LTS version from nodejs.org, then run this again.
pause
