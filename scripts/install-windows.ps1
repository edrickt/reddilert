#Requires -Version 5.1
<#
.SYNOPSIS
    Installs the Reddilert Windows system tray app.

.DESCRIPTION
    Verifies Windows, Node.js 24+ and nodemailer, writes the install manifest,
    creates the Startup shortcut, restarts any existing tray instance and
    starts the tray hidden. No administrator rights are required.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

function Fail {
    param([string]$Message)
    Write-Host ('Install failed: ' + $Message) -ForegroundColor Red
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

function New-StartupShortcut {
    param([string]$RepoPath, [string]$TrayScript)
    $startupDir = [Environment]::GetFolderPath('Startup')
    if (-not (Test-Path -LiteralPath $startupDir)) {
        New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
    }
    $linkPath = Join-Path $startupDir 'Reddilert.lnk'
    $powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($linkPath)
    $shortcut.TargetPath = $powershellExe
    $shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $TrayScript + '"'
    $shortcut.WorkingDirectory = $RepoPath
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'Reddilert background tray'
    $shortcut.IconLocation = (Join-Path $PSScriptRoot 'windows\reddilert-running.ico') + ',0'
    $shortcut.Save()
    return $linkPath
}

if ($env:OS -ne 'Windows_NT') {
    Fail 'this installer only supports Windows.'
}

$repoPath = Split-Path -Parent $PSScriptRoot
$trayScript = Join-Path $PSScriptRoot 'windows\ReddilertTray.ps1'
$runningIcon = Join-Path $PSScriptRoot 'windows\reddilert-running.ico'
$stoppedIcon = Join-Path $PSScriptRoot 'windows\reddilert-stopped.ico'

if (-not (Test-Path -LiteralPath (Join-Path $repoPath 'src\server.js'))) {
    Fail ('src\server.js was not found in ' + $repoPath + '. Run this script from the repository checkout.')
}
if (-not (Test-Path -LiteralPath $trayScript)) {
    Fail ('the tray script is missing: ' + $trayScript)
}
if (-not (Test-Path -LiteralPath $runningIcon)) {
    Fail ('the running tray icon is missing: ' + $runningIcon)
}
if (-not (Test-Path -LiteralPath $stoppedIcon)) {
    Fail ('the stopped tray icon is missing: ' + $stoppedIcon)
}

$nodeCommand = Get-Command -Name 'node.exe' -CommandType Application -ErrorAction SilentlyContinue
if ($null -eq $nodeCommand) {
    $nodeCommand = Get-Command -Name 'node' -CommandType Application -ErrorAction SilentlyContinue
}
if ($null -eq $nodeCommand) {
    Fail 'Node.js was not found on PATH. Install Node.js 24 or newer, then run npm install.'
}
$nodePath = [string]$nodeCommand.Source
$versionText = [string](& $nodePath --version)
$versionText = $versionText.Trim()
$versionMatch = [regex]::Match($versionText, '^v(\d+)\.')
if (-not $versionMatch.Success) {
    Fail ('could not read the Node.js version from "' + $versionText + '".')
}
$nodeMajor = [int]$versionMatch.Groups[1].Value
if ($nodeMajor -lt 24) {
    Fail ('Node.js 24 or newer is required (found ' + $versionText + ').')
}

$nodemailerPackage = Join-Path $repoPath 'node_modules\nodemailer\package.json'
if (-not (Test-Path -LiteralPath $nodemailerPackage)) {
    Fail ('nodemailer is not installed. Run "npm install" in ' + $repoPath + ' and try again.')
}

if ([string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
    Fail 'LOCALAPPDATA is not set.'
}

$stateDir = Join-Path $env:LOCALAPPDATA 'Reddilert'
$manifestPath = Join-Path $stateDir 'install.json'
$serverLog = Join-Path $stateDir 'server.log'
$trayPidPath = Join-Path $stateDir 'tray.pid'
$serverPidPath = Join-Path $stateDir 'server.pid'
New-Item -ItemType Directory -Path $stateDir -Force | Out-Null

# Remember the previous install so an older server process can still be
# recognised if Node.js or the repository moved since it was started.
$previousNodePath = ''
$previousTrayScript = ''
$previousRepoPath = ''
if (Test-Path -LiteralPath $manifestPath) {
    try {
        $previousManifest = [System.IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
        if ($previousManifest.PSObject.Properties['RepoPath'] -and $previousManifest.RepoPath) {
            $previousRepoPath = [string]$previousManifest.RepoPath
        }
        if ($previousManifest.PSObject.Properties['NodePath'] -and $previousManifest.NodePath) {
            $previousNodePath = [string]$previousManifest.NodePath
        }
        if ($previousManifest.PSObject.Properties['ScriptPath'] -and $previousManifest.ScriptPath) {
            $previousTrayScript = [string]$previousManifest.ScriptPath
        }
    }
    catch { }
}

$manifest = [ordered]@{
    RepoPath = $repoPath
    NodePath = $nodePath
    ScriptPath = $trayScript
}
$manifestJson = $manifest | ConvertTo-Json
[System.IO.File]::WriteAllText($manifestPath, $manifestJson, (New-Object System.Text.UTF8Encoding($false)))

$startupLink = New-StartupShortcut -RepoPath $repoPath -TrayScript $trayScript

# Restart any existing instance. The tray PID is stopped before the server so
# a dying tray cannot relaunch the child; both are verified before killing.
$oldTrayPid = Read-TrackedPid -Path $trayPidPath
if ($oldTrayPid -gt 0) {
    Stop-TrackedProcess -TargetId $oldTrayPid -PidFile $trayPidPath -RequiredPattern 'ReddilertTray\.ps1' -ExpectedExecutable ''
}
# Read the server PID after the tray is gone so a last-moment restart cannot
# leave an untracked child behind.
$oldServerPid = Read-TrackedPid -Path $serverPidPath
if ($oldServerPid -gt 0) {
    $expectedServerExecutable = $nodePath
    if (-not [string]::IsNullOrEmpty($previousNodePath)) { $expectedServerExecutable = $previousNodePath }
    # Accept both the old relative argument and the tray's absolute quoted path.
    Stop-TrackedProcess -TargetId $oldServerPid -PidFile $serverPidPath -RequiredPattern '--env-file-if-exists=\.env (?:"[^"]*[\\/])?src[\\/]server\.js' -ExpectedExecutable $expectedServerExecutable
}

# Fallback for a server that is running but did not leave a usable PID file.
# Only processes whose executable name matches one of our node binaries AND
# whose command line contains one of our repositories' src\server.js are
# stopped, so a server from another checkout is never touched.
$nodeExecutableNames = @()
foreach ($knownNodePath in @($nodePath, $previousNodePath)) {
    if ([string]::IsNullOrEmpty($knownNodePath)) { continue }
    $nodeExecutableNames += @($knownNodePath -split '[\\/]')[-1].ToLowerInvariant()
}
$nodeExecutableNames = @($nodeExecutableNames | Select-Object -Unique)

$serverScriptPatterns = @()
foreach ($knownRepoPath in @($repoPath, $previousRepoPath)) {
    if ([string]::IsNullOrEmpty($knownRepoPath)) { continue }
    if (-not [System.IO.Path]::IsPathRooted($knownRepoPath)) { continue }
    $trimmedRepoPath = $knownRepoPath.TrimEnd([char[]]@('\', '/'))
    if ([string]::IsNullOrEmpty($trimmedRepoPath)) { continue }
    $serverScriptPatterns += [regex]::Escape($trimmedRepoPath) + '[\\/]src[\\/]server\.js'
}
$serverScriptPatterns = @($serverScriptPatterns | Select-Object -Unique)

if ($serverScriptPatterns.Count -gt 0 -and $nodeExecutableNames.Count -gt 0) {
    $nodeProcesses = @()
    try {
        $nodeProcesses = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    }
    catch {
        Write-Warning ('Could not enumerate processes to look for an orphan Reddilert server: ' + $_.Exception.Message)
    }
    foreach ($candidate in $nodeProcesses) {
        # Never touch the installer itself.
        if ([int]$candidate.ProcessId -eq $PID) { continue }
        $candidateName = [string]$candidate.Name
        $candidateExecutable = [string]$candidate.ExecutablePath
        if (-not [string]::IsNullOrEmpty($candidateExecutable)) {
            $candidateName = @($candidateExecutable -split '[\\/]')[-1]
        }
        if ($nodeExecutableNames -notcontains $candidateName.ToLowerInvariant()) { continue }
        $commandLine = [string]$candidate.CommandLine
        if ([string]::IsNullOrEmpty($commandLine)) { continue }
        $belongsToRepo = $false
        foreach ($serverScriptPattern in $serverScriptPatterns) {
            if ($commandLine -match $serverScriptPattern) {
                $belongsToRepo = $true
                break
            }
        }
        if (-not $belongsToRepo) { continue }
        try {
            Stop-Process -Id $candidate.ProcessId -Force -ErrorAction Stop
            if (-not (Wait-ForProcessExit -TargetId $candidate.ProcessId -TimeoutSeconds 10)) {
                Write-Warning ('Orphan server process ' + $candidate.ProcessId + ' did not exit within 10 seconds.')
            }
        }
        catch {
            Write-Warning ('Could not stop orphan server process ' + $candidate.ProcessId + ': ' + $_.Exception.Message)
        }
    }
}

# Fallback for an instance that is running but did not leave a usable PID file.
$trayScriptsToMatch = @($trayScript, $previousTrayScript) | Where-Object { -not [string]::IsNullOrEmpty($_) } | Select-Object -Unique
foreach ($candidateTrayScript in $trayScriptsToMatch) {
    try {
        $staleTrays = Get-CimInstance -ClassName Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            $_.CommandLine -and ([string]$_.CommandLine) -match [regex]::Escape($candidateTrayScript)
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

$powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $powershellExe)) {
    $powershellCommand = Get-Command -Name 'powershell.exe' -CommandType Application -ErrorAction SilentlyContinue
    if ($null -eq $powershellCommand) {
        Fail 'powershell.exe was not found.'
    }
    $powershellExe = [string]$powershellCommand.Source
}

$trayArguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $trayScript + '"'
Start-Process -FilePath $powershellExe -ArgumentList $trayArguments -WindowStyle Hidden | Out-Null

$startDeadline = (Get-Date).AddSeconds(15)
$newTrayPid = 0
while ((Get-Date) -lt $startDeadline) {
    $newTrayPid = Read-TrackedPid -Path $trayPidPath
    if ($newTrayPid -gt 0) { break }
    Start-Sleep -Milliseconds 250
}

if ($newTrayPid -le 0) {
    Fail ('the tray was launched but did not report a PID within 15 seconds, so nothing is running. Check ' + $serverLog + ' and run the installer again.')
}
elseif (-not (Get-Process -Id $newTrayPid -ErrorAction SilentlyContinue)) {
    Fail ('the tray process ' + $newTrayPid + ' exited immediately, so nothing is running. Another Reddilert tray may already be running; stop it and run the installer again.')
}

Write-Host ''
Write-Host 'Reddilert background install complete.' -ForegroundColor Green
Write-Host ('  Repository:  ' + $repoPath)
Write-Host ('  Node.js:     ' + $nodePath + ' (' + $versionText + ')')
Write-Host ('  Tray script: ' + $trayScript)
Write-Host ('  Manifest:    ' + $manifestPath)
Write-Host ('  Server log:  ' + $serverLog)
Write-Host ('  Startup:     ' + $startupLink)
Write-Host ('  Running icon: ' + $runningIcon)
Write-Host ('  Stopped icon: ' + $stoppedIcon)
Write-Host ''
Write-Host 'Look for the Reddilert icon in the notification area. Double-click it to open Reddilert.'
