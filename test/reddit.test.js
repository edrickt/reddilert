import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { createRedditFetcher } from '../src/reddit.js';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

function fetcherFor(env, options) {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'auto',
    ...env,
  });
  return createRedditFetcher(config, silentLog, options);
}

function stubFetch(t, handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => {
    globalThis.fetch = original;
  });
}

test('auto uses Arctic Shift without OAuth credentials', () => {
  const fetcher = fetcherFor({});
  assert.equal(fetcher.source, 'arctic');
  assert.equal(fetcher.minIntervalMs, 5000);
});

test('auto switches to OAuth when both credentials are present', () => {
  const fetcher = fetcherFor({
    REDDIT_CLIENT_ID: 'id',
    REDDIT_CLIENT_SECRET: 'secret',
  });
  assert.equal(fetcher.source, 'oauth');
  assert.equal(fetcher.minIntervalMs, 1000);
});

test('explicit sources win and fixture needs no network', () => {
  assert.equal(fetcherFor({ REDDIT_SOURCE: 'fixture' }).source, 'fixture');
  assert.equal(fetcherFor({ REDDIT_SOURCE: 'public' }).source, 'public');
  assert.equal(fetcherFor({ REDDIT_SOURCE: 'arctic' }).source, 'arctic');
});

test('invalid source configuration is rejected', () => {
  assert.throws(
    () =>
      loadConfig({
        DATABASE_PATH: ':memory:',
        EMAIL_DRIVER: 'console',
        REDDIT_SOURCE: 'scraper',
      }),
    /REDDIT_SOURCE must be/,
  );
});

test('arctic drops removed/deleted sentinels but keeps link posts', async (t) => {
  const payload = {
    data: [
      { id: 'keep', title: 'Still here', selftext: '', created_utc: 300 },
      { id: 'removed', title: 'Body removed', selftext: '[removed]', created_utc: 200 },
      { id: 'deleted', title: '[deleted]', selftext: 'Title deleted', created_utc: 100 },
    ],
  };
  stubFetch(t, async () => new Response(JSON.stringify(payload), { status: 200 }));

  const fetcher = fetcherFor({ REDDIT_SOURCE: 'arctic', REDDIT_MIN_INTERVAL_MS: '0' });
  const posts = await fetcher.fetchNewPosts('testsub');

  assert.deepEqual(
    posts.map((post) => post.id),
    ['keep'],
  );
  assert.equal(posts[0].selftext, '');
});

test('429 retry-after seconds blocks the next request without fetching', async (t) => {
  let calls = 0;
  stubFetch(t, async () => {
    calls += 1;
    return new Response('slow down', { status: 429, headers: { 'Retry-After': '2' } });
  });

  const fetcher = fetcherFor({ REDDIT_SOURCE: 'arctic', REDDIT_MIN_INTERVAL_MS: '0' });
  await assert.rejects(fetcher.fetchNewPosts('testsub'), (error) => {
    assert.equal(error.name, 'RedditError');
    assert.equal(error.status, 429);
    assert.equal(error.retryAfter, 2);
    return true;
  });
  await assert.rejects(fetcher.fetchNewPosts('testsub'), (error) => {
    assert.equal(error.name, 'RedditError');
    assert.equal(error.status, 429);
    return true;
  });
  assert.equal(calls, 1);
});

test('429 retry-after HTTP-date yields a retry delay of at least one second', async (t) => {
  const retryAt = new Date(Date.now() + 2000).toUTCString();
  stubFetch(
    t,
    async () => new Response('slow down', { status: 429, headers: { 'Retry-After': retryAt } }),
  );

  const fetcher = fetcherFor({ REDDIT_SOURCE: 'arctic', REDDIT_MIN_INTERVAL_MS: '0' });
  await assert.rejects(fetcher.fetchNewPosts('testsub'), (error) => {
    assert.equal(error.name, 'RedditError');
    assert.equal(error.status, 429);
    assert.ok(error.retryAfter >= 1, `expected retryAfter >= 1, got ${error.retryAfter}`);
    return true;
  });
});

test('empty x-ratelimit remaining blocks until the reset window passes', async (t) => {
  let calls = 0;
  let currentNow = 1_000_000;
  stubFetch(t, async () => {
    calls += 1;
    return new Response(JSON.stringify({ data: [{ id: 'one', title: 'One', created_utc: 1 }] }), {
      status: 200,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '3' },
    });
  });

  const fetcher = fetcherFor(
    { REDDIT_SOURCE: 'arctic', REDDIT_MIN_INTERVAL_MS: '0' },
    { now: () => currentNow },
  );
  assert.equal((await fetcher.fetchNewPosts('testsub')).length, 1);
  await assert.rejects(fetcher.fetchNewPosts('testsub'), (error) => {
    assert.equal(error.name, 'RedditError');
    assert.equal(error.status, 429);
    assert.equal(error.retryAfter, 3);
    return true;
  });
  assert.equal(calls, 1);

  currentNow += 3001;
  assert.equal((await fetcher.fetchNewPosts('testsub')).length, 1);
  assert.equal(calls, 2);
});

test('unreadable response bodies are wrapped in RedditError', async (t) => {
  stubFetch(t, async () => {
    const response = new Response('{"data":[]}', { status: 200 });
    Object.defineProperty(response, 'text', {
      value: async () => {
        throw new Error('stream failed');
      },
    });
    return response;
  });

  const fetcher = fetcherFor({ REDDIT_SOURCE: 'arctic', REDDIT_MIN_INTERVAL_MS: '0' });
  await assert.rejects(fetcher.fetchNewPosts('testsub'), (error) => {
    assert.equal(error.name, 'RedditError');
    assert.match(error.message, /could not be read: stream failed/);
    return true;
  });
});

test('fixture replay shifts dated posts to the injected fetch time', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'reddilert-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const newest = Math.floor(Date.UTC(2025, 10, 29, 12, 0, 0) / 1000);
  const older = newest - 3600;
  await writeFile(
    path.join(dir, 'programming.json'),
    JSON.stringify([
      { id: 'newer', title: 'Newer', selftext: '', created_utc: newest },
      { id: 'older', title: 'Older', selftext: '', created_utc: older },
      { id: 'undated', title: 'Undated', selftext: '', created_utc: 0 },
    ]),
  );

  const fetcher = fetcherFor(
    {
      REDDIT_SOURCE: 'fixture',
      REDDIT_MIN_INTERVAL_MS: '0',
      FIXTURE_DIR: dir,
    },
    { now: () => 1_800_000_000_000 },
  );
  const posts = await fetcher.fetchNewPosts('programming');

  assert.deepEqual(
    posts.map((post) => post.id),
    ['newer', 'older', 'undated'],
  );
  assert.equal(posts[0].createdUtc, 1_800_000_000);
  assert.equal(posts[1].createdUtc, 1_800_000_000 - 3600);
  assert.equal(posts[2].createdUtc, 0);
});

test('oauth token refresh follows the injected clock', async (t) => {
  let clock = 1_800_000_000_000;
  const fetcher = fetcherFor(
    {
      REDDIT_SOURCE: 'oauth',
      REDDIT_CLIENT_ID: 'id',
      REDDIT_CLIENT_SECRET: 'secret',
      REDDIT_MIN_INTERVAL_MS: '0',
    },
    { now: () => clock },
  );

  let tokenRequests = 0;
  stubFetch(t, async (url) => {
    if (String(url).includes('/api/v1/access_token')) {
      tokenRequests += 1;
      return new Response(
        JSON.stringify({ access_token: `token-${tokenRequests}`, expires_in: 3600 }),
        { status: 200 },
      );
    }
    return new Response('{"data":{"children":[]}}', { status: 200 });
  });

  await fetcher.fetchNewPosts('programming');
  assert.equal(tokenRequests, 1);

  // The token expires after an hour; a second fetch on the same injected clock
  // must request a new one rather than trusting the cached value.
  clock += 2 * 60 * 60 * 1000;
  await fetcher.fetchNewPosts('programming');
  assert.equal(tokenRequests, 2);
});
