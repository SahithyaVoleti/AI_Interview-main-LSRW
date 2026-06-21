@echo off
setlocal
cd /d "%~dp0"

where ngrok >nul 2>&1
if errorlevel 1 (
  echo ngrok is not installed.
  echo Download: https://ngrok.com/download
  echo Sign up free, copy your authtoken, then run:
  echo   ngrok config add-authtoken YOUR_TOKEN
  pause
  exit /b 1
)

echo ==========================================
echo   ngrok - share with remote friend
echo ==========================================
echo.
echo Make sure start_all.bat is already running.
echo.
echo This opens TWO tunnels (frontend + API).
echo.

start "ngrok frontend :3000" cmd /k "ngrok http 3000"
timeout /t 2 /nobreak >nul
start "ngrok backend :5000" cmd /k "ngrok http 5000"

echo.
echo In each ngrok window, copy the HTTPS Forwarding URL, e.g.:
echo   https://abc123.ngrok-free.app
echo.
echo 1. Frontend URL  -^> send THIS link to your friend
echo 2. Backend URL   -^> put in frontend\.env.local as:
echo      NEXT_PUBLIC_API_URL=https://YOUR_BACKEND_NGROK_URL
echo    Then restart the frontend (Ctrl+C in frontend window, npm run dev)
echo.
echo Note: Free ngrok URLs change each time you restart ngrok.
echo ==========================================
pause
