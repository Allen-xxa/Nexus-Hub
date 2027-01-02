param([switch]$NoPause)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts\wait-nexus-exit.ps1')
trap {
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    Wait-NexusExit -Skip:$NoPause
    exit 1
}

Set-Location -LiteralPath $PSScriptRoot
$entry = Join-Path $PSScriptRoot 'node_modules\vite\bin\vite.js'
$vite = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList "`"$entry`" --host 127.0.0.1 --port 1420 --strictPort" -NoNewWindow -PassThru
try {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while ($true) {
        if ($vite.HasExited) { throw 'Vite stopped before Nexus Hub could start.' }
        if (@(Get-NetTCPConnection -LocalPort 1420 -State Listen -OwningProcess $vite.Id -ErrorAction SilentlyContinue).Count) { break }
        if ([DateTime]::UtcNow -ge $deadline) { throw 'Timed out waiting for the Nexus Hub development server.' }
        Start-Sleep -Milliseconds 200
    }

    # cargo run puts the Hub and its recovery process in a kill-on-close Windows job.
    $env:NEXUS_HUB_DEV_CONSOLE = '1'
    $hub = Start-Process -FilePath (Join-Path $PSScriptRoot 'src-tauri\target\debug\nexus-hub.exe') -NoNewWindow -PassThru
    $hub.WaitForExit()
    $result = $hub.ExitCode
} finally {
    if (-not $vite.HasExited) { Stop-Process -InputObject $vite }
}
if ($result -ne 0) { Write-Host "Nexus Hub exited with code $result." }
Wait-NexusExit -Skip:$NoPause
exit $result
