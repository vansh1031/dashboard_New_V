@echo off
rem Start the Drone Inspector web app (Windows).  Open the address it prints in a browser.
rem   run.bat                                 simulator + colour heuristic
rem   set DRONE_MODE=tello ^& run.bat          real DJI Tello (join the TELLO-xxxx Wi-Fi first)
rem PORT (default 8000) is the preferred port; a free one is taken if it is in use.
setlocal
cd /d "%~dp0"
set PYTHONUTF8=1
set "PY=python"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
if exist ".env" for /f "usebackq eol=# tokens=1,* delims==" %%a in (".env") do set "%%a=%%b"
if not defined HOST set "HOST=0.0.0.0"
if not defined PORT set "PORT=8000"
for /f %%p in ('"%PY%" scripts\free_port.py %HOST% %PORT%') do set "PORT=%%p"
if defined EDGEAI_PORT_FILE (echo %PORT%)> "%EDGEAI_PORT_FILE%"
echo Drone Inspector: http://localhost:%PORT%
"%PY%" -m uvicorn app.main:app --host %HOST% --port %PORT%
