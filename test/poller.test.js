import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createPoller } from '../src/poller.js';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };
const START_MS = 1_700_000_000_000;
const START_SECONDS = START_MS / 1000;

function makeHarness(t, configOverrides = {}) {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'fixture',
    MAX_EMAILS_PER_TICK: '5',
    ...configOverrides,
  });
  const db = openDb(':memory:');
  t.after(() => db.close());

  const state = { posts: [], failSends: false, sent: [] };
  const mailer = {
    driver: 'fake',
    async sendAlert(message) {
      if (state.failSends) throw new Error('SMTP is down');
      state.sent.push(message);
    },
    async sendTest() {},
  };
  let nowMs = START_MS;
  const poller = createPoller({
    db,
    config,
    fetchPosts: async () => state.posts,
    mailer,
    now: () => nowMs,
    log: silentLog,
  });
  const subscription = db.createSubscription({
    subreddit: 'programming',
    keywords: ['rust', 'self-hosted'],
    matchMode: 'any',
    email: 'me@example.com',
    createdAt: START_SECONDS,
  });

  return {
    config,
    db,
    poller,
    state,
    subscription,
    advance(seconds) {
      nowMs += seconds * 1000;
    },
  };
}

function post(id, { title = '', selftext = '', createdUtc = START_SECONDS + 60 } = {}) {
  return {
    id,
    title,
    selftext,
    author: 'author',
    permalink: `/r/programming/comments/${id}/`,
    createdUtc,
    subreddit: 'programming',
  };
}

test('emails only eligible new matches and never emails the same post twice', async (t) => {
  const harness = makeHarness(t);
  harness.state.posts = [
    post('old', { title: 'Old Rust post', createdUtc: START_SECONDS - 3600 }),
    post('a', { title: 'A new RUST CLI', createdUtc: START_SECONDS + 10 }),
    post('b', { title: 'Unrelated post', createdUtc: START_SECONDS + 20 }),
    post('c', { selftext: 'A self-hosted setup', createdUtc: START_SECONDS + 30 }),
  ];
  harness.advance(60);

  const result = await harness.poller.checkSubscription(harness.subscription.id);
  assert.equal(result.error, null);
  assert.equal(result.matches, 2);
  assert.equal(result.emailsSent, 2);
  assert.deepEqual(
    harness.state.sent.map((message) => message.post.id).sort(),
    ['a', 'c'],
  );
  assert.equal(harness.db.listMatches(harness.subscription.id).length, 2);

  harness.advance(60);
  const repeat = await harness.poller.checkSubscription(harness.subscription.id);
  assert.equal(repeat.emailsSent, 0);
  assert.equal(harness.state.sent.length, 2);
});

test('a failed email is recorded and not retried', async (t) => {
  const harness = makeHarness(t);
  harness.state.failSends = true;
  harness.state.posts = [post('a', { title: 'Rust thing', createdUtc: START_SECONDS + 10 })];
  harness.advance(60);

  const result = await harness.poller.checkSubscription(harness.subscription.id);
  assert.equal(result.matches, 1);
  assert.equal(result.emailsSent, 0);
  assert.equal(result.emailFailures, 1);

  const [match] = harness.db.listMatches(harness.subscription.id);
  assert.equal(match.alerted, false);
  assert.match(match.alertError, /SMTP is down/);

  harness.state.failSends = false;
  harness.advance(60);
  const repeat = await harness.poller.checkSubscription(harness.subscription.id);
  assert.equal(repeat.emailsSent, 0);
  assert.equal(harness.state.sent.length, 0);
});

test('the per-poll email cap leaves later posts for the next poll', async (t) => {
  const harness = makeHarness(t, { MAX_EMAILS_PER_TICK: '1' });
  harness.state.posts = [
    post('a', { title: 'Rust one', createdUtc: START_SECONDS + 10 }),
    post('b', { title: 'Rust two', createdUtc: START_SECONDS + 20 }),
  ];
  harness.advance(60);

  const first = await harness.poller.checkSubscription(harness.subscription.id);
  assert.equal(first.emailsSent, 1);
  assert.equal(harness.db.listMatches(harness.subscription.id).length, 1);

  harness.advance(60);
  const second = await harness.poller.checkSubscription(harness.subscription.id);
  assert.equal(second.emailsSent, 1);
  assert.equal(harness.db.listMatches(harness.subscription.id).length, 2);
  assert.equal(harness.state.sent.length, 2);
});

test('fetch failures are recorded on the subscription', async (t) => {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'fixture',
  });
  const db = openDb(':memory:');
  t.after(() => db.close());
  const poller = createPoller({
    db,
    config,
    fetchPosts: async () => {
      throw new Error('Reddit refused the request');
    },
    mailer: { driver: 'fake', async sendAlert() {}, async sendTest() {} },
    now: () => START_MS,
    log: silentLog,
  });
  const subscription = db.createSubscription({
    subreddit: 'programming',
    keywords: ['rust'],
    matchMode: 'any',
    email: 'me@example.com',
    createdAt: START_SECONDS,
  });

  const result = await poller.checkSubscription(subscription.id);
  assert.match(result.error, /Reddit refused/);
  const stored = db.getSubscription(subscription.id);
  assert.match(stored.lastError, /Reddit refused/);
  assert.equal(stored.lastCheckedAt, START_SECONDS);
});
