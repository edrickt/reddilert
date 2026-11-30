import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { createRedditFetcher } from '../src/reddit.js';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

function fetcherFor(env) {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'auto',
    ...env,
  });
  return createRedditFetcher(config, silentLog);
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
