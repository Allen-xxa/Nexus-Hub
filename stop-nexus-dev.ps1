param([switch]$NoPause)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts\wait-nexus-exit.ps1')
trap {
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    Wait-NexusExit -Skip:$NoPause
    exit 1
}

# Also stop an older build in this project before it can hold the desktop or data open.
$legacySuffix = -join (112, 111, 99 | ForEach-Object { [char]$_ })
$names = @('nexus-hub.exe', "nexus-hub-$legacySuffix.exe")
$executables = foreach ($profile in 'debug', 'release') {
    foreach ($name in $names) { Join-Path $PSScriptRoot "src-tauri\target\$profile\$name" }
}
$instances = @(Get-CimInstance Win32_Process -Filter (($names | ForEach-Object { "Name = '$_'" }) -join ' OR ') | Where-Object {
    $_.ExecutablePath -in $executables
})
if ($instances | Where-Object { -not $_.CommandLine }) {
    throw 'Cannot identify an existing Nexus Hub process safely. Close it manually.'
}

# Only close main processes. The recovery processes must exit on their own.
$watcherPattern = '\s--(?:restore-desktop-icons|scheduled-desktop-recovery)(?:\s|$)'
$watchers = @($instances | Where-Object { $_.CommandLine -match $watcherPattern } | ForEach-Object {
    $process = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    if ($process) { $null = $process.Handle; $process }
})
$instances | Where-Object { $_.CommandLine -notmatch $watcherPattern -and $_.CommandLine -notmatch '\s--desktop-menu(?:\s|$)' } | ForEach-Object {
    $process = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
    if ($process) {
        $null = $process.Handle
        Stop-Process -InputObject $process
        if (-not $process.WaitForExit(8000)) { throw 'Nexus Hub did not stop. Close it manually.' }
    }
}
foreach ($watcher in $watchers) {
    if (-not $watcher.WaitForExit(8000) -or $watcher.ExitCode -ne 0) {
        throw 'Nexus Hub could not confirm desktop recovery. Check Show desktop icons before restarting.'
    }
}

$deadline = [DateTime]::UtcNow.AddSeconds(5)
while ([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 1420) {
    if ([DateTime]::UtcNow -ge $deadline) {
        throw 'Port 1420 is still in use. Close the old development server and try again.'
    }
    Start-Sleep -Milliseconds 200
}
Wait-NexusExit -Skip:$NoPause
