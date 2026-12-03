@echo off
rem Starts the Hazardous Zone Detector in this window (used by the EdgeAI dashboard on Windows).
rem HAZARD_PORT (default 8765) is the preferred port; a free one is taken if it is in use.
rem For the stand-alone background start with a Desktop shortcut, use start.bat instead.
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set NO_BROWSER=1
set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
"%PY%" hazard_server.py
