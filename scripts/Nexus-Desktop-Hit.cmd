@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Nexus-Desktop-Hit.ps1"
if errorlevel 1 pause
