import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createPoller } from '../src/poller.js';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };
const START_MS = 1_700_000_000_000;
const START_SECONDS = START_MS / 1000;
const DAY_SECONDS = 24 * 60 * 60;

function makeHarness(t, configOverrides = {}, options = {}) {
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
    fetchPosts: options.fetchPosts ?? (async () => state.posts),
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

test('tick stops before a subscription whose poll would exceed the email budget', async (t) => {
  const harness = makeHarness(t, { MAX_EMAILS_PER_TICK: '1' });
  const second = harness.db.createSubscription({
    subreddit: 'programming',
    keywords: ['golang'],
    matchMode: 'any',
    email: 'second@example.com',
    createdAt: START_SECONDS,
  });
  harness.state.posts = [
    post('first-post', { title: 'A Rust release', createdUtc: START_SECONDS + 10 }),
    post('second-post', { title: 'A Golang release', createdUtc: START_SECONDS + 20 }),
  ];
  harness.advance(60);

  const first = await harness.poller.tick();
  assert.equal(first.checked, 1);
  assert.equal(first.emailsSent, 1);
  assert.equal(harness.db.getSubscription(second.id).lastCheckedAt, null);

  const secondTick = await harness.poller.tick();
  assert.equal(secondTick.checked, 1);
  assert.equal(secondTick.emailsSent, 1);
  assert.deepEqual(
    harness.state.sent.map((message) => message.post.id).sort(),
    ['first-post', 'second-post'],
  );
});

test('pruning keeps seen posts inside the eligible maximum gap', async (t) => {
  const harness = makeHarness(t, { POLL_MAX_GAP_SECONDS: String(40 * DAY_SECONDS) });
  const subscription = harness.db.createSubscription({
    subreddit: 'programming',
    keywords: ['rust'],
    matchMode: 'any',
    email: 'gap@example.com',
    createdAt: START_SECONDS - 60 * DAY_SECONDS,
  });
  harness.state.posts = [
    post('in-gap', {
      title: 'Rust from inside the gap',
      createdUtc: START_SECONDS - 35 * DAY_SECONDS,
    }),
  ];

  const first = await harness.poller.checkSubscription(subscription.id);
  assert.equal(first.emailsSent, 1);

  harness.advance(60);
  const second = await harness.poller.checkSubscription(subscription.id);
  assert.equal(second.emailsSent, 0);
  assert.equal(harness.state.sent.length, 1);
});

test('manual checks and ticks never poll the same subscription concurrently', async (t) => {
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  const fetched = [post('parallel', { title: 'Rust in parallel', createdUtc: START_SECONDS + 10 })];
  const harness = makeHarness(t, {}, {
    fetchPosts: async () => {
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return fetched;
      } finally {
        active -= 1;
      }
    },
  });

  const [manual, ticked] = await Promise.all([
    harness.poller.checkSubscription(harness.subscription.id),
    harness.poller.tick(),
  ]);

  assert.equal(calls, 2);
  assert.equal(maxActive, 1);
  assert.equal(manual.emailsSent, 1);
  assert.equal(ticked.checked, 1);
  assert.equal(ticked.emailsSent, 0);
  assert.equal(harness.state.sent.length, 1);
});

test('a failed fetch is retried by the next subscription in the same tick', async (t) => {
  let calls = 0;
  const harness = makeHarness(t, {}, {
    fetchPosts: async () => {
      calls += 1;
      if (calls === 1) throw new Error('Reddit refused the request');
      return [post('retried', { title: 'Rust retried', createdUtc: START_SECONDS + 10 })];
    },
  });
  const second = harness.db.createSubscription({
    subreddit: 'programming',
    keywords: ['rust'],
    matchMode: 'any',
    email: 'second@example.com',
    createdAt: START_SECONDS,
  });
  harness.advance(60);

  const ticked = await harness.poller.tick();
  assert.equal(calls, 2);
  assert.equal(ticked.checked, 2);
  assert.match(ticked.results[0].error, /Reddit refused/);
  assert.equal(ticked.results[0].emailsSent, 0);
  assert.equal(ticked.results[1].error, null);
  assert.equal(ticked.results[1].emailsSent, 1);
  assert.equal(harness.state.sent.length, 1);
  assert.match(
    harness.db.getSubscription(harness.subscription.id).lastError,
    /Reddit refused/,
  );
  assert.equal(harness.db.getSubscription(second.id).lastError, null);
});

test('a max gap shorter than the check interval does not starve alerts', async (t) => {
  const harness = makeHarness(t, {
    SUBSCRIPTION_INTERVAL_SECONDS: '3600',
    POLL_MAX_GAP_SECONDS: '60',
  });

  // The alert predates the post, so only the max gap could exclude it.
  const subscription = harness.db.createSubscription({
    subreddit: 'programming',
    keywords: ['rust'],
    matchMode: 'any',
    email: 'me@example.com',
    createdAt: START_SECONDS - DAY_SECONDS,
  });

  harness.state.posts = [
    {
      id: 'between-checks',
      title: 'rust in the wild',
      selftext: '',
      author: 'someone',
      permalink: '/r/programming/comments/between-checks/',
      createdUtc: START_SECONDS - 600,
      subreddit: 'programming',
    },
  ];

  const result = await harness.poller.checkSubscription(subscription.id);
  assert.equal(result.matches, 1);
  assert.equal(harness.state.sent.length, 1);
});

test('retention window follows the live max gap setting', async (t) => {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'fixture',
    POLL_MAX_GAP_SECONDS: String(40 * DAY_SECONDS),
  });
  const db = openDb(':memory:');
  t.after(() => db.close());

  const pruned = [];
  const wrapped = {
    ...db,
    pruneSeen(beforeSeconds) {
      pruned.push(beforeSeconds);
      return db.pruneSeen(beforeSeconds);
    },
  };
  const poller = createPoller({
    db: wrapped,
    config,
    fetchPosts: async () => [],
    mailer: { async sendAlert() {} },
    now: () => START_MS,
    log: silentLog,
  });

  await poller.tick();
  assert.equal(pruned.at(-1), START_SECONDS - 40 * DAY_SECONDS);

  // settings.update() mutates the config object in place; the retention window
  // it implies must follow without a restart.
  config.poll.maxGapSeconds = 100 * DAY_SECONDS;
  await poller.tick();
  assert.equal(pruned.at(-1), START_SECONDS - 100 * DAY_SECONDS);
});

test('posts already outside the retention window are never recorded', async (t) => {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'fixture',
  });
  const db = openDb(':memory:');
  t.after(() => db.close());

  let inserts = 0;
  const wrapped = {
    ...db,
    insertSeen(row) {
      inserts += 1;
      return db.insertSeen(row);
    },
  };
  const ancient = {
    id: 'ancient',
    title: 'old news',
    selftext: '',
    author: 'someone',
    permalink: '/r/programming/comments/ancient/',
    createdUtc: START_SECONDS - 40 * DAY_SECONDS,
    subreddit: 'programming',
  };
  const recent = {
    ...ancient,
    id: 'recent',
    createdUtc: START_SECONDS - 3600,
  };
  const poller = createPoller({
    db: wrapped,
    config,
    fetchPosts: async () => [recent, ancient],
    mailer: { async sendAlert() {} },
    now: () => START_MS,
    log: silentLog,
  });
  db.createSubscription({
    subreddit: 'programming',
    keywords: ['rust'],
    matchMode: 'any',
    email: 'me@example.com',
    createdAt: START_SECONDS,
  });

  await poller.tick();
  assert.equal(inserts, 1, 'only the post inside the retention window is stored');

  await poller.tick();
  assert.equal(inserts, 1, 'the ancient post is not re-inserted and pruned every tick');
});
