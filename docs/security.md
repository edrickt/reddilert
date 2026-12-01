# Security

This page explains Reddilert's network exposure, authentication, and
stored-secret protections. See [Configuration](configuration.md) for settings
and [API](api.md) for endpoints.

## Network exposure

The app is designed for a trusted home LAN. Without an app password and an API
token, only loopback clients are accepted, so unauthenticated access is limited
to this machine.

- There is no HTTPS. Use this on a trusted home LAN only. Do not port-forward it
  to the internet; if you need remote access, put it behind a reverse proxy with
  TLS and authentication (Tailscale/WireGuard is a simpler option).
- State-changing requests are rejected unless the browser's `Origin` matches the
  request's `Host` header or the saved **Base URL**. A reverse proxy that
  rewrites the upstream `Host` header therefore needs **Base URL** set to the
  public address (for example `https://alerts.example.com`), which first-run
  setup already asks for.

## Authentication

- To use the UI from another device on the LAN, set an app password in
  **Settings → Access** first; LAN clients that do not authenticate are refused.
  For scripted API access from another device, set `API_TOKEN`; the browser UI
  still requires the app password. Set the password before binding to
  `0.0.0.0`. The server logs a warning at startup if it listens beyond loopback
  without authentication.
- An API token alone cannot authenticate the browser UI. Set an app password
  alongside it for browser access; the server rejects token-only settings saved
  through the UI.
- The browser signs in on the app's own login screen. A successful sign-in sets
  an `HttpOnly`, `SameSite=Strict` session cookie that lasts twelve hours.
  Sessions are held in memory, so restarting the server signs every device out,
  and changing the app password revokes all sessions immediately. Failed
  sign-ins are throttled to ten per client address per five minutes.
- Scripted clients skip the login screen: HTTP Basic (`-u any:password`) and
  `Authorization: Bearer <token>` are both still accepted, and neither ever
  triggers a browser dialog.
- The app has one shared admin login, not per-user accounts.

## Stored secrets and file permissions

Settings, including SMTP and OAuth secrets, are stored unencrypted in
`data/reddilert.db`. Secrets are never returned by the settings API. Protect the
sensitive files: use `chmod 600 .env` (on Windows it inherits your profile's
ACL), and note that Reddilert creates `data/` with mode `0700` and
`data/reddilert.db` (plus its `-wal` and `-shm` files) with mode `0600`. The
macOS LaunchAgent uses umask `077` and the Linux unit uses `UMask=0077`, so
other files created by the background server are private too.

The settings API masks saved passwords and tokens. Leaving a secret field blank
keeps the existing value; use its remove checkbox to clear it.

[Back to README](../README.md)
