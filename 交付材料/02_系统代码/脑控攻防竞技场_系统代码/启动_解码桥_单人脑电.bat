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
echo  BCI Arena - Bridge (single player, real EEG)
echo  MultiDevice must forward NFV2 to 127.0.0.1:9000
echo  For 9 channels add: --p1-channels 6,7 --fs 1000
echo ============================================
%PY% game\algo\bridge.py --source tcp --port 9000 --ws-port 8765 --paradigm state
echo.
echo Bridge exited. Press any key to close.
pause >nul