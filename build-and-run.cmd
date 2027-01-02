@echo off
setlocal
set "result=1"
pushd "%~dp0" || goto finish

call "%~dp0scripts\project-build-env.cmd" --no-pause
if not errorlevel 1 powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0stop-nexus-dev.ps1" -NoPause
if not errorlevel 1 call npm.cmd run build
if not errorlevel 1 call cargo build --manifest-path src-tauri\Cargo.toml --locked
if not errorlevel 1 powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0run-nexus-dev.ps1" -NoPause
set "result=%errorlevel%"
popd

:finish
if not "%result%"=="0" echo Nexus Hub stopped with exit code %result%.
if /i not "%~1"=="--no-pause" pause
exit /b %result%
