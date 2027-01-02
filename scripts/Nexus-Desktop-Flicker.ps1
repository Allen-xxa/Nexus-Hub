param([switch]$SelfCheck, [switch]$NoPause)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'wait-nexus-exit.ps1')
trap {
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    Wait-NexusExit -Skip:($NoPause -or $SelfCheck)
    exit 2
}

function Wait-CaptureDecision($Clock, [scriptblock]$ReadKey) {
    while ($Clock.Elapsed.TotalSeconds -lt 60) {
        switch (& $ReadKey) {
            'Enter' { return 'save' }
            'Escape' { return 'discard' }
        }
        Start-Sleep -Milliseconds 50
    }
    return 'timeout'
}

if ($SelfCheck) {
    $clock = [pscustomobject]@{ Elapsed = [TimeSpan]::FromSeconds(59) }
    if ((Wait-CaptureDecision $clock { 'Enter' }) -ne 'save') { throw 'Enter did not save.' }
    if ((Wait-CaptureDecision $clock { 'Escape' }) -ne 'discard') { throw 'Esc did not discard.' }
    $clock.Elapsed = [TimeSpan]::FromSeconds(60)
    if ((Wait-CaptureDecision $clock { throw 'Read after deadline.' }) -ne 'timeout') { throw 'Deadline did not stop capture.' }
    Write-Host 'Capture controls self-check passed.'
    return
}

if ([Console]::IsInputRedirected) { throw 'Run this script in an interactive console.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $launchArgs = @('-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', ('"{0}"' -f $PSCommandPath))
    if ($NoPause) { $launchArgs += '-NoPause' }
    Start-Process powershell.exe -Verb RunAs -ArgumentList $launchArgs
    return
}

$wpr = Join-Path $env:SystemRoot 'System32\wpr.exe'
$instance = 'NexusDesktopFlicker'
$recording = $false
try {
    $output = Join-Path $env:LOCALAPPDATA 'NexusHub\flicker-captures'
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    $start = [DateTimeOffset]::UtcNow
    & $wpr -start DesktopComposition.Light -filemode -instancename $instance
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the Windows desktop composition trace.' }
    $recording = $true
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $ready = [DateTimeOffset]::UtcNow
    while ([Console]::KeyAvailable) { [void][Console]::ReadKey($true) }
    Write-Host 'Recording for up to 60 seconds. Flash: focus this window and press ENTER. No flash: wait, or press ESC to discard.'
    $decision = Wait-CaptureDecision $clock {
        if ([Console]::KeyAvailable) { [Console]::ReadKey($true).Key.ToString() }
    }
    if ($decision -eq 'save') {
        $marked = [DateTimeOffset]::UtcNow
        $capture = Join-Path $output ('desktop-flicker-{0:yyyyMMdd-HHmmss-fff}Z' -f $marked)
        Write-Host 'Capture stopped. Saving ETL, please wait...'
        & $wpr -stop "$capture.etl" "Nexus desktop flicker reported at $($marked.ToString('o')) UTC" -skipPdbGen -compress -instancename $instance
        if ($LASTEXITCODE -ne 0) { throw 'Windows Performance Recorder could not save the trace.' }
        $recording = $false
        @("requested_start_utc=$($start.ToString('o'))", "ready_utc=$($ready.ToString('o'))", "marked_utc=$($marked.ToString('o'))", "marked_local=$($marked.ToLocalTime().ToString('o'))") |
            Set-Content -LiteralPath "$capture.txt" -Encoding UTF8
        Write-Host "Saved: $capture.etl"
    } else {
        & $wpr -cancel -instancename $instance
        if ($LASTEXITCODE -ne 0) { throw 'Windows Performance Recorder could not discard the trace.' }
        $recording = $false
        Write-Host 'Discarded. Run the launcher again for another minute.'
    }
} finally {
    if ($recording) { & $wpr -cancel -instancename $instance }
}
Wait-NexusExit -Skip:$NoPause
