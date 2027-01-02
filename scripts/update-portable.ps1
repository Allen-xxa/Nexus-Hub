param([string]$TargetExe = $env:NEXUS_PORTABLE_TARGET, [switch]$NoPause)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'wait-nexus-exit.ps1')
trap {
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    Wait-NexusExit -Skip:$NoPause
    exit 1
}

if (-not $TargetExe) {
    $installs = @([IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq Fixed | ForEach-Object {
        $path = Join-Path $_.Name 'portable_app\Nexus Hub\nexus-hub.exe'
        if (Test-Path -LiteralPath $path -PathType Leaf) { $path }
    })
    if ($installs.Count -ne 1) { throw 'Expected one portable_app\Nexus Hub installation. Specify the exact nexus-hub.exe path.' }
    $TargetExe = $installs[0]
}
$target = Get-Item -LiteralPath $TargetExe
if ($target.PSIsContainer -or $target.Name -ne 'nexus-hub.exe') { throw 'The target must be an existing nexus-hub.exe file.' }
$source = Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\src-tauri\target\release\nexus-hub.exe')
if ($source.Length -eq 0 -or $target.FullName -eq $source.FullName) { throw 'The release EXE is empty or is also the update target.' }

function Get-PortableProcesses {
    Get-CimInstance Win32_Process -Filter "Name = 'nexus-hub.exe'" | Where-Object ExecutablePath -eq $target.FullName
}

function Get-ExitWindow([uint32]$AppId) {
    # The desktop menu registration identifies the workbench window for this process.
    $menu = Join-Path $env:LOCALAPPDATA "WinRust\desktop-menu.d\nexus-hub-$AppId.tsv"
    if (Test-Path -LiteralPath $menu -PathType Leaf) {
        $lines = [IO.File]::ReadAllLines($menu)
        if ($lines.Count -ge 2 -and $lines[1] -eq $target.FullName -and $lines[0] -match "^[^\t]+\t$AppId\t([0-9]+)$") {
            return $Matches[1]
        }
    }
    $key = 'HKCU:\Software\Classes\DesktopBackground\Shell\NexusHub\shell\05-exit\command'
    $entry = Get-Item -LiteralPath $key -ErrorAction SilentlyContinue
    if (-not $entry) { return }
    $command = $entry.GetValue('')
    $exe = [regex]::Escape($target.FullName)
    if ($command -match ('^"{0}" --desktop-menu {1} ([0-9]+) 4$' -f $exe, $AppId)) { return $Matches[1] }
}

$token = [guid]::NewGuid().ToString('N')
$stage = Join-Path $target.DirectoryName ".nexus-hub-$token.tmp"
$backup = Join-Path $target.DirectoryName "nexus-hub-$token.exe.bak"
Write-Host "Updating: $($target.FullName)"
try {
    [IO.File]::Copy($source.FullName, $stage)
    $processes = @(Get-PortableProcesses)
    if ($processes | Where-Object { -not $_.CommandLine }) { throw 'Cannot safely identify the running portable process.' }
    $recoveryPattern = '\s--(?:restore-desktop-icons|scheduled-desktop-recovery)(?:\s|$)'
    $apps = @($processes | Where-Object { $_.CommandLine -notmatch $recoveryPattern -and $_.CommandLine -notmatch '\s--desktop-menu(?:\s|$)' })
    $watchers = @($processes | Where-Object CommandLine -match $recoveryPattern | ForEach-Object {
        $process = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
        if ($process) { $null = $process.Handle; $process }
    })
    foreach ($app in $apps) {
        $process = Get-Process -Id $app.ProcessId -ErrorAction SilentlyContinue
        if (-not $process) { continue }
        $null = $process.Handle
        if ($process.HasExited) { continue }
        $hwnd = Get-ExitWindow $app.ProcessId
        if (-not $hwnd) { throw 'Cannot request a safe exit. Close Nexus Hub from its menu and retry.' }
        Write-Host 'Waiting for Nexus Hub to save and exit...'
        $request = Start-Process -FilePath $target.FullName -ArgumentList @('--desktop-menu', $app.ProcessId, $hwnd, '5') -WorkingDirectory $target.DirectoryName -PassThru
        if (-not $request.WaitForExit(5000) -or $request.ExitCode -ne 0 -or -not $process.WaitForExit(15000) -or $process.ExitCode -ne 0) {
            throw 'Nexus Hub did not exit cleanly; the EXE was not replaced. Check for unsaved edits. If the installed version does not support automatic update exit, close it from its menu once and retry.'
        }
    }
    foreach ($watcher in $watchers) {
        if (-not $watcher.WaitForExit(10000) -or $watcher.ExitCode -ne 0) { throw 'Desktop recovery did not complete; the EXE was not replaced.' }
    }
    if (Get-PortableProcesses) { throw 'The portable EXE is still in use; it was not replaced.' }

    [IO.File]::Replace($stage, $target.FullName, $backup)
    Write-Host "Previous EXE: $backup"
    try {
        $restarted = Start-Process -FilePath $target.FullName -WorkingDirectory $target.DirectoryName -PassThru
    } catch {
        [IO.File]::Replace($backup, $target.FullName, [NullString]::Value)
        Start-Process -FilePath $target.FullName -WorkingDirectory $target.DirectoryName
        throw 'The new EXE could not start. The previous EXE was restored and restarted.'
    }
    if ($restarted.WaitForExit(3000)) { throw "The new EXE exited during startup (code $($restarted.ExitCode)). The previous EXE is backed up at $backup." }
    Write-Host 'Nexus Hub was updated and restarted.'
} finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Force }
}
Wait-NexusExit -Skip:$NoPause
