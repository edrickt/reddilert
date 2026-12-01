# API

Use Reddilert's JSON API to manage alerts, inspect matches, and read or update
settings.

The browser UI uses the same JSON API. It is available at `/api`; `GET
/healthz` requires no credentials. Without an app password or API token it is
loopback-only, like the rest of the app.

## Authentication

If an app password is set in **Settings → Access**, add `-u any:your-password`
or use the browser's login prompt. If an API token is set, send
`Authorization: Bearer <token>`. See [Security](security.md) for network
exposure rules.

## Alerts and status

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

## Settings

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
[`public/app.js`](../public/app.js)), not that view. The numeric fields are
required; blank secret fields keep their saved values, and `clearSmtpPass`,
`clearRedditClientSecret`, `clearAppPassword`, and `clearApiToken` remove them.

[Back to README](../README.md)
