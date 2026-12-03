@echo off
rem One-time installation of every application's libraries on Windows. NEEDS INTERNET (once).
rem After this the whole platform runs with no internet. Safe to run again.
rem Needs: Python 3.11 or 3.12 64-bit (tick "Add python.exe to PATH") and Node.js 22 LTS.
setlocal EnableDelayedExpansion
cd /d "%~dp0..\.."
set "ROOT=%CD%"
set PYTHONUTF8=1
set "PY="
py -3.12 -c "import sys" >nul 2>nul && set "PY=py -3.12"
if not defined PY (py -3 -c "import sys" >nul 2>nul && set "PY=py -3")
if not defined PY (python -c "import sys" >nul 2>nul && set "PY=python")
if not defined PY (echo Python was not found - install Python 3.12 64-bit first. & goto fail)
where npm >nul 2>nul || (echo Node.js was not found - install Node.js 22 LTS first. & goto fail)
set "BAD="

echo === Digital Twin (npm) ===
pushd apps\digital-twin\backend
call npm install --no-audit --no-fund || set "BAD=!BAD! DigitalTwin"
popd

echo === EDGE AI ===
pushd apps\edge-ai
%PY% run.py --setup || set "BAD=!BAD! EDGE-AI"
popd

for %%A in (hazard-zone predictive-maintenance drone-inspector) do (
  echo === %%A ===
  pushd apps\%%A
  if not exist ".venv\Scripts\python.exe" %PY% -m venv .venv
  ".venv\Scripts\python.exe" -m pip install -q --upgrade pip
  ".venv\Scripts\python.exe" -m pip install -q -r requirements.txt || set "BAD=!BAD! %%A"
  popd
)
echo === Drone Inspector: MediaPipe (optional person check) ===
"apps\drone-inspector\.venv\Scripts\python.exe" -m pip install -q mediapipe || echo   (optional) MediaPipe could not be installed - the drone app works without the person check.

echo.
if defined BAD (echo PROBLEM with:%BAD%  - scroll up for the error. & goto fail)
echo All applications are installed. OEE Agent and Wheel Assembly need nothing.
echo Next: deploy\windows\install.bat  (start at logon + full-screen browser), or just start.bat
pause
exit /b 0
:fail
pause
exit /b 1
