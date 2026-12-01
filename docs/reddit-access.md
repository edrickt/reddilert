# Reddit access

Choose how Reddilert fetches posts from Reddit, and configure OAuth for
reliable alerts.

The matching environment variables are listed in
[Configuration](configuration.md).

## Source options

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

## OAuth

**For reliable, fast alerts, configure OAuth.** Create a `script` app at
<https://www.reddit.com/prefs/apps>, then open **Settings → Reddit**, set Source
to **Reddit OAuth**, enter the client ID and secret, and save.

Reddit's current policy asks developers to register for Data API access (see
[Accessing Reddit Data](https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data)).
Approval is not instant and may be refused. If that is not available to you,
leave **Auto** or **Arctic Shift** selected: Arctic Shift is a third-party
community archive with no uptime guarantees and ingestion delay, but no signup.
Settings override the equivalent `.env` values.

## Offline fixtures

Use the **Offline fixture** source for a local demo. It expects
`fixtures/reddit/<subreddit>.json` in Reddit listing format; the included
[`programming.json`](../fixtures/reddit/programming.json) shows the shape.

[Back to README](../README.md)
