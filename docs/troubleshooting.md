# Troubleshooting

Fixes for startup, background app, and runtime problems.

## Background app

- **macOS: no icon or no start at login** — check **System Settings → General →
  Login Items** for Reddilert and approve it if macOS disabled it, then make
  sure **Start at Login** is ticked in the menu. Reinstalling restores the
  LaunchAgent. See [macOS menu bar app](installation.md#macos-menu-bar-app).
- **The icon shows failed** — open the log. Startup errors such as an occupied
  port or a bad `.env` are recorded there. Fix the cause, then use **Start
  Server** or **Restart Server**. See
  [Run in the background](installation.md#run-in-the-background).

## Runtime and polling

- **Port already in use** — another process, often an old foreground
  `npm start`, holds the port. Find it with `lsof -i :3000` on macOS/Linux or
  `netstat -ano | findstr :3000` on Windows, stop it, then restart the app or
  background service. You can also change the port in **Settings → Server** and
  restart. See [Run in the background](installation.md#run-in-the-background).
- **`node: bad option` or syntax errors on startup** — check `node -v`.
  Reddilert requires Node.js 24 or newer; older distro packages may not work.
  See [Installation](installation.md).
- **Windows: `npm.ps1 cannot be loaded`** — use `npm.cmd start` or
  `npm.cmd install`, or adjust the PowerShell execution policy for your user.
- **LAN address does not load** — allow Node.js on **Private networks** in
  Windows Defender Firewall, allow incoming connections for Node.js in the macOS
  firewall, or open TCP 3000 from your LAN in the Linux host firewall (UFW,
  firewalld). Check Host and Port in **Settings → Server** (restart after
  changing them), confirm the IPv4 address (`ipconfig` on Windows), ensure both
  devices are on the same network, and check whether the router isolates
  wireless clients. `http://localhost:3000` keeps working when the LAN is
  blocked. See [Configuration](configuration.md) and
  [Installation](installation.md).
- **"Reddit refused the request (HTTP 403)"** — this is Reddit blocking
  anonymous access. Use **Settings → Reddit → Arctic Shift** (or Auto), or
  configure OAuth credentials. See [Reddit access](reddit-access.md).
- **Alerts are delayed by tens of minutes** — Arctic Shift ingestion lag, not
  the poller. Use OAuth for near-real-time checks. See
  [Reddit access](reddit-access.md).
- **No email arrives** — open **Settings → Email**. Save your SMTP settings,
  then use **Test recipient → Send test** and inspect the server log. Gmail
  needs 2FA, an app password (not your normal password), and a From address that
  matches the authenticated Gmail account. See [Email setup](email-setup.md).
- **LAN page does not load** — check Host and Port in **Settings → Server**
  (restart after changing them), ensure both devices are on the same network,
  allow TCP 3000 in the host firewall, and check whether the router isolates
  wireless clients. See [Configuration](configuration.md).
- **Links in emails point to localhost** — set **Settings → Server → Base URL**
  to the LAN address. It applies to new emails immediately. See
  [Configuration](configuration.md).
- **No match even though the post exists** — keywords are literal substrings;
  posts must be created after the alert, appear in the newest 100, and be
  fetched by the current source. Use **Check now** to inspect the last error.
  See [How polling behaves](configuration.md#how-polling-behaves).

[Back to README](../README.md)
