@echo off
setlocal
pushd "%~dp0" || exit /b 1

powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0stop-nexus-dev.ps1"
if not errorlevel 1 call npm.cmd run build
if not errorlevel 1 cargo build --manifest-path src-tauri\Cargo.toml --locked
if not errorlevel 1 powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0run-nexus-dev.ps1"
set "result=%errorlevel%"

popd
if not "%result%"=="0" pause
exit /b %result%
