<#
.SYNOPSIS
同步 Nexus Hub 的应用版本。

.EXAMPLE
pwsh -NoProfile -File .\sync-version.ps1 0.1.1

.EXAMPLE
pwsh -NoProfile -File .\sync-version.ps1 -Version v0.2.0 -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param([string]$Version, [switch]$NoPause)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'scripts\wait-nexus-exit.ps1')
trap {
    Write-Error -ErrorRecord $_ -ErrorAction Continue
    Wait-NexusExit -Skip:$NoPause
    exit 1
}
Set-StrictMode -Version Latest
$root = $PSScriptRoot
$versionFile = Join-Path $root 'VERSION'
$old = [System.IO.File]::ReadAllText($versionFile)
Write-Host "当前版本号：$($old.Trim())"
if ([string]::IsNullOrWhiteSpace($Version)) { $Version = Read-Host '请输入版本号（例如 0.1.1）' }
$version = $Version.Trim() -replace '^[vV]', ''
if ($version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$') {
    throw "版本号格式无效：$Version。请使用 SemVer 格式，例如 0.1.1。"
}

$files = @(
    @{ Path = 'package.json'; Pattern = '(?m)^(  "version"\s*:\s*")[^"]+("\s*,?\s*)$' },
    @{ Path = 'package-lock.json'; Pattern = '(?m)^(  "version"\s*:\s*")[^"]+("\s*,?\s*)$' },
    @{ Path = 'package-lock.json'; Pattern = '(?m)^(    "": \{\r?\n      "name": "nexus-hub",\r?\n      "version": ")[^"]+("\s*,?\s*)$' },
    @{ Path = 'src-tauri/Cargo.toml'; Pattern = '(?m)^(version\s*=\s*")[^"]+("\s*)$' },
    @{ Path = 'src-tauri/tauri.conf.json'; Pattern = '(?m)^(  "version"\s*:\s*")[^"]+("\s*,?\s*)$' },
    @{ Path = 'src-tauri/Cargo.lock'; Pattern = '(?ms)(^\[\[package\]\]\r?\nname = "nexus-hub"\r?\nversion = ")[^"]+("\r?$)' }
)
$updates = @{}
foreach ($entry in $files) {
    $path = Join-Path $root $entry.Path
    if (-not $updates.ContainsKey($path)) { $updates[$path] = [System.IO.File]::ReadAllText($path) }
    $regex = [regex]::new($entry.Pattern)
    if ($regex.Matches($updates[$path]).Count -ne 1) { throw "在 $($entry.Path) 中未能唯一定位版本字段；未写入任何文件。" }
    $updates[$path] = $regex.Replace($updates[$path], ('${1}' + $version + '${2}'), 1)
}
$newline = if ($old.Contains("`r`n")) { "`r`n" } else { "`n" }
$updates[$versionFile] = $version + $(if ($old.EndsWith("`n")) { $newline })

if ($PSCmdlet.ShouldProcess($root, "同步应用版本为 $version")) {
    foreach ($path in $updates.Keys) { [System.IO.File]::WriteAllText($path, $updates[$path], [System.Text.UTF8Encoding]::new($false)) }
    $checks = @(
        [System.IO.File]::ReadAllText($versionFile).Trim(),
        ([System.IO.File]::ReadAllText((Join-Path $root 'package.json')) | ConvertFrom-Json).version,
        ([System.IO.File]::ReadAllText((Join-Path $root 'src-tauri/tauri.conf.json')) | ConvertFrom-Json).version
    )
    $lock = [System.IO.File]::ReadAllText((Join-Path $root 'package-lock.json'))
    $checks += [regex]::Match($lock, '(?m)^  "version": "([^"]+)",?\r?$').Groups[1].Value
    $checks += [regex]::Match($lock, '(?m)^    "": \{\r?\n      "name": "nexus-hub",\r?\n      "version": "([^"]+)",?\r?$').Groups[1].Value
    $checks += [regex]::Match([System.IO.File]::ReadAllText((Join-Path $root 'src-tauri/Cargo.toml')), '(?m)^version\s*=\s*"([^"]+)"\s*$').Groups[1].Value
    $checks += [regex]::Match([System.IO.File]::ReadAllText((Join-Path $root 'src-tauri/Cargo.lock')), '(?ms)^\[\[package\]\]\r?\nname = "nexus-hub"\r?\nversion = "([^"]+)"').Groups[1].Value
    if (@($checks | Where-Object { $_ -cne $version }).Count) { throw "版本同步校验失败：$($checks -join ', ')" }
    Write-Host "版本已同步为 $version（$($updates.Count) 个文件，所有入口校验通过）。"
} else {
    Write-Host "预览完成：将同步 $($updates.Count) 个文件，未写入。"
}
Wait-NexusExit -Skip:$NoPause
