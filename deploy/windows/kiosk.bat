@echo off
rem Opens the dashboard full-screen (kiosk) in Microsoft Edge or Google Chrome. Leave with Alt+F4.
setlocal
cd /d "%~dp0..\.."
set "PORT=8090"
rem wait up to 2 minutes for the dashboard; it writes the port it really got to logs\dashboard.port
for /l %%i in (1,1,120) do (
  if exist "logs\dashboard.port" set /p PORT=<"logs\dashboard.port"
  call :up && goto open
  timeout /t 1 /nobreak >nul
)
:open
set "URL=http://127.0.0.1:%PORT%/"
set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --kiosk "%URL%" --edge-kiosk-type=fullscreen --no-first-run --user-data-dir="%LOCALAPPDATA%\EdgeAI\kiosk-profile"
) else if exist "%CHROME%" (
  start "" "%CHROME%" --kiosk "%URL%" --no-first-run --user-data-dir="%LOCALAPPDATA%\EdgeAI\kiosk-profile"
) else (
  start "" "%URL%"
)
exit /b 0
:up
curl -sf -o nul "http://127.0.0.1:%PORT%/api/health" >nul 2>nul
exit /b %errorlevel%
