@echo off
rem Start Predictive Maintenance (Windows). Open the address it prints in a browser.
rem Arduino on a COM port if one is plugged in, otherwise the built-in simulator.
rem PORT (default 5000) is the preferred port; a free one is taken if it is in use.
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
"%PY%" run.py %*
