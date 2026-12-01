# Development

Work on Reddilert's server, browser UI, and tests.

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
| `docs/` | Documentation guides and README demo GIF |
| `test/` | Node test runner files; no network needed |
| `fixtures/reddit/` | Offline Reddit listing fixtures |
| `data/` | Generated SQLite database and secrets; ignored by Git |

## Development and tests

```sh
npm test          # node:test, no network access
npm run dev       # restart on source changes
```

The UI has no build step, and the tests use Node's built-in `node:test` runner
without network access.

Tests cover keyword matching, poll eligibility/dedupe/email caps/failure
recording, settings validation and live runtime reloads, API CRUD,
authorization, settings endpoints, and the static UI shell.

See [Configuration](configuration.md) for configuration options.

[Back to README](../README.md)
