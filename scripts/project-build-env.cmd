@echo off
rem Keep build output where the launch, stop, and packaging scripts look for it.
for %%I in ("%~dp0..\src-tauri\target") do set "CARGO_TARGET_DIR=%%~fI"

rem Prefer the installed project version without switching nvm's system-wide symlink.
set "NODE_VERSION="
set /p NODE_VERSION=<"%~dp0..\.node-version"
if defined NODE_VERSION if defined NVM_HOME if exist "%NVM_HOME%\v%NODE_VERSION%\node.exe" if exist "%NVM_HOME%\v%NODE_VERSION%\npm.cmd" set "PATH=%NVM_HOME%\v%NODE_VERSION%;%PATH%"
if /i not "%~1"=="--no-pause" pause
exit /b 0
