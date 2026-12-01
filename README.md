# Reddilert

Self-hosted email alerts for new Reddit posts that match your keywords.

One Node process (plus an optional menu bar/tray helper), SQLite storage, a
small browser UI, and no bundler. Runs on your LAN at
`http://<your-ip>:3000`.

![Reddilert demo — adding a keyword alert for r/programming and checking it for new matches](docs/reddilert-demo.gif)

## What it does

- Watches subreddits for keywords (case-insensitive substring match on the post
  title and body; match any or all keywords).
- Checks each alert about once a minute, emails a matching post once, and never
  repeats it.
- Shows recent matches and the last poll error in the UI.
- Supports pause/resume, manual "Check now", and test emails.
- Configures email, Reddit access, polling, server address, and access
  protection from the Settings tab; saved secrets are masked.
- Optionally protects the UI/API with a password.

## Contents

- [What it does](#what-it-does)
- [Requirements](#requirements)
- [Quick start](#quick-start-all-platforms)
- [Run on Windows](#run-on-windows), [macOS](#run-on-macos), or
  [Linux](#run-on-linux)
- [First-run setup](#first-run-setup)
- [Run in the background](#run-in-the-background)
- [Updating](#updating)
- [Email providers](#email-which-service-should-i-use)
- [Reddit access](#reddit-access-read-this)
- [Polling](#how-polling-behaves)
- [Configuration](#configuration)
- [API](#api)
- [Security](#security-and-lan-notes)
- [Project layout](#project-layout)
- [Development and tests](#development-and-tests)
- [Troubleshooting](#troubleshooting)

## Requirements

- **Node.js 24 or newer** (npm is included). The app uses the built-in
  `node:sqlite` module and `fetch`, so there is no native build step.
- Windows 10/11, macOS, or Linux.
- A modern browser.
- **macOS background app only:** Xcode Command Line Tools for `swiftc`
  (`xcode-select --install`). The menu bar helper is compiled locally once
  during installation.
- Git is optional if you download the repository ZIP instead.
- A mailbox with SMTP access if you want real email alerts. Console mode works
  with no email account.

The repository is private. If you clone it on another machine, authenticate to
GitHub first (`gh auth login`, Git Credential Manager, or your SSH key).

## Quick start (all platforms)

With GitHub CLI:

```sh
gh repo clone edrickt/reddilert
cd reddilert
npm install
npm start
```

Or with Git:

```sh
git clone https://github.com/edrickt/reddilert.git
cd reddilert
npm install
npm start
```

You can also download the repository ZIP from GitHub and extract it. The
commands after extraction are the same.

The server prints a **Local** and a **LAN** URL. Open the Local URL on this
machine. The LAN URL is refused in a browser until an app password is set, so
finish [first-run setup](#first-run-setup) before opening it from your phone. It
binds to `0.0.0.0:3000` by default.

`npm start` runs in the foreground. To keep Reddilert running after you close
the terminal, install the background app with `npm run background:install`; see
[Run in the background](#run-in-the-background).

`.env` is optional. The Settings tab is the normal configuration path and takes
precedence. To use a file-based fallback:

- Windows PowerShell: `Copy-Item .env.example .env`
- macOS/Linux: `cp .env.example .env`

`.env` can contain SMTP, OAuth, and app-password secrets. Restrict it to your
user with `chmod 600 .env` (on Windows it inherits your profile's ACL).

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

## First-run setup

Open `http://localhost:3000` on the host.

1. **Settings → Server:** set **Base URL** to `http://<LAN-IP>:3000` so links in
   email work from your phone. Save. Host and port changes need a restart.
2. **Settings → Email:** choose SMTP and configure your provider. Save, then use
   **Test recipient → Send test**. Console mode prints alerts to the terminal.
3. **Settings → Access:** set an app password before exposing the app on the LAN.
   Reload and sign in after changing it. Browser access from non-loopback
   clients is refused until this is set; then open
   `http://<LAN-IP>:3000` from another device.
4. Add your first alert from the Alerts tab.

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
The LaunchAgent runs with umask `077` (decimal `63`), the log directory is mode
`0700`, and its log files are mode `0600`. Reinstalling also clears a disabled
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

### Background app troubleshooting

- **Port already in use** — another process, often an old foreground
  `npm start`, holds the port. Find it with `lsof -i :3000` on macOS/Linux or
  `netstat -ano | findstr :3000` on Windows, stop it, then restart from the menu
  or with `systemctl --user restart reddilert`. Change the port in **Settings →
  Server** and restart.
- **macOS: no icon or no start at login** — check **System Settings → General →
  Login Items** for Reddilert and approve it if macOS disabled it, then make
  sure **Start at Login** is ticked in the menu. Reinstalling restores the
  LaunchAgent.
- **LAN address is unreachable** — allow Node.js on **Private networks** in
  Windows Defender Firewall, allow incoming connections for Node.js in the macOS
  firewall, or open TCP 3000 from your LAN in the Linux host firewall (UFW,
  firewalld). `http://localhost:3000` keeps working when the LAN is blocked.
- **The icon shows failed** — open the log. Startup errors such as an occupied
  port or a bad `.env` are recorded there. Fix the cause, then use **Start
  Server** or **Restart Server**.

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

## Email: which service should I use?

**For "email me when a post matches", Gmail SMTP with a Google App Password is
the simplest option.** It is free, needs no domain, and delivers straight to
your inbox. The catch: Gmail requires 2-Step Verification enabled on the
account, and the From address must be the same Gmail address.

| Provider | Best for | Notes |
| --- | --- | --- |
| Gmail SMTP | Personal alerts to your own inbox | Enable 2FA, create an App Password, use the same address as `EMAIL_FROM`. |
| Zoho Mail | Personal, free organization, or custom domain | Use the SMTP host shown in Zoho's Server Configurations; usually `smtp.zoho.com` or `smtppro.zoho.com`. |
| Brevo | A custom sender without using Gmail | Free tier is plenty; verify the sender address in Brevo first. |
| Resend | A domain you own | Sending to arbitrary recipients requires a verified domain. |
| Mailtrap Email Sandbox | Checking formatting in development | Captures mail; nothing is delivered to a real inbox. |
| Mailtrap Email Sending | Real alerts with a verified domain | Use `live.smtp.mailtrap.io`, username `api`, API token as password. |

### Gmail setup (recommended for personal accounts)

1. Turn on 2-Step Verification for your Google account.
2. Open <https://myaccount.google.com/apppasswords> and create an app password
   named `Reddilert`. Use the 16 characters **without spaces**.
3. Open **Settings → Email** and set:

| Field | Value |
| --- | --- |
| Delivery | SMTP |
| From | `Your Name <you@gmail.com>` |
| SMTP host | `smtp.gmail.com` |
| Port | `587` |
| Implicit TLS | off |
| Username | `you@gmail.com` |
| Password | your 16-character app password |

4. Save, then enter your address under **Test recipient** and use **Send test**.
   You can also use **Test email** on an alert. Gmail's From address must match
   the authenticated account.

**Do not check “Implicit TLS” on port 587.** Gmail's port 587 uses STARTTLS;
turn the checkbox off. Only port 465 uses implicit TLS and should have it on.
Checking it on 587 produces an OpenSSL “wrong version number” error. The app
also blocks saving that combination.

**Current Gmail caveat:** app passwords still work for eligible personal accounts
with 2FA, but Google recommends OAuth and this app uses password-based SMTP.
App passwords are unavailable with Advanced Protection, security-key-only 2FA,
or when a Workspace admin restricts them. Less Secure Apps no longer works. If
your account is restricted, use Zoho or another SMTP provider.

### Zoho Mail setup

Use the exact server shown in Zoho **Settings → Mail Accounts → Server
Configurations**; it depends on account type and data center.

| Field | Personal / free organization | Paid custom domain |
| --- | --- | --- |
| Delivery | SMTP | SMTP |
| From | the Zoho address (or an alias) | the domain address (or an alias) |
| SMTP host | `smtp.zoho.com` or regional host | `smtppro.zoho.com` or regional host |
| Port | `465` with implicit TLS on, or `587` with it off | same |
| Username | full Zoho address | full Zoho address |
| Password | account password; app-specific password if 2FA | same |

Zoho's From address must match the authenticated account or an alias. Zoho's
free-plan availability and client access vary by region and account; if SMTP is
not enabled for your mailbox, use a paid plan or another provider.

### Mailtrap setup

Mailtrap's **Email Sandbox** and **Email Sending** are separate products, but
both use the same SMTP fields:

| Field | Email Sandbox (testing) | Email Sending (real alerts) |
| --- | --- | --- |
| Delivery | SMTP | SMTP |
| From | any address you control | an address at your **verified** domain |
| Host | `sandbox.smtp.mailtrap.io` | `live.smtp.mailtrap.io` |
| Port | `2525` or `587` (or `465` with implicit TLS) | `587` |
| Implicit TLS | off for 2525/587; on for 465 | off (STARTTLS) |
| Username | sandbox username | `api` |
| Password | sandbox password | Mailtrap API token |

Copy the sandbox credentials from **Mailtrap → Sandboxes → Integration → SMTP**.
For Email Sending, verify your sending domain in Mailtrap first, then copy the
credentials from **Live Sending → Sending Setup → SMTP**.

The sandbox captures messages instead of delivering them. Use Email Sending for
actual alerts. In both cases, save the settings, then use **Send test** (or
**Test email** on an alert) to confirm delivery.

If Gmail is not an option, use Zoho Mail or Brevo's SMTP relay (see the
commented preset in [`.env.example`](.env.example)), or Mailtrap Email Sending.
Resend works too, but only after verifying a sending domain. The same SMTP
values can still be supplied through `.env` if you prefer; Settings take
precedence.

## Reddit access: read this

Reddit has tightened anonymous access. As of late 2026, `/r/<sub>/new.json` is
frequently answered with HTTP 403, and the official Data API expects approved
OAuth credentials. Reddilert therefore defaults to a zero-credential fallback
so it works immediately:

| `REDDIT_SOURCE` | What it does | Freshness |
| --- | --- | --- |
| `auto` (default) | OAuth if credentials are set, otherwise Arctic Shift | — |
| `oauth` | Official Reddit Data API | Best; near real-time |
| `arctic` | [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift) archive API | Usually minutes, sometimes ~30 minutes |
| `public` | Unauthenticated `reddit.com` JSON | Fresh if Reddit allows your IP; often 403 |
| `fixture` | Replay local JSON from `fixtures/reddit/` | Offline only |

**For reliable, fast alerts, configure OAuth.** Create a `script` app at
<https://www.reddit.com/prefs/apps>, then open **Settings → Reddit**, set Source
to **Reddit OAuth**, enter the client ID and secret, and save.

Reddit's current policy asks developers to register for Data API access (see
[Accessing Reddit Data](https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data)).
Approval is not instant and may be refused. If that is not available to you,
leave **Auto** or **Arctic Shift** selected: Arctic Shift is a third-party
community archive with no uptime guarantees and ingestion delay, but no signup.
Settings override the equivalent `.env` values.

Use the **Offline fixture** source for a local demo. It expects
`fixtures/reddit/<subreddit>.json` in Reddit listing format; the included
[`programming.json`](fixtures/reddit/programming.json) shows the shape.

## How polling behaves

- Every `POLL_TICK_SECONDS` (15s) the worker looks for alerts due for a check.
- Each alert is checked at most every `SUBSCRIPTION_INTERVAL_SECONDS` (60s).
- It reads the newest posts (up to 100) and records them locally.
- Only posts created after the alert was created are eligible to email. The
  first check therefore establishes a baseline instead of sending a backlog.
- If the worker was down longer than `POLL_MAX_GAP_SECONDS` (6 hours), older
  posts are skipped instead of flooding your inbox.
- Each post is emailed at most once per alert. Failed sends are recorded and
  shown in the UI, but not retried automatically (to avoid duplicates).
- `MAX_EMAILS_PER_TICK` caps email attempts per poll cycle (25 by default).
- Match history is pruned after 30 days.

## Configuration

Use the **Settings** tab for normal configuration. Settings are stored in the
SQLite database, apply immediately to email, Reddit, polling, the base URL, and
access control, and take precedence over `.env`.

Host and port changes are stored immediately but take effect after restarting
the app. The database path remains a startup setting because it is needed before
the database can be opened.

`.env` is optional: it supplies starting values, the database path, and the log
level. See [`.env.example`](.env.example) for a fully commented copy. If you
never create a `.env`, the built-in defaults apply and everything else can be
configured in the UI.

The table below lists the environment fallback for each setting. Fields marked
with an asterisk are also editable in Settings.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` * | `3000` | HTTP port |
| `HOST` * | `0.0.0.0` | Bind address; `127.0.0.1` for local-only |
| `BASE_URL` * | `http://localhost:3000` | Public URL used in emails |
| `DATABASE_PATH` | `./data/reddilert.db` | SQLite file |
| `APP_PASSWORD` * | empty | HTTP Basic password for the UI/API; empty leaves browser access loopback-only |
| `API_TOKEN` * | empty | Bearer token for scripted API calls |
| `REDDIT_SOURCE` * | `auto` | `auto`, `oauth`, `arctic`, `public`, `fixture` |
| `REDDIT_CLIENT_ID` / `_SECRET` * | empty | OAuth credentials |
| `REDDIT_USER_AGENT` * | Reddilert UA | Identify your requests |
| `FIXTURE_DIR` * | `./fixtures/reddit` | Replay JSON directory for `REDDIT_SOURCE=fixture` |
| `REDDIT_MIN_INTERVAL_MS` * | 5000 Arctic / 6000 public / 1000 OAuth | Request spacing |
| `POLL_TICK_SECONDS` * | `15` | Worker wake-up interval |
| `SUBSCRIPTION_INTERVAL_SECONDS` * | `60` | Minimum time between checks per alert |
| `POLL_MAX_GAP_SECONDS` * | `21600` | Outage/backlog guard |
| `MAX_EMAILS_PER_TICK` * | `25` | Email attempt cap |
| `EMAIL_DRIVER` * | `console` | `console` or `smtp` |
| `EMAIL_FROM` * | `Reddilert <alerts@example.com>` | From address; must be allowed by provider |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` * | empty / `587` / `false` | SMTP connection; `SMTP_SECURE=true` for 465 |
| `SMTP_USER` / `SMTP_PASS` * | empty | SMTP login |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

Limits: at most 50 alerts, 20 keywords per alert, 64 characters per keyword.
Secrets entered in Settings are stored unencrypted in `data/reddilert.db`.
Protect the sensitive files: use `chmod 600 .env`, and note that Reddilert
creates `data/` with mode `0700` and `data/reddilert.db` (plus its `-wal` and
`-shm` files) with mode `0600`. The macOS LaunchAgent uses umask `077` and the
Linux unit uses `UMask=0077`, so other files created by the
background server are private too.

## API

The browser UI uses the same JSON API. It is available at `/api`; `GET
/healthz` requires no credentials. Without an app password or API token it is
loopback-only, like the rest of the app.

```sh
# List alerts and runtime status
curl -s http://localhost:3000/api/state

# Create an alert
curl -s -X POST http://localhost:3000/api/subscriptions \
  -H 'Content-Type: application/json' \
  -d '{"subreddit":"programming","keywords":"rust, self-hosted","matchMode":"any","email":"you@example.com"}'

# Check one alert immediately, send a test email, pause it, delete it
curl -s -X POST http://localhost:3000/api/subscriptions/1/check
curl -s -X POST http://localhost:3000/api/subscriptions/1/test-email
curl -s -X PATCH http://localhost:3000/api/subscriptions/1 \
  -H 'Content-Type: application/json' -d '{"active":false}'
curl -s -X DELETE http://localhost:3000/api/subscriptions/1

# Recent matches for an alert
curl -s 'http://localhost:3000/api/subscriptions/1/matches?limit=50'
```

If an app password is set in **Settings → Access**, add `-u any:your-password`
or use the browser's login prompt. If an API token is set, send
`Authorization: Bearer <token>`.

Read and update settings:

```sh
# Saved settings (nested view; secrets are masked)
curl -s http://localhost:3000/api/settings

# Update settings (flat form payload; blank secrets keep saved values)
curl -s -X PUT http://localhost:3000/api/settings \
  -H 'Content-Type: application/json' -d @settings.json

# Send a test email using saved email settings
curl -s -X POST http://localhost:3000/api/settings/test-email \
  -H 'Content-Type: application/json' -d '{"to":"you@example.com"}'
```

`GET /api/settings` returns a nested, masked view. `PUT` expects the flat fields
the Settings tab submits (see `readSettingsForm()` in
[`public/app.js`](public/app.js)), not that view. The numeric fields are
required; blank secret fields keep their saved values, and `clearSmtpPass`,
`clearRedditClientSecret`, `clearAppPassword`, and `clearApiToken` remove them.

## Security and LAN notes

The app is designed for a trusted home LAN. Without an app password and an API
token, only loopback clients are accepted, so unauthenticated access is limited
to this machine.

- There is no HTTPS. Use this on a trusted home LAN only. Do not port-forward it
  to the internet; if you need remote access, put it behind a reverse proxy with
  TLS and authentication (Tailscale/WireGuard is a simpler option).
- To use the UI from another device on the LAN, set an app password in
  **Settings → Access** first; LAN clients that do not authenticate are refused.
  For scripted API access from another device, set `API_TOKEN`; the browser UI
  still requires the app password. Set the password before binding to
  `0.0.0.0`. The server logs a warning at startup if it listens beyond loopback
  without authentication.
- Settings, including SMTP and OAuth secrets, are stored unencrypted in
  `data/reddilert.db`. Secrets are never returned by the settings API. Keep the
  database private (`data/` is mode `0700` and the database files are mode
  `0600`), and use `chmod 600 .env` if you put secrets in the file fallback.
- The settings API masks saved passwords and tokens. Leaving a secret field
  blank keeps the existing value; use its remove checkbox to clear it.
- An API token alone cannot authenticate the browser UI. Set an app password
  alongside it for browser access; the server rejects token-only settings saved
  through the UI.
- The app has one shared admin login, not per-user accounts.

## Project layout

| Path | Purpose |
| --- | --- |
| `src/server.js` | Process startup, settings loading, polling loop, shutdown |
| `src/app.js` | HTTP server, JSON API, auth, static file serving |
| `src/poller.js` | Alert scheduling, deduplication, email caps |
| `src/reddit.js` | OAuth, Arctic Shift, public JSON, and fixture sources |
| `src/match.js` | Case-insensitive keyword matching |
| `src/mailer.js` | Console and SMTP delivery, alert/test email templates |
| `src/db.js` | SQLite schema and queries |
| `src/settings.js` | Settings validation, persistence, live runtime updates |
| `public/` | HTML, CSS, and browser JavaScript; no build step |
| `scripts/` | Background installers and platform menu bar/tray helpers |
| `docs/` | README demo GIF |
| `test/` | Node test runner files; no network needed |
| `fixtures/reddit/` | Offline Reddit listing fixtures |
| `data/` | Generated SQLite database and secrets; ignored by Git |

## Development and tests

```sh
npm test          # node:test, no network access
npm run dev       # restart on source changes
```

Tests cover keyword matching, poll eligibility/dedupe/email caps/failure
recording, settings validation and live runtime reloads, API CRUD,
authorization, settings endpoints, and the static UI shell.

## Troubleshooting

- **`node: bad option` or syntax errors on startup** — check `node -v`. Reddilert
  requires Node.js 24 or newer; older distro packages may not work.
- **Windows: `npm.ps1 cannot be loaded`** — use `npm.cmd start` or
  `npm.cmd install`, or adjust the PowerShell execution policy for your user.
- **Windows: the LAN URL times out** — allow Node.js on Private networks in
  Windows Defender Firewall, and confirm the IPv4 address from `ipconfig`.
- **"Reddit refused the request (HTTP 403)"** — this is Reddit blocking
  anonymous access. Use **Settings → Reddit → Arctic Shift** (or Auto), or
  configure OAuth credentials.
- **Alerts are delayed by tens of minutes** — Arctic Shift ingestion lag, not
  the poller. Use OAuth for near-real-time checks.
- **No email arrives** — open **Settings → Email**. Save your SMTP settings,
  then use **Test recipient → Send test** and inspect the server log. Gmail
  needs 2FA, an app password (not your normal password), and a From address that
  matches the authenticated Gmail account.
- **LAN page does not load** — check Host and Port in **Settings → Server**
  (restart after changing them), ensure both devices are on the same network,
  allow TCP 3000 in the host firewall, and check whether the router isolates
  wireless clients.
- **Links in emails point to localhost** — set **Settings → Server → Base URL**
  to the LAN address. It applies to new emails immediately.
- **Port already in use** — change Port in **Settings → Server** and restart the
  app, or stop the process using it. Find it with `lsof -i :3000` on macOS/Linux,
  or `netstat -ano | findstr :3000` on Windows.
- **No match even though the post exists** — keywords are literal substrings;
  posts must be created after the alert, appear in the newest 100, and be
  fetched by the current source. Use **Check now** to inspect the last error.

Data lives in `data/reddilert.db` (SQLite, WAL mode). Back up that file while the
server is stopped. It also contains your saved settings and secrets.
