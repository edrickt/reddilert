# Installation

Install Reddilert on Windows, macOS, or Linux, keep it running in the background,
and update it.

## Run on Windows

Install the Node.js 24 LTS installer from <https://nodejs.org/en/download>, or:

```powershell
winget install OpenJS.NodeJS.LTS
```

Open a new PowerShell window and verify:

```powershell
node -v
npm -v
```

Get the code with GitHub CLI, Git, or the ZIP download, then:

```powershell
cd path\to\reddilert
npm install
npm start
```

- On first launch, Windows Defender Firewall may prompt for Node.js. Allow
  access on **Private networks** if you want phone/LAN access.
- Find your IPv4 address with `ipconfig` and use the **IPv4 Address** under your
  active Wi-Fi or Ethernet adapter, for example `http://192.168.1.19:3000`.
- Run it in native Windows/PowerShell. WSL works for development, but LAN access
  from other devices requires extra port forwarding.
- If PowerShell blocks `npm.ps1`, use `npm.cmd start` (or adjust the execution
  policy for your user).

To keep it running in the system tray, install the background app with
`npm run background:install`; see
[Run in the background](#run-in-the-background).

## Run on macOS

Install Node.js 24 from <https://nodejs.org/en/download>, or use Homebrew/nvm:

```sh
brew install node
# or: nvm install 24 && nvm use 24
node -v
```

Then:

```sh
git clone https://github.com/edrickt/reddilert.git
cd reddilert
npm install
npm start
```

- Find the Wi-Fi IP with `ipconfig getifaddr en0`. For Ethernet, use the active
  service's IPv4 address in **System Settings → Network**.
- If the macOS firewall is enabled, allow incoming connections for Node.js.
- `npm start` is a foreground process; `Ctrl+C` stops it. For a permanent host,
  install the menu bar app with `npm run background:install`; see
  [Run in the background](#run-in-the-background).

## Run on Linux

Install Node.js 24 using your distribution's current packages, NodeSource, or
nvm if the distro package is older. Verify:

```sh
node -v
npm -v
```

Then:

```sh
git clone https://github.com/edrickt/reddilert.git
cd reddilert
npm install
npm start
```

- Find the LAN address with `hostname -I` or
  `ip -4 addr show scope global`.
- Allow incoming TCP port 3000 only from your LAN in the host firewall (for
  example, UFW or firewalld). Do not expose it directly to the public internet.
- For a permanent host, install the systemd user service with
  `npm run background:install`; see
  [Run in the background](#run-in-the-background).

## Run in the background

`npm start` is a foreground process; closing the terminal stops it. For a host
that should stay up, install the background app for your platform. From the
repository root:

```sh
npm run background:install
```

This runs the installer for the current platform, and
`npm run background:uninstall` removes the app and its autostart entry.
Uninstalling leaves `data/` and the logs in place. You can also run the platform
scripts directly; their commands are listed below.

### macOS: menu bar app

```sh
bash scripts/install-macos.sh
bash scripts/uninstall-macos.sh
```

The installer compiles `Reddilert.app` into `~/Applications` (it needs the
Xcode Command Line Tools), registers the LaunchAgent
`com.reddilert.menubar`, starts it now and at login, and prints the paths. The
app lives in the menu bar only, with no Dock icon. Its menu shows the state and
URL, and has **Open Reddilert**, **Start Server** or **Stop Server**,
**Restart Server**, **Reveal Log in Finder**, **Start at Login**, and **Quit
Reddilert**. Quitting stops the server without leaving an orphan process.

**Start at Login** is on after installation; untick it in the menu to start the
app yourself. Server output and startup errors go to
`~/Library/Logs/Reddilert/server.log`; `menubar.log` and `menubar.err.log` hold
the app's own output. **Reveal Log in Finder** selects `server.log` in Finder.
The LaunchAgent runs with umask `077`, the log directory is mode `0700`, and its
log files are mode `0600`. Reinstalling also clears a disabled
login item override, so a previously disabled agent starts again.

### Windows: system tray app

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\install-windows.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\uninstall-windows.ps1
```

The installer writes `%LOCALAPPDATA%\Reddilert\install.json`, adds a Startup
shortcut, and starts the tray app hidden. No administrator rights are needed.
The tray menu has **Open Reddilert**, **Start Server** or **Stop Server**,
**Restart Server**, **Open Log**, **Start with Windows**, and **Exit**; Exit
stops the server. **Start with Windows** is on after installation; untick it to
start the tray yourself. Server output is in
`%LOCALAPPDATA%\Reddilert\server.log`.

### Linux: systemd user service

```sh
bash scripts/install-linux.sh
bash scripts/uninstall-linux.sh
```

The installer writes `~/.config/systemd/user/reddilert.service`, enables it, and
starts it. Manage it with `systemctl --user status reddilert` and
`systemctl --user restart reddilert`; follow output with
`journalctl --user -u reddilert -f`. There is no tray icon on Linux. The unit
runs with `UMask=0077`, so files the service creates stay private to your user.
It is limited to 10 starts per 60 seconds before systemd marks it failed. Add
`--linger` to the installer to start the service at boot without logging in;
the service then keeps running after you log out.

### One instance, one database

Run only one Reddilert instance against a given `data/reddilert.db`. Stop a
foreground `npm start` before installing, and do not run a second copy of the
repository against the same database. Uninstalling leaves `data/` and the logs
in place, so settings and alerts survive a reinstall.

### Moving the repository or changing Node

The installers record absolute paths to the repository and the `node`
executable. After moving or renaming the folder, switching Node versions, or
reinstalling Node, run `npm run background:install` again from the new location;
it replaces the existing autostart entry with the new paths. After
reinstalling, verify that **Start at Login** (macOS) or **Start with Windows**
(Windows) is still enabled.

### After an update

Run `git pull` and `npm install`, then restart the app: **Restart Server** in
the macOS menu or Windows tray, or `systemctl --user restart reddilert` on
Linux. A foreground `npm start` needs `Ctrl+C` and a fresh start. See
[Updating](#updating).

## Updating

```sh
git pull
npm install
```

Then restart Reddilert so it runs the new code: use **Restart Server** in the
macOS menu bar app or Windows tray, run `systemctl --user restart reddilert` on
Linux, or stop a foreground `npm start` with `Ctrl+C` and start it again. See
[Run in the background](#run-in-the-background) if you have not installed the
background app yet.

Settings and alerts live in `data/reddilert.db`, which is ignored by Git and is
not changed by an update. Back it up while the server is stopped.

## Troubleshooting

If the background app does not start, its icon shows failed, or the LAN address
is unreachable, see
[Background app troubleshooting](troubleshooting.md#background-app).

[Back to README](../README.md)
