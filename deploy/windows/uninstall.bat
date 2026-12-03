@echo off
rem Removes the logon tasks made by install.bat and stops the platform.
schtasks /Delete /F /TN "EdgeAI Platform" >nul 2>nul
schtasks /Delete /F /TN "EdgeAI Kiosk" >nul 2>nul
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*launcher\launcher.py*' } | ForEach-Object { taskkill /T /F /PID $_.ProcessId }" >nul 2>nul
echo The EdgeAI logon tasks were removed.
pause
