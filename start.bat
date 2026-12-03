@echo off
rem Starts the EdgeAI platform on Windows: the dashboard on http://127.0.0.1:8090/
rem (or the next free port). Every application is started from its dashboard card.
rem Close this window or press Ctrl+C to stop it (and every app it started).
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set "PY="
py -3 -c "import sys" >nul 2>nul && set "PY=py -3"
if not defined PY (python -c "import sys" >nul 2>nul && set "PY=python")
if not defined PY (
  echo Python 3.11+ was not found. Install it from https://www.python.org/downloads/
  echo and tick "Add python.exe to PATH", then run this file again.
  pause
  exit /b 1
)
%PY% launcher\launcher.py
