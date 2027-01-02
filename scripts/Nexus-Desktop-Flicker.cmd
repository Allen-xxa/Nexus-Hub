@echo off
setlocal
set "pause_arg="
if /i "%~1"=="--no-pause" set "pause_arg=-NoPause"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0Nexus-Desktop-Flicker.ps1" %pause_arg%
set "result=%errorlevel%"
rem Exit code 2 means the script already displayed the error and handled the pause.
if not "%result%"=="0" if not "%result%"=="2" if not defined pause_arg pause
exit /b %result%
