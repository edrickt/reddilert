#Requires -Version 5.1
<#
.SYNOPSIS
    Reddilert background tray application for Windows.

.DESCRIPTION
    Hidden WinForms NotifyIcon app. Owns the Reddilert node server as a child
    process, writes the shared log format, restarts on unexpected exits and
    exposes start/stop/restart/log/startup/exit controls in the tray menu.

    Installed and launched by scripts/install-windows.ps1. It can also be run
    directly:
        powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ReddilertTray.ps1
#>
[CmdletBinding()]
param()

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if (-not ('Reddilert.ServerHost' -as [type])) {
    Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

namespace Reddilert
{
    public static class TrayNative
    {
        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        private static extern IntPtr GetConsoleWindow();

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        public static void HideConsole()
        {
            IntPtr handle = GetConsoleWindow();
            if (handle != IntPtr.Zero)
            {
                ShowWindow(handle, 0);
            }
        }
    }

    // Owns one node.exe child and appends its stdout/stderr to a single log
    // file. Stream pumping lives in .NET threads so the PowerShell UI thread
    // only ever polls simple properties.
    public sealed class ServerHost : IDisposable
    {
        private readonly object gate = new object();
        private readonly object writeGate = new object();
        private Process process;
        private StreamWriter writer;
        private Thread stdoutThread;
        private Thread stderrThread;

        public bool IsRunning
        {
            get
            {
                Process p;
                lock (gate) { p = process; }
                if (p == null) { return false; }
                try { return !p.HasExited; }
                catch { return false; }
            }
        }

        public int ProcessId
        {
            get
            {
                Process p;
                lock (gate) { p = process; }
                if (p == null) { return 0; }
                try { return p.Id; }
                catch { return 0; }
            }
        }

        public int ExitCode
        {
            get
            {
                Process p;
                lock (gate) { p = process; }
                if (p == null) { return -1; }
                try { return p.HasExited ? p.ExitCode : -1; }
                catch { return -1; }
            }
        }

        public void Start(string fileName, string arguments, string workingDirectory, string logPath)
        {
            lock (gate)
            {
                if (process != null)
                {
                    throw new InvalidOperationException("A server process is already tracked.");
                }

                FileStream stream = new FileStream(logPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite);
                StreamWriter logWriter = new StreamWriter(stream, new UTF8Encoding(false));
                logWriter.AutoFlush = true;
                writer = logWriter;

                ProcessStartInfo info = new ProcessStartInfo(fileName, arguments);
                info.WorkingDirectory = workingDirectory;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardOutput = true;
                info.RedirectStandardError = true;
                info.StandardOutputEncoding = new UTF8Encoding(false);
                info.StandardErrorEncoding = new UTF8Encoding(false);

                Process started = new Process();
                started.StartInfo = info;
                try
                {
                    if (!started.Start())
                    {
                        throw new InvalidOperationException("Process.Start returned false.");
                    }
                }
                catch
                {
                    try { started.Dispose(); } catch { }
                    try { logWriter.Dispose(); } catch { }
                    writer = null;
                    throw;
                }

                process = started;
                stdoutThread = new Thread(delegate() { Pump(started.StandardOutput); });
                stdoutThread.IsBackground = true;
                stdoutThread.Start();
                stderrThread = new Thread(delegate() { Pump(started.StandardError); });
                stderrThread.IsBackground = true;
                stderrThread.Start();
            }
        }

        private void Pump(StreamReader reader)
        {
            try
            {
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    lock (writeGate)
                    {
                        if (writer != null) { writer.WriteLine(line); }
                    }
                }
            }
            catch { }
            finally
            {
                try { reader.Dispose(); } catch { }
            }
        }

        private static void Join(Thread thread)
        {
            if (thread == null) { return; }
            try { thread.Join(3000); } catch { }
        }

        public void Stop()
        {
            Process p;
            Thread outThread;
            Thread errThread;
            lock (gate)
            {
                p = process;
                process = null;
                outThread = stdoutThread;
                errThread = stderrThread;
                stdoutThread = null;
                stderrThread = null;
            }

            if (p != null)
            {
                try { if (!p.HasExited) { p.Kill(); } } catch { }
                try { p.WaitForExit(5000); } catch { }
            }

            Join(outThread);
            Join(errThread);

            lock (writeGate)
            {
                if (writer != null)
                {
                    try { writer.Flush(); } catch { }
                    try { writer.Dispose(); } catch { }
                    writer = null;
                }
            }

            if (p != null) { try { p.Dispose(); } catch { } }
        }

        public void Dispose()
        {
            Stop();
        }
    }
}
'@
}

[Reddilert.TrayNative]::HideConsole()

$script:MutexName = 'Local\ReddilertTray'
$script:DefaultUrl = 'http://localhost:3000'
$script:StateDir = $null
$script:LogPath = $null
$script:TrayPidPath = $null
$script:ServerPidPath = $null
$script:StartupLink = $null
$script:RepoPath = $null
$script:NodePath = $null
$script:ScriptPath = $null
$script:serverHost = New-Object Reddilert.ServerHost
$script:tray = $null
$script:timer = $null
$script:mutex = $null
$script:runningIcon = $null
$script:stoppedIcon = $null
$script:failedIcon = $null
$script:stopItem = $null
$script:startItem = $null
$script:restartItem = $null
$script:openItem = $null
$script:openLogItem = $null
$script:startWithWindowsItem = $null
$script:exitItem = $null
$script:state = 'stopped'
$script:lastFailure = ''
$script:startedAt = $null
$script:readyAt = $null
$script:restartAt = $null
$script:crashTimes = New-Object 'System.Collections.Generic.List[datetime]'
$script:exiting = $false
$script:hadMutex = $false

function Show-TrayError {
    param([string]$Message)
    [System.Windows.Forms.MessageBox]::Show($Message, 'Reddilert', [System.Windows.Forms.MessageBoxButtons]::OK, [System.Windows.Forms.MessageBoxIcon]::Warning) | Out-Null
}

function Read-LogSegment {
    if (-not (Test-Path -LiteralPath $script:LogPath)) { return '' }
    $stream = $null
    $reader = $null
    $text = ''
    try {
        $stream = [System.IO.File]::Open($script:LogPath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $reader = New-Object -TypeName System.IO.StreamReader -ArgumentList @($stream, [System.Text.Encoding]::UTF8)
        $text = $reader.ReadToEnd()
    }
    catch {
        return ''
    }
    finally {
        if ($null -ne $reader) { try { $reader.Dispose() } catch { } }
        if ($null -ne $stream) { try { $stream.Dispose() } catch { } }
    }
    $marker = '=== Reddilert server start '
    $index = $text.LastIndexOf($marker, [System.StringComparison]::Ordinal)
    if ($index -ge 0) { return $text.Substring($index) }
    return $text
}

function Get-ServerUrl {
    $segment = Read-LogSegment
    if ([string]::IsNullOrEmpty($segment)) { return $script:DefaultUrl }
    # Only trust the server's own startup banner. Post titles and other logged
    # payloads can contain "Local: http://..." (for example an email failure),
    # so match the exact line written by src/log.js and keep the first banner
    # after the last start marker. The banner is logged before polling begins.
    $banner = [regex]::Match($segment, '(?m)^\S+ INFO Local: (http://\S+)[ \t]*\r?$')
    if ($banner.Success) { return $banner.Groups[1].Value }
    return $script:DefaultUrl
}

function Test-ServerReady {
    $segment = Read-LogSegment
    return $segment.Contains('Listening on ')
}

function Write-PidFile {
    param([string]$Path, [int]$ProcessId)
    [System.IO.File]::WriteAllText($Path, [string]$ProcessId, (New-Object System.Text.UTF8Encoding($false)))
}

function Remove-PidFile {
    param([string]$Path)
    if (Test-Path -LiteralPath $Path) {
        try { Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue } catch { }
    }
}

function Read-PidFile {
    param([string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) { return 0 }
    try {
        $value = 0
        if ([int]::TryParse([System.IO.File]::ReadAllText($Path).Trim(), [ref]$value)) { return $value }
    }
    catch { }
    return 0
}

function Remove-OwnTrayPid {
    if (-not (Test-Path -LiteralPath $script:TrayPidPath)) { return }
    try {
        if ([System.IO.File]::ReadAllText($script:TrayPidPath).Trim() -eq [string]$PID) {
            Remove-Item -LiteralPath $script:TrayPidPath -Force -ErrorAction SilentlyContinue
        }
    }
    catch { }
}

function Rotate-Log {
    if (-not (Test-Path -LiteralPath $script:LogPath)) { return }
    $length = (Get-Item -LiteralPath $script:LogPath).Length
    if ($length -le 5MB) { return }
    $archive = $script:LogPath + '.1'
    if (Test-Path -LiteralPath $archive) { Remove-Item -LiteralPath $archive -Force }
    Move-Item -LiteralPath $script:LogPath -Destination $archive -Force
}

function New-StartupShortcut {
    $startupDir = [Environment]::GetFolderPath('Startup')
    if (-not (Test-Path -LiteralPath $startupDir)) {
        New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
    }
    $linkPath = Join-Path $startupDir 'Reddilert.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($linkPath)
    $shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $shortcut.Arguments = '-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $script:ScriptPath + '"'
    $shortcut.WorkingDirectory = $script:RepoPath
    $shortcut.WindowStyle = 7
    $shortcut.Description = 'Reddilert background tray'
    $shortcut.IconLocation = (Join-Path $PSScriptRoot 'reddilert-running.ico') + ',0'
    $shortcut.Save()
    return $linkPath
}

function Set-TrayState {
    param([string]$State)
    $script:state = $State
    Update-TrayVisuals
}

function Update-TrayVisuals {
    if ($null -eq $script:tray) { return }
    $url = Get-ServerUrl
    $icon = $script:stoppedIcon
    $label = 'Stopped'
    switch ($script:state) {
        'running' { $icon = $script:runningIcon; $label = 'Running' }
        'starting' { $icon = $script:stoppedIcon; $label = 'Starting...' }
        'restarting' { $icon = $script:stoppedIcon; $label = 'Restarting...' }
        'failed' { $icon = $script:failedIcon; $label = 'Failed' }
        default { $icon = $script:stoppedIcon; $label = 'Stopped' }
    }
    if ($null -ne $icon) { $script:tray.Icon = $icon }
    # URL comes before the failure reason so truncation never hides it.
    $text = 'Reddilert - ' + $label + ' - ' + $url
    if ($script:state -eq 'failed' -and -not [string]::IsNullOrEmpty($script:lastFailure)) {
        $text = $text + ' - ' + $script:lastFailure
    }
    $text = $text -replace "[`r`n`t]+", ' '
    if ($text.Length -gt 63) { $text = $text.Substring(0, 60) + '...' }
    $script:tray.Text = $text
}

function Update-Menu {
    if ($null -eq $script:startItem) { return }
    $busy = ($script:state -eq 'running' -or $script:state -eq 'starting' -or $script:state -eq 'restarting')
    $script:openItem.Enabled = $true
    $script:startItem.Visible = -not $busy
    $script:startItem.Enabled = -not $busy
    $script:stopItem.Visible = $busy
    $script:stopItem.Enabled = $busy
    $script:restartItem.Enabled = $true
    $script:openLogItem.Enabled = $true
    $script:exitItem.Enabled = $true
    $script:startWithWindowsItem.Checked = Test-Path -LiteralPath $script:StartupLink
}

function Stop-Server {
    try { $script:serverHost.Stop() } catch { }
    Remove-PidFile $script:ServerPidPath
}

function Start-Server {
    if ($script:serverHost.IsRunning) { return }
    if ([string]::IsNullOrEmpty($script:NodePath) -or -not (Test-Path -LiteralPath $script:NodePath)) {
        $script:lastFailure = 'Node.js was not found. Run install-windows.ps1 again.'
        Set-TrayState 'failed'
        return
    }
    $serverScript = Join-Path $script:RepoPath 'src\server.js'
    if (-not (Test-Path -LiteralPath $serverScript)) {
        $script:lastFailure = 'src\server.js is missing from ' + $script:RepoPath
        Set-TrayState 'failed'
        return
    }
    try {
        New-Item -ItemType Directory -Path $script:StateDir -Force | Out-Null
        Rotate-Log
        $marker = '=== Reddilert server start ' + [DateTime]::UtcNow.ToString('o') + ' ==='
        [System.IO.File]::AppendAllText($script:LogPath, $marker + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
        # Pass the absolute script path so an orphaned server can be identified
        # by its command line even when server.pid is missing. Quote it for
        # repositories whose path contains spaces.
        $serverArguments = '--env-file-if-exists=.env "' + $serverScript + '"'
        $script:serverHost.Start($script:NodePath, $serverArguments, $script:RepoPath, $script:LogPath)
    }
    catch {
        $script:lastFailure = 'Could not start Node: ' + $_.Exception.Message
        Set-TrayState 'failed'
        return
    }
    $serverProcessId = $script:serverHost.ProcessId
    if ($serverProcessId -gt 0) {
        try { Write-PidFile $script:ServerPidPath $serverProcessId } catch { }
    }
    $script:startedAt = Get-Date
    $script:readyAt = $null
    $script:restartAt = $null
    Set-TrayState 'starting'
}

function Invoke-ManualStart {
    $script:crashTimes.Clear()
    $script:restartAt = $null
    $script:readyAt = $null
    Start-Server
}

function Invoke-ManualStop {
    Stop-Server
    $script:crashTimes.Clear()
    $script:restartAt = $null
    $script:readyAt = $null
    Set-TrayState 'stopped'
}

function Invoke-ManualRestart {
    Stop-Server
    $script:crashTimes.Clear()
    $script:restartAt = $null
    $script:readyAt = $null
    Start-Server
}

function Handle-ServerExit {
    $exitCode = $script:serverHost.ExitCode
    Stop-Server
    $now = Get-Date
    $script:crashTimes.Add($now)
    $recent = New-Object 'System.Collections.Generic.List[datetime]'
    foreach ($stamp in $script:crashTimes) {
        if (($now - $stamp).TotalSeconds -le 60) { $recent.Add($stamp) }
    }
    $script:crashTimes = $recent
    if ($recent.Count -ge 5) {
        $script:lastFailure = 'server exited ' + $recent.Count + ' times in 60 s (last exit code ' + $exitCode + ')'
        Set-TrayState 'failed'
        return
    }
    $script:restartAt = $now.AddSeconds(2)
    $script:lastFailure = 'server exited (code ' + $exitCode + ')'
    Set-TrayState 'restarting'
}

function Invoke-Tick {
    if ($script:exiting) { return }
    $now = Get-Date
    if ($script:state -eq 'starting' -or $script:state -eq 'running') {
        if (-not $script:serverHost.IsRunning) {
            Handle-ServerExit
            return
        }
        if ($script:state -eq 'starting') {
            if (Test-ServerReady) {
                $script:readyAt = $now
                Set-TrayState 'running'
            }
            elseif ($null -ne $script:startedAt -and ($now - $script:startedAt).TotalSeconds -gt 30) {
                Stop-Server
                $script:lastFailure = 'server did not become ready within 30 seconds'
                Set-TrayState 'failed'
            }
        }
        elseif ($null -ne $script:readyAt -and ($now - $script:readyAt).TotalSeconds -ge 60) {
            if ($script:crashTimes.Count -gt 0) { $script:crashTimes.Clear() }
            $script:readyAt = $null
        }
        return
    }
    if ($script:state -eq 'restarting') {
        if ($null -ne $script:restartAt -and $now -ge $script:restartAt) {
            Start-Server
        }
    }
}

function Open-Reddilert {
    $url = Get-ServerUrl
    try {
        Start-Process -FilePath $url | Out-Null
    }
    catch {
        Show-TrayError ('Could not open ' + $url + "`r`n" + $_.Exception.Message)
    }
}

function Open-Log {
    try {
        if (-not (Test-Path -LiteralPath $script:LogPath)) {
            [System.IO.File]::WriteAllText($script:LogPath, '', (New-Object System.Text.UTF8Encoding($false)))
        }
        Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $script:LogPath + '"') | Out-Null
    }
    catch {
        Show-TrayError ('Could not open the log:' + "`r`n" + $_.Exception.Message)
    }
}

function Toggle-StartWithWindows {
    try {
        if (Test-Path -LiteralPath $script:StartupLink) {
            Remove-Item -LiteralPath $script:StartupLink -Force
        }
        else {
            New-StartupShortcut | Out-Null
        }
    }
    catch {
        Show-TrayError ('Could not update the Startup shortcut:' + "`r`n" + $_.Exception.Message)
    }
    Update-Menu
}

function Invoke-Exit {
    if ($script:exiting) { return }
    $script:exiting = $true
    if ($null -ne $script:timer) { $script:timer.Stop() }
    Stop-Server
    Remove-OwnTrayPid
    if ($null -ne $script:tray) {
        $script:tray.Visible = $false
        $script:tray.Dispose()
        $script:tray = $null
    }
    [System.Windows.Forms.Application]::Exit()
}

# ---- bootstrap -----------------------------------------------------------

if ([string]::IsNullOrEmpty($env:LOCALAPPDATA)) {
    [System.Windows.Forms.MessageBox]::Show('LOCALAPPDATA is not set; Reddilert cannot start.', 'Reddilert') | Out-Null
    exit 1
}

$script:StateDir = Join-Path $env:LOCALAPPDATA 'Reddilert'
$script:LogPath = Join-Path $script:StateDir 'server.log'
$script:TrayPidPath = Join-Path $script:StateDir 'tray.pid'
$script:ServerPidPath = Join-Path $script:StateDir 'server.pid'
$script:StartupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'Reddilert.lnk'

$manifestPath = Join-Path $script:StateDir 'install.json'
if (Test-Path -LiteralPath $manifestPath) {
    try {
        $manifest = [System.IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
        if ($manifest.PSObject.Properties['RepoPath'] -and $manifest.RepoPath) {
            if (Test-Path -LiteralPath ([string]$manifest.RepoPath)) { $script:RepoPath = [string]$manifest.RepoPath }
        }
        if ($manifest.PSObject.Properties['NodePath'] -and $manifest.NodePath) {
            $script:NodePath = [string]$manifest.NodePath
        }
    }
    catch { }
}

if ([string]::IsNullOrEmpty($script:RepoPath)) {
    $script:RepoPath = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
}

if ([string]::IsNullOrEmpty($script:NodePath) -or -not (Test-Path -LiteralPath $script:NodePath)) {
    $nodeCommand = Get-Command -Name 'node.exe' -CommandType Application -ErrorAction SilentlyContinue
    if ($null -eq $nodeCommand) {
        $nodeCommand = Get-Command -Name 'node' -CommandType Application -ErrorAction SilentlyContinue
    }
    if ($null -ne $nodeCommand) { $script:NodePath = $nodeCommand.Source }
}

if (-not [string]::IsNullOrEmpty($PSCommandPath)) {
    $script:ScriptPath = $PSCommandPath
}
else {
    $script:ScriptPath = Join-Path $PSScriptRoot 'ReddilertTray.ps1'
}

$script:mutex = New-Object -TypeName System.Threading.Mutex -ArgumentList @($false, $script:MutexName)
try {
    $script:hadMutex = $script:mutex.WaitOne(0)
}
catch [System.Threading.AbandonedMutexException] {
    $script:hadMutex = $true
}
if (-not $script:hadMutex) {
    $script:mutex.Dispose()
    $script:mutex = $null
    exit 0
}

New-Item -ItemType Directory -Path $script:StateDir -Force | Out-Null
Write-PidFile $script:TrayPidPath $PID

$fallbackIcon = [System.Drawing.SystemIcons]::Application
$smallIconSize = [System.Windows.Forms.SystemInformation]::SmallIconSize
$runningIcoPath = Join-Path $PSScriptRoot 'reddilert-running.ico'
$stoppedIcoPath = Join-Path $PSScriptRoot 'reddilert-stopped.ico'
try {
    if (Test-Path -LiteralPath $runningIcoPath) {
        $script:runningIcon = New-Object -TypeName System.Drawing.Icon -ArgumentList @($runningIcoPath, [int]$smallIconSize.Width, [int]$smallIconSize.Height)
    }
}
catch { }
try {
    if (Test-Path -LiteralPath $stoppedIcoPath) {
        $script:stoppedIcon = New-Object -TypeName System.Drawing.Icon -ArgumentList @($stoppedIcoPath, [int]$smallIconSize.Width, [int]$smallIconSize.Height)
    }
}
catch { }
if ($null -eq $script:runningIcon) { $script:runningIcon = $fallbackIcon }
if ($null -eq $script:stoppedIcon) { $script:stoppedIcon = $fallbackIcon }
$script:failedIcon = [System.Drawing.SystemIcons]::Error

[System.Windows.Forms.Application]::EnableVisualStyles()

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$script:openItem = New-Object -TypeName System.Windows.Forms.ToolStripMenuItem -ArgumentList 'Open Reddilert'
$script:startItem = New-Object -TypeName System.Windows.Forms.ToolStripMenuItem -ArgumentList 'Start Server'
$script:stopItem = New-Object -TypeName System.Windows.Forms.ToolStripMenuItem -ArgumentList 'Stop Server'
$script:restartItem = New-Object -TypeName System.Windows.Forms.ToolStripMenuItem -ArgumentList 'Restart Server'
$script:openLogItem = New-Object -TypeName System.Windows.Forms.ToolStripMenuItem -ArgumentList 'Open Log'
$script:startWithWindowsItem = New-Object -TypeName System.Windows.Forms.ToolStripMenuItem -ArgumentList 'Start with Windows'
$script:exitItem = New-Object -TypeName System.Windows.Forms.ToolStripMenuItem -ArgumentList 'Exit'

$null = $menu.Items.Add($script:openItem)
$null = $menu.Items.Add($script:startItem)
$null = $menu.Items.Add($script:stopItem)
$null = $menu.Items.Add($script:restartItem)
$null = $menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$null = $menu.Items.Add($script:openLogItem)
$null = $menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$null = $menu.Items.Add($script:startWithWindowsItem)
$null = $menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$null = $menu.Items.Add($script:exitItem)

$script:openItem.add_Click({ Open-Reddilert })
$script:startItem.add_Click({ Invoke-ManualStart })
$script:stopItem.add_Click({ Invoke-ManualStop })
$script:restartItem.add_Click({ Invoke-ManualRestart })
$script:openLogItem.add_Click({ Open-Log })
$script:startWithWindowsItem.add_Click({ Toggle-StartWithWindows })
$script:exitItem.add_Click({ Invoke-Exit })
$menu.add_Opening({ Update-Menu })

$script:tray = New-Object System.Windows.Forms.NotifyIcon
$script:tray.Icon = $script:stoppedIcon
$script:tray.Text = 'Reddilert'
$script:tray.ContextMenuStrip = $menu
$script:tray.Visible = $true
$script:tray.add_MouseDoubleClick({ Open-Reddilert })

$script:timer = New-Object System.Windows.Forms.Timer
$script:timer.Interval = 500
$script:timer.add_Tick({ Invoke-Tick })
$script:timer.Start()

try {
    Update-Menu
    Start-Server
    [System.Windows.Forms.Application]::Run()
}
finally {
    $script:exiting = $true
    if ($null -ne $script:timer) {
        try { $script:timer.Stop() } catch { }
        try { $script:timer.Dispose() } catch { }
        $script:timer = $null
    }
    try { Stop-Server } catch { }
    Remove-OwnTrayPid
    if ($null -ne $script:tray) {
        try { $script:tray.Visible = $false } catch { }
        try { $script:tray.Dispose() } catch { }
        $script:tray = $null
    }
    if ($null -ne $script:runningIcon -and $script:runningIcon -ne $fallbackIcon) { try { $script:runningIcon.Dispose() } catch { } }
    if ($null -ne $script:stoppedIcon -and $script:stoppedIcon -ne $fallbackIcon) { try { $script:stoppedIcon.Dispose() } catch { } }
    if ($null -ne $script:mutex) {
        try { $script:mutex.ReleaseMutex() } catch { }
        try { $script:mutex.Dispose() } catch { }
        $script:mutex = $null
    }
}
