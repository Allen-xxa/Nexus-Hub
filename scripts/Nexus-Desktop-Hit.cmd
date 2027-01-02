@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Nexus-Desktop-Hit.ps1" -NoPause
set "result=%errorlevel%"
if /i not "%~1"=="--no-pause" pause
exit /b %result%
