#Requires -Version 5.1
<#
.SYNOPSIS
    Removes the Reddilert Windows system tray app.

.DESCRIPTION
    Stops the tracked tray and server processes (after verifying their command
    lines), removes the Startup shortcut and install manifest, and leaves logs
    and data untouched. Safe to run repeatedly; no administrator rights are
    required.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Fail {
    param([string]$Message)
    Write-Host ('Uninstall failed: ' + $Message) -ForegroundColor Red
    exit 1
}

function Get-ProcessInfo {
    param([int]$TargetId)
    try {
        return Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = ' + $TargetId) -ErrorAction Stop
    }
    catch {
        return $null
    }
}

function Wait-ForProcessExit {
    param([int]$TargetId, [int]$TimeoutSeconds)
    if ($TargetId -le 0) { return $true }
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if (-not (Get-Process -Id $TargetId -ErrorAction SilentlyContinue)) { return $true }
        Start-Sleep -Milliseconds 200
    }
    return (-not [bool](Get-Process -Id $TargetId -ErrorAction SilentlyContinue))
}

function Read-TrackedPid {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    try {
        $value = 0
        if ([int]::TryParse([System.IO.File]::ReadAllText($Path).Trim(), [ref]$value)) { return $value }
    }
    catch { }
    return 0
}

function Remove-PidFile {
    param([string]$Path)
    if (Test-Path -LiteralPath $Path) {
        try { Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue } catch { }
    }
}

function Stop-TrackedProcess {
    param(
        [int]$TargetId,
        [string]$PidFile,
        [string]$RequiredPattern,
        [string]$ExpectedExecutable
    )
    if ($TargetId -le 0) {
        Remove-PidFile $PidFile
        return
    }
    $info = Get-ProcessInfo -TargetId $TargetId
    if ($null -eq $info) {
        Remove-PidFile $PidFile
        return
    }
    $commandLine = [string]$info.CommandLine
    $belongs = $false
    if (-not [string]::IsNullOrEmpty($commandLine)) {
        $belongs = [bool]($commandLine -match $RequiredPattern)
    }
    if ($belongs -and -not [string]::IsNullOrEmpty($ExpectedExecutable)) {
        $actual = [string]$info.ExecutablePath
        if (-not [string]::IsNullOrEmpty($actual)) {
            # Compare executable names rather than full paths so a Node.js
            # upgrade or symlinked install still recognises the old child.
            $expectedName = @($ExpectedExecutable -split '[\\/]')[-1]
            $actualName = @($actual -split '[\\/]')[-1]
            $belongs = $actualName.ToLowerInvariant() -eq $expectedName.ToLowerInvariant()
        }
    }
    if (-not $belongs) {
        Write-Warning ('Not stopping process ' + $TargetId + ': its command line does not belong to Reddilert.')
        Remove-PidFile $PidFile
        return
    }
    try { Stop-Process -Id $TargetId -Force -ErrorAction Stop } catch { }
    $null = Wait-ForProcessExit -TargetId $TargetId -TimeoutSeconds 10
    Remove-PidFile $PidFile
}

if ($env:OS -ne 'Windows_NT') {
    Fail 'this uninstaller only supports Windows.'
}

if ([string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
    Fail 'LOCALAPPDATA is not set.'
}

$stateDir = Join-Path $env:LOCALAPPDATA 'Reddilert'
$manifestPath = Join-Path $stateDir 'install.json'
$trayPidPath = Join-Path $stateDir 'tray.pid'
$serverPidPath = Join-Path $stateDir 'server.pid'
$startupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'Reddilert.lnk'
$defaultTrayScript = Join-Path $PSScriptRoot 'windows\ReddilertTray.ps1'

$trayScript = $defaultTrayScript
$repoPath = Split-Path -Parent $PSScriptRoot
$nodePath = ''

if (Test-Path -LiteralPath $manifestPath) {
    try {
        $manifest = [System.IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
        if ($manifest.PSObject.Properties['ScriptPath'] -and $manifest.ScriptPath) {
            $trayScript = [string]$manifest.ScriptPath
        }
        if ($manifest.PSObject.Properties['RepoPath'] -and $manifest.RepoPath) {
            $repoPath = [string]$manifest.RepoPath
        }
        if ($manifest.PSObject.Properties['NodePath'] -and $manifest.NodePath) {
            $nodePath = [string]$manifest.NodePath
        }
    }
    catch { }
}

$trayPid = Read-TrackedPid -Path $trayPidPath
if ($trayPid -gt 0) {
    Stop-TrackedProcess -TargetId $trayPid -PidFile $trayPidPath -RequiredPattern 'ReddilertTray\.ps1' -ExpectedExecutable ''
}
# Read the server PID after the tray is gone so a last-moment restart cannot
# leave an untracked child behind.
$serverPid = Read-TrackedPid -Path $serverPidPath
if ($serverPid -gt 0) {
    # Accept both the old relative argument and the tray's absolute quoted path.
    Stop-TrackedProcess -TargetId $serverPid -PidFile $serverPidPath -RequiredPattern '--env-file-if-exists=\.env (?:"[^"]*[\\/])?src[\\/]server\.js' -ExpectedExecutable $nodePath
}

# Fallback for a tray that is running without a usable PID file. Only exact
# command-line matches for this install's tray script are touched.
$scriptsToMatch = @($trayScript, $defaultTrayScript) | Select-Object -Unique
foreach ($candidate in $scriptsToMatch) {
    try {
        $staleTrays = Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            $_.CommandLine -and ([string]$_.CommandLine) -match [regex]::Escape($candidate)
        }
        foreach ($stale in $staleTrays) {
            try { Stop-Process -Id $stale.ProcessId -Force -ErrorAction Stop } catch { }
            $null = Wait-ForProcessExit -TargetId $stale.ProcessId -TimeoutSeconds 10
        }
    }
    catch { }
}

Remove-PidFile $trayPidPath
Remove-PidFile $serverPidPath

if (Test-Path -LiteralPath $startupLink) {
    Remove-Item -LiteralPath $startupLink -Force
    Write-Host ('Removed Startup shortcut: ' + $startupLink)
}
else {
    Write-Host 'Startup shortcut was not present.'
}

if (Test-Path -LiteralPath $manifestPath) {
    Remove-Item -LiteralPath $manifestPath -Force
    Write-Host ('Removed manifest: ' + $manifestPath)
}
else {
    Write-Host 'Install manifest was not present.'
}

Write-Host ''
Write-Host 'Reddilert background uninstall complete.' -ForegroundColor Green
Write-Host ('  Kept data:  ' + (Join-Path $repoPath 'data'))
Write-Host ('  Kept logs:  ' + (Join-Path $stateDir 'server.log') + ' and server.log.1')
Write-Host '  No tray will start at login. Run install-windows.ps1 to reinstall.'
