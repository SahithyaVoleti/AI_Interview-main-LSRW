@echo off
setlocal
echo ==========================================
echo   Interview.AI - STOP ALL
echo ==========================================

for %%P in (5000 5001 5002 5003 5004 5005 5006 5007 5009 5051 3000 3001) do (
  for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%%P " ^| findstr LISTENING') do (
    echo Stopping process on port %%P ^(PID %%a^)
    taskkill /F /PID %%a >nul 2>&1
  )
)

taskkill /F /IM node.exe >nul 2>&1
for /f "tokens=2" %%p in ('wmic process where "commandline like '%%api.py%%'" get processid 2^>nul ^| findstr /r "[0-9]"') do (
  taskkill /F /PID %%p >nul 2>&1
)

echo All Interview.AI servers stopped.
echo ==========================================
timeout /t 2 >nul
