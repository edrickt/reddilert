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
commands after extraction are the same. Platform-specific steps are in
[Installation](docs/installation.md).

The server prints a **Local** and a **LAN** URL. Open the Local URL on this
machine. The LAN URL is refused in a browser until an app password is set, so
finish [first-run setup](#first-run-setup) before opening it from your phone. It
binds to `0.0.0.0:3000` by default.

`npm start` runs in the foreground. To keep Reddilert running after you close
the terminal, install the background app with `npm run background:install`; see
[Run in the background](docs/installation.md#run-in-the-background).

`.env` is optional. The Settings tab is the normal configuration path and takes
precedence. See [Configuration](docs/configuration.md) for the file-based
fallback and all environment variables.

## First-run setup

Open `http://localhost:3000` on the host.

1. **Settings → Server:** set **Base URL** to `http://<LAN-IP>:3000` so links in
   email work from your phone. Save. Host and port changes need a restart.
2. **Settings → Email:** choose SMTP and configure your provider; see
   [Email setup](docs/email-setup.md) for provider steps. Save, then use
   **Test recipient → Send test**. Console mode prints alerts to the terminal.
3. **Settings → Access:** set an app password before exposing the app on the
   LAN; see [Security](docs/security.md). Reload and sign in after changing it.
   Browser access from non-loopback clients is refused until this is set; then
   open `http://<LAN-IP>:3000` from another device.
4. Add your first alert from the Alerts tab.

## Documentation

| Doc | What it covers |
| --- | --- |
| [Installation](docs/installation.md) | Platform setup, background service, and updates |
| [Configuration](docs/configuration.md) | Settings, environment variables, and polling |
| [Email setup](docs/email-setup.md) | SMTP provider guides and caveats |
| [Reddit access](docs/reddit-access.md) | Data sources and OAuth setup |
| [API](docs/api.md) | JSON endpoints and curl examples |
| [Security](docs/security.md) | LAN exposure and stored secrets |
| [Troubleshooting](docs/troubleshooting.md) | Fixes for common runtime problems |
| [Development](docs/development.md) | Project layout and test coverage |

## Development

```sh
npm test          # node:test, no network access
npm run dev       # restart on source changes
```

See [Development](docs/development.md) for the project layout and what the tests
cover.

## Security

Reddilert is designed for a trusted home LAN and has no HTTPS. Without an app
password and API token, only loopback clients are accepted; set an app password
in **Settings → Access** before opening the UI from another device. Never
port-forward it to the internet; see [Security](docs/security.md) for LAN
guidance, reverse proxies, and how secrets are stored.
