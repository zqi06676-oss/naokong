@echo off
setlocal
cd /d "%~dp0"
set "PY="
py -3 -c "import sys" >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if not defined PY (
  python -c "import sys" >nul 2>nul
  if not errorlevel 1 set "PY=python"
)
if not defined PY (
  echo [ERROR] No usable Python 3 found.
  echo Install Python 3.10+ from https://www.python.org/downloads/
  echo and tick "Add python.exe to PATH", or install the "py" launcher.
  echo If the Microsoft Store alias is hijacking "python", use "py -3".
  pause
  exit /b 1
)
echo ============================================
echo  BCI Arena - Web Server (port 8125)
echo ============================================
start "BCI Web Server" cmd /k "%PY% -m http.server 8125 --directory game"
timeout /t 2 >nul
start "" http://127.0.0.1:8125/index.html
echo.
echo Open: http://127.0.0.1:8125/index.html
echo Close the "BCI Web Server" window to stop the server.
timeout /t 4 >nul