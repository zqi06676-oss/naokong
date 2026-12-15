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
set "ROOM=1234"
set /p "ROOM=Room number [1234]: "
if "%ROOM%"=="" set "ROOM=1234"
echo ============================================
echo  BCI Arena - Bridge (host, P1)
echo  EEG 9000 / game 8765 / net 9100
echo  Room: %ROOM%
echo ============================================
echo Local IPv4 addresses (give one to the guest):
ipconfig | findstr /i "IPv4"
echo.
%PY% game\algo\bridge.py --source tcp --port 9000 --ws-port 8765 --net host --room %ROOM% --peer-port 9100 --paradigm state
echo.
echo Bridge exited. Press any key to close.
pause >nul