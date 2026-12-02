@echo off
cd /d "%~dp0"
"%~dp0node.exe" "%~dp0restore-backup.js" %*
echo.
pause
