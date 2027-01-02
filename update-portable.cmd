@echo off
setlocal
set "result=1"
set "NEXUS_PORTABLE_TARGET=%~1"
if /i "%~1"=="--no-pause" set "NEXUS_PORTABLE_TARGET="
pushd "%~dp0" || goto finish

call "%~dp0scripts\project-build-env.cmd" --no-pause
if not errorlevel 1 call npm.cmd ci
if not errorlevel 1 call npm.cmd run portable
if not errorlevel 1 powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\update-portable.ps1" -NoPause
set "result=%errorlevel%"
popd

:finish
if not "%result%"=="0" echo Portable update failed with exit code %result%.
if /i not "%~1"=="--no-pause" if /i not "%~2"=="--no-pause" pause
exit /b %result%
