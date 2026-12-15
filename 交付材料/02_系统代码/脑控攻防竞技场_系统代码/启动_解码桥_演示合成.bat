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
echo  BCI Arena - Bridge (synthetic EEG self-test)
echo  No EEG device needed. Relax/Focus every 8 s.
echo ============================================
%PY% game\algo\bridge.py --source synth --ws-port 8765 --paradigm state
echo.
echo Bridge exited. Press any key to close.
pause >nul