@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo   Interview.AI - REMOTE FRIEND (Option B)
echo ==========================================
echo.
echo STEP 1: Start servers (keep this window open after start_all)
echo         Run start_all.bat in another window if not running.
echo.
echo STEP 2: Port forwarding on router http://172.21.43.1
echo         Forward TCP 3000 and 5000 -^> 172.21.43.5
echo.
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "(Invoke-RestMethod -Uri 'https://api.ipify.org' -TimeoutSec 8)" 2^>nul`) do set "PUB_IP=%%i"
if defined PUB_IP (
  echo STEP 3: Send your friend this link:
  echo.
  echo    http://%PUB_IP%:3000
  echo.
) else (
  echo STEP 3: Find public IP at https://ifconfig.me
  echo         Send friend: http://YOUR_PUBLIC_IP:3000
)
echo Backend must also be reachable on port 5000 (forward it too).
echo.
echo If link does NOT work from mobile data, use ngrok instead:
echo    1. Install ngrok from https://ngrok.com/download
echo    2. Run: start_ngrok_friend.bat
echo.
echo Full guide: PUBLIC_SERVER.md
echo ==========================================
pause
