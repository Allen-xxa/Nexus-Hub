function Wait-NexusExit([switch]$Skip) {
    if ($Skip -or [Console]::IsInputRedirected) { return }
    Write-Host 'Press any key to close . . .'
    try { [void][Console]::ReadKey($true) } catch [InvalidOperationException] {
        # Some PowerShell hosts do not expose a console keyboard.
    }
}
