param([switch]$SelfCheck, [switch]$NoPause)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'wait-nexus-exit.ps1')
trap {
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    Wait-NexusExit -Skip:($NoPause -or $SelfCheck)
    exit 1
}
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class DesktopHit {
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint command);
    [DllImport("user32.dll")] public static extern int GetWindowRgn(IntPtr h, IntPtr region);
    [DllImport("gdi32.dll")] public static extern IntPtr CreateRectRgn(int l, int t, int r, int b);
    [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr h);
    [DllImport("gdi32.dll")] public static extern uint GetRegionData(IntPtr h, uint size, IntPtr data);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point p);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string name);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder text, int max);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
function Get-DesktopLayers([IntPtr]$parent) {
    # GW_CHILD and GW_HWNDNEXT enumerate the direct siblings in stacking order.
    $index = 0
    for ($h = [DesktopHit]::GetWindow($parent, 5); $h -ne [IntPtr]::Zero -and $index -lt 100; $h = [DesktopHit]::GetWindow($h, 2)) {
        $index++
        $class = New-Object Text.StringBuilder 256
        [void][DesktopHit]::GetClassName($h, $class, $class.Capacity)
        if ($class.ToString() -notin @('SHELLDLL_DefView', 'Tauri Window', 'WorkerW')) { continue }
        $rect = New-Object DesktopHit+Rect
        if (-not [DesktopHit]::GetWindowRect($h, [ref]$rect)) { continue }
        $region = [DesktopHit]::CreateRectRgn(0, 0, 0, 0)
        if ($region -eq [IntPtr]::Zero) { throw 'Could not allocate region.' }
        $areas = @()
        try {
            $kind = [DesktopHit]::GetWindowRgn($h, $region)
            if ($kind -gt 1) {
                $size = [DesktopHit]::GetRegionData($region, 0, [IntPtr]::Zero)
                if ($size -lt 32) { throw 'Could not read window region.' }
                $data = [Runtime.InteropServices.Marshal]::AllocHGlobal([int]$size)
                try {
                    if ([DesktopHit]::GetRegionData($region, $size, $data) -ne $size) { throw 'Could not copy window region.' }
                    $count = [Runtime.InteropServices.Marshal]::ReadInt32($data, 8)
                    if ($count -lt 0 -or $count -gt (($size - 32) / 16)) { throw 'Invalid window region.' }
                    $areas = @(for ($j=0; $j -lt $count; $j++) {
                        $offset = 32 + (16 * $j)
                        ,@(($rect.Left + [Runtime.InteropServices.Marshal]::ReadInt32($data, $offset)), ($rect.Top + [Runtime.InteropServices.Marshal]::ReadInt32($data, ($offset + 4))), ($rect.Left + [Runtime.InteropServices.Marshal]::ReadInt32($data, ($offset + 8))), ($rect.Top + [Runtime.InteropServices.Marshal]::ReadInt32($data, ($offset + 12))))
                    })
                } finally { [Runtime.InteropServices.Marshal]::FreeHGlobal($data) }
            }
        } finally { [void][DesktopHit]::DeleteObject($region) }
        [ordered]@{ class = $class.ToString(); handle = ('0x{0:X}' -f $h.ToInt64()); zOrder = $index; visible = [DesktopHit]::IsWindowVisible($h); bounds = @($rect.Left, $rect.Top, $rect.Right, $rect.Bottom); regionType = $kind; screenRegion = $areas }
    }
}
function Get-Hit($Label) {
    $point = New-Object DesktopHit+Point
    if (-not [DesktopHit]::GetCursorPos([ref]$point)) { throw 'Cannot read mouse position.' }
    $window = [DesktopHit]::WindowFromPoint($point)
    $chain = @()
    $layers = @()
    for ($i = 0; $window -ne [IntPtr]::Zero -and $i -lt 12; $i++) {
        $class = New-Object Text.StringBuilder 256
        [void][DesktopHit]::GetClassName($window, $class, $class.Capacity)
        $ownerId = [uint32]0
        [void][DesktopHit]::GetWindowThreadProcessId($window, [ref]$ownerId)
        $owner = Get-Process -Id $ownerId -ErrorAction SilentlyContinue
        $rect = New-Object DesktopHit+Rect
        $bounds = if ([DesktopHit]::GetWindowRect($window, [ref]$rect)) { $rect.Left, $rect.Top, $rect.Right, $rect.Bottom }
        $chain += [ordered]@{ handle = ('0x{0:X}' -f $window.ToInt64()); class = $class.ToString(); process = $owner.ProcessName; bounds = @($bounds); extendedStyle = ('0x{0:X8}' -f [DesktopHit]::GetWindowLong($window, -20)) }
        if ($class.ToString() -eq 'Progman' -and $owner.ProcessName -eq 'rust-explorer') {
            $layers = @(Get-DesktopLayers $window | ForEach-Object {
                if ($_.class -eq 'Tauri Window') { $_.screenRegion = @() }
                $_
            })
        }
        $window = [DesktopHit]::GetAncestor($window, 1)
    }
    [ordered]@{ target = $Label; x = $point.X; y = $point.Y; windows = $chain; desktopLayersTopFirst = $layers }
}
$previous = [DesktopHit]::SetThreadDpiAwarenessContext([IntPtr](-4))
try {
    if ($SelfCheck) {
        $hit = Get-Hit 'self-check'
        if (-not $hit.windows.Count -or -not $hit.windows[0].class) { throw 'No hit window found; run in an interactive Windows session.' }
        $hostWindow = [DesktopHit]::FindWindow('Progman', 'rs-desktop')
        if ($hostWindow -ne [IntPtr]::Zero) { $hit.desktopLayersTopFirst = @(Get-DesktopLayers $hostWindow) }
        $hit | ConvertTo-Json -Depth 8
        return
    }
    Write-Host 'Nexus desktop click check. No settings or layout will be modified.'
    Write-Host 'Leave this window open; click the desktop targets in the order prompted.'
    $samples = @(
        foreach ($target in @('primary blank wallpaper','secondary blank wallpaper')) {
            Write-Host "Press and drag briefly, then release: $target"
            $until = [DateTime]::UtcNow.AddSeconds(45)
            while (([DesktopHit]::GetAsyncKeyState(1) -lt 0) -and ([DateTime]::UtcNow -lt $until)) { Start-Sleep -Milliseconds 15 }
            while (([DesktopHit]::GetAsyncKeyState(1) -ge 0) -and ([DateTime]::UtcNow -lt $until)) { Start-Sleep -Milliseconds 15 }
            if ([DateTime]::UtcNow -ge $until) { Write-Host 'Timed out.'; break }
            Get-Hit $target
            try { [Console]::Beep(880, 65) } catch {}
        }
    )
    $output = Join-Path $PSScriptRoot 'nexus-desktop-marquee.json'
    ConvertTo-Json -InputObject $samples -Depth 8 | Set-Content -LiteralPath $output -Encoding UTF8
    Write-Host "Saved: $output"
} finally {
    if ($previous -ne [IntPtr]::Zero) { [void][DesktopHit]::SetThreadDpiAwarenessContext($previous) }
}
Wait-NexusExit -Skip:$NoPause
