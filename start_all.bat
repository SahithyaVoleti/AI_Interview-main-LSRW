@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo   Interview.AI - START ALL (0.0.0.0)
echo ==========================================

call "%~dp0stop_all.bat"

set "PYEXE=%~dp0.venv\Scripts\python.exe"
if not exist "%PYEXE%" (
  set "PYEXE=python"
)

set "PUBLIC_SERVER=1"
set "LAN_IP=unknown"
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | Select-Object -First 1).IPAddress" 2^>nul`) do set "LAN_IP=%%i"

echo Starting Auth Service (:5002)...
start "Auth Service" cmd /k "cd /d %~dp0auth-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 1 /nobreak >nul

echo Starting Admin Service (:5003)...
start "Admin Service" cmd /k "cd /d %~dp0admin-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 1 /nobreak >nul

echo Starting Payment Service (:5004)...
start "Payment Service" cmd /k "cd /d %~dp0payment-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 1 /nobreak >nul

echo Starting Interview Service (:5005)...
start "Interview Service" cmd /k "cd /d %~dp0interview-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 1 /nobreak >nul

echo Starting Code Service (:5006)...
start "Code Service" cmd /k "cd /d %~dp0code-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 1 /nobreak >nul

echo Starting Resume Service (:5007)...
start "Resume Service" cmd /k "cd /d %~dp0resume-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 1 /nobreak >nul

echo Starting Media Service (:5009)...
start "Media Service" cmd /k "cd /d %~dp0media-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 1 /nobreak >nul

echo Starting Proctor Service (:5051)...
start "Proctor Service" cmd /k "cd /d %~dp0proctor-service && set PUBLIC_SERVER=1 && %PYEXE% app.py"

timeout /t 2 /nobreak >nul

echo Starting Backend Gateway (Flask on 0.0.0.0:5000)...
start "Interview.AI Backend Gateway" cmd /k "cd /d %~dp0backend && set PUBLIC_SERVER=1 && %PYEXE% api.py"

timeout /t 3 /nobreak >nul

echo Starting LSRW Backend (Express on 0.0.0.0:5001)...
start "LSRW Backend" cmd /k "cd /d %~dp0LSRW\server && npm run start"

timeout /t 2 /nobreak >nul

echo Starting Frontend (Next.js on 0.0.0.0:3000)...
start "Interview.AI Frontend" cmd /k "cd /d %~dp0frontend && npm run dev"

echo.
echo --- This PC ---
echo API Gateway:  http://127.0.0.1:5000
echo Auth API:     http://127.0.0.1:5002
echo Admin API:    http://127.0.0.1:5003
echo Payment API:  http://127.0.0.1:5004
echo Interview API:http://127.0.0.1:5005
echo Code API:     http://127.0.0.1:5006
echo Resume API:   http://127.0.0.1:5007
echo Media API:    http://127.0.0.1:5009
echo Proctor API:  http://127.0.0.1:5051
echo LSRW API: http://127.0.0.1:5001
echo Frontend: http://127.0.0.1:3000
echo LSRW App: http://127.0.0.1:3000/lsrw
echo.
echo --- Same WiFi (other devices) ---
echo API Gateway:  http://%LAN_IP%:5000
echo Auth API:     http://%LAN_IP%:5002
echo Admin API:    http://%LAN_IP%:5003
echo Payment API:  http://%LAN_IP%:5004
echo Interview API:http://%LAN_IP%:5005
echo Code API:     http://%LAN_IP%:5006
echo Resume API:   http://%LAN_IP%:5007
echo Media API:    http://%LAN_IP%:5009
echo Proctor API:  http://%LAN_IP%:5051
echo LSRW API: http://%LAN_IP%:5001
echo Frontend: http://%LAN_IP%:3000
echo LSRW App: http://%LAN_IP%:3000/lsrw
echo.
echo --- Internet (after router port forward) ---
echo Use your public IP from https://ifconfig.me or Google "what is my ip"
echo Frontend: http://YOUR_PUBLIC_IP:3000
echo Backend:  http://YOUR_PUBLIC_IP:5000
echo.
echo Firewall: run setup_public_firewall.ps1 as Administrator
echo Guide:    see PUBLIC_SERVER.md
echo ==========================================
pause
