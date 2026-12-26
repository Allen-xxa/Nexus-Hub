@echo off
setlocal
pushd "%~dp0" || exit /b 1

if not exist "node_modules\.bin\tauri.cmd" call npm.cmd ci
if errorlevel 1 goto failed
call npm.cmd run portable
if errorlevel 1 goto failed

powershell.exe -NoProfile -Command "$ErrorActionPreference = 'Stop'; $version = (Get-Content -LiteralPath 'src-tauri/tauri.conf.json' -Encoding UTF8 -Raw | ConvertFrom-Json).version; $out = New-Item -ItemType Directory -Path 'release' -Force; $zip = Join-Path $out.FullName ('nexus-hub-portable-v' + $version + '.zip'); $stage = Join-Path $out.FullName 'Nexus Hub'; if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }; New-Item -ItemType Directory -Path $stage | Out-Null; Copy-Item -LiteralPath 'src-tauri/target/release/nexus-hub.exe' -Destination (Join-Path $stage 'nexus-hub.exe'); Compress-Archive -LiteralPath $stage -DestinationPath $zip -Force; Remove-Item -LiteralPath $stage -Recurse -Force; Write-Host ('Package: ' + $zip)"
if errorlevel 1 goto failed

popd
exit /b 0

:failed
set "result=%errorlevel%"
echo Portable package failed.
popd
pause
exit /b %result%
