@echo off
rem Starts the EdgeAI platform automatically when this user logs on to Windows:
rem   * the dashboard launcher, hidden in the background (no window)
rem   * a full-screen (kiosk) browser showing the dashboard
rem Run once (no administrator needed). Undo with deploy\windows\uninstall.bat
setlocal
cd /d "%~dp0..\.."
set "ROOT=%CD%"
schtasks /Create /F /TN "EdgeAI Platform" /SC ONLOGON /RL LIMITED /TR "wscript.exe \"%ROOT%\deploy\windows\start-hidden.vbs\"" || goto fail
schtasks /Create /F /TN "EdgeAI Kiosk" /SC ONLOGON /RL LIMITED /DELAY 0000:15 /TR "\"%ROOT%\deploy\windows\kiosk.bat\"" || goto fail
rem start it now as well
wscript.exe "%ROOT%\deploy\windows\start-hidden.vbs"
echo.
echo Done. The dashboard starts at every logon; now at http://127.0.0.1:8095/ (or the next free port,
echo see logs\dashboard.port). Logs of each app: logs\^<app^>.log
echo Open the kiosk now with deploy\windows\kiosk.bat  - leave it with Alt+F4.
pause
exit /b 0
:fail
echo Could not create the logon tasks.
pause
exit /b 1
