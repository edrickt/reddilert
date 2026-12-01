# Configuration

Reddilert is configured from the Settings tab, with optional environment
variables as a file-based fallback for startup settings.

## Settings tab

Use the **Settings** tab for normal configuration. Settings are stored in the
SQLite database, apply immediately to email, Reddit, polling, the base URL, and
access control, and take precedence over `.env`.

Host and port changes are stored immediately but take effect after restarting
the app. The database path remains a startup setting because it is needed before
the database can be opened.

## `.env` fallback

`.env` is optional. The Settings tab is the normal configuration path and takes
precedence; the file supplies starting values, the database path, and the log
level. See [`.env.example`](../.env.example) for a fully commented copy. If you
never create a `.env`, the built-in defaults apply and everything else can be
configured in the UI.

To use a file-based fallback:

- Windows PowerShell: `Copy-Item .env.example .env`
- macOS/Linux: `cp .env.example .env`

`.env` can contain SMTP, OAuth, and app-password secrets. Secret storage and
file permissions are covered in [Security](security.md).

## Environment variables

The table below lists the environment fallback for each setting. Fields marked
with an asterisk are also editable in Settings.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` * | `3000` | HTTP port |
| `HOST` * | `0.0.0.0` | Bind address; `127.0.0.1` for local-only |
| `BASE_URL` * | `http://localhost:3000` | Public URL used in emails |
| `DATABASE_PATH` | `./data/reddilert.db` | SQLite file |
| `APP_PASSWORD` * | empty | Login password for the browser and HTTP Basic for scripts; empty leaves access loopback-only |
| `API_TOKEN` * | empty | Bearer token for scripted API calls |
| `REDDIT_SOURCE` * | `auto` | `auto`, `oauth`, `arctic`, `public`, `fixture` |
| `REDDIT_CLIENT_ID` / `_SECRET` * | empty | OAuth credentials |
| `REDDIT_USER_AGENT` * | Reddilert UA | Identify your requests |
| `FIXTURE_DIR` * | `./fixtures/reddit` | Replay JSON directory for `REDDIT_SOURCE=fixture` |
| `REDDIT_MIN_INTERVAL_MS` * | 5000 Arctic / 6000 public / 1000 OAuth | Request spacing |
| `POLL_TICK_SECONDS` * | `15` | Worker wake-up interval |
| `SUBSCRIPTION_INTERVAL_SECONDS` * | `60` | Minimum time between checks per alert |
| `POLL_MAX_GAP_SECONDS` * | `21600` | Outage/backlog guard; must be at least `SUBSCRIPTION_INTERVAL_SECONDS` |
| `MAX_EMAILS_PER_TICK` * | `25` | Email attempt cap |
| `EMAIL_DRIVER` * | `console` | `console` or `smtp` |
| `EMAIL_FROM` * | `Reddilert <alerts@example.com>` | From address; must be allowed by provider |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` * | empty / `587` / `false` | SMTP connection; `SMTP_SECURE=true` for 465 |
| `SMTP_USER` / `SMTP_PASS` * | empty | SMTP login |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error` |

## Limits

At most 50 alerts, 20 keywords per alert, 64 characters per keyword.

## How polling behaves

- Every `POLL_TICK_SECONDS` (15s) the worker looks for alerts due for a check.
- Each alert is checked at most every `SUBSCRIPTION_INTERVAL_SECONDS` (60s).
- It reads the newest posts (up to 100) and records them locally.
- Only posts created after the alert was created are eligible to email. The
  first check therefore establishes a baseline instead of sending a backlog.
- If the worker was down longer than `POLL_MAX_GAP_SECONDS` (6 hours), older
  posts are skipped instead of flooding your inbox. Keep this value at least as
  large as `SUBSCRIPTION_INTERVAL_SECONDS`: a shorter gap would skip every post
  created between two checks, so alerts stop arriving. The Settings tab rejects
  that combination; when it is set through `.env`, the eligibility window is
  widened to twice the check interval so alerts never starve.
- Each post is emailed at most once per alert. Failed sends are recorded and
  shown in the UI, but not retried automatically (to avoid duplicates).
- `MAX_EMAILS_PER_TICK` caps email attempts per poll cycle (25 by default).
- Match history is pruned after 30 days.

## Related

- [Email setup](email-setup.md)
- [Reddit access](reddit-access.md)
- [Installation](installation.md)
- [Security](security.md)

[Back to README](../README.md)
