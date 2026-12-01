@echo off
cd /d "%~dp0"
echo This puts a "Bizness-Ph-OS Server" icon on your Desktop that starts the server.
echo.
set /p AUTO=Also start the server automatically when this computer turns on? (y/n): 
if /i "%AUTO%"=="y" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-shortcuts.ps1" -Startup
) else (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0create-shortcuts.ps1"
)
echo.
pause
