@echo off
setlocal
set "result=1"
pushd "%~dp0" || goto finish

call "%~dp0scripts\project-build-env.cmd" --no-pause
if errorlevel 1 goto done
call npm.cmd ci
if errorlevel 1 goto done
call npm.cmd run portable
if errorlevel 1 goto done

powershell.exe -NoProfile -Command "$ErrorActionPreference = 'Stop'; $version = (Get-Content -LiteralPath 'src-tauri/tauri.conf.json' -Encoding UTF8 -Raw | ConvertFrom-Json).version; $out = New-Item -ItemType Directory -Path 'release' -Force; $zip = Join-Path $out.FullName ('nexus-hub-portable-v' + $version + '.zip'); $stage = Join-Path $out.FullName 'Nexus Hub'; if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }; New-Item -ItemType Directory -Path $stage | Out-Null; Copy-Item -LiteralPath 'src-tauri/target/release/nexus-hub.exe' -Destination (Join-Path $stage 'nexus-hub.exe'); Compress-Archive -LiteralPath $stage -DestinationPath $zip -Force; Remove-Item -LiteralPath $stage -Recurse -Force; Write-Host ('Package: ' + $zip)"

:done
set "result=%errorlevel%"
popd

:finish
if not "%result%"=="0" echo Portable package failed with exit code %result%.
if /i not "%~1"=="--no-pause" pause
exit /b %result%
