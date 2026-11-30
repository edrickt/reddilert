import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

async function startApp(t, envOverrides = {}, appOptions = {}) {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'fixture',
    ...envOverrides,
  });
  const db = openDb(':memory:');
  const mailer = {
    driver: 'console',
    tests: [],
    async sendTest(message) {
      this.tests.push(message);
    },
    async sendAlert() {},
  };
  const checks = [];
  const poller = {
    async checkSubscription(id) {
      checks.push(id);
      return {
        subscriptionId: id,
        subreddit: 'programming',
        fetched: 4,
        matches: 1,
        emailsSent: 1,
        emailFailures: 0,
        error: null,
      };
    },
  };
  const settingsService = appOptions.settingsService ?? {
    get: () => ({ email: { smtpPassSet: false }, access: { appPasswordSet: false } }),
    update: () => ({ settings: {}, warnings: [], changed: {}, restartRequired: false }),
  };
  const app = createApp({
    config,
    db,
    poller,
    mailer,
    settingsService,
    logger: silentLog,
    redditSource: 'fixture',
  });

  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = app.server.address();
  t.after(async () => {
    await app.close();
    db.close();
  });

  return { baseUrl: `http://127.0.0.1:${port}`, app, db, mailer, checks, settingsService };
}

async function request(baseUrl, path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  return { status: response.status, headers: response.headers, body: payload };
}

test('subscription CRUD, checks, test email, and matches', async (t) => {
  const { baseUrl, mailer, checks } = await startApp(t);

  const invalid = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: '../etc/passwd',
      keywords: 'rust',
      email: 'me@example.com',
      matchMode: 'any',
    },
  });
  assert.equal(invalid.status, 400);

  const invalidKeywords = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: 'programming',
      keywords: ' , ',
      email: 'me@example.com',
      matchMode: 'any',
    },
  });
  assert.equal(invalidKeywords.status, 400);
  assert.match(invalidKeywords.body.error, /at least one keyword/);

  const created = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: 'r/programming',
      keywords: 'rust, self-hosted',
      email: 'me@example.com',
      matchMode: 'any',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.subscription.subreddit, 'programming');
  assert.deepEqual(created.body.subscription.keywords, ['rust', 'self-hosted']);
  const id = created.body.subscription.id;

  const state = await request(baseUrl, '/api/state');
  assert.equal(state.status, 200);
  assert.equal(state.body.subscriptions.length, 1);
  assert.equal(state.body.runtime.redditSource, 'fixture');
  assert.equal(state.body.runtime.emailDriver, 'console');

  const paused = await request(baseUrl, `/api/subscriptions/${id}`, {
    method: 'PATCH',
    body: { active: false },
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.subscription.active, false);

  const checkWhilePaused = await request(baseUrl, `/api/subscriptions/${id}/check`, {
    method: 'POST',
  });
  assert.equal(checkWhilePaused.status, 409);

  const testEmail = await request(baseUrl, `/api/subscriptions/${id}/test-email`, {
    method: 'POST',
  });
  assert.equal(testEmail.status, 200);
  assert.equal(mailer.tests.length, 1);
  assert.equal(mailer.tests[0].to, 'me@example.com');

  const matches = await request(baseUrl, `/api/subscriptions/${id}/matches`);
  assert.equal(matches.status, 200);
  assert.deepEqual(matches.body.matches, []);

  const resumed = await request(baseUrl, `/api/subscriptions/${id}`, {
    method: 'PATCH',
    body: { active: true },
  });
  assert.equal(resumed.status, 200);

  const check = await request(baseUrl, `/api/subscriptions/${id}/check`, { method: 'POST' });
  assert.equal(check.status, 200);
  assert.equal(check.body.result.emailsSent, 1);
  assert.deepEqual(checks, [id]);

  const deleted = await request(baseUrl, `/api/subscriptions/${id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 204);

  const emptyState = await request(baseUrl, '/api/state');
  assert.equal(emptyState.body.subscriptions.length, 0);

  const missing = await request(baseUrl, `/api/subscriptions/${id}`, {
    method: 'PATCH',
    body: { active: true },
  });
  assert.equal(missing.status, 404);
});

test('optional password and API token protect the app', async (t) => {
  const { baseUrl } = await startApp(t, {
    APP_PASSWORD: 'hunter2',
    API_TOKEN: 'api-secret',
  });

  const anonymous = await request(baseUrl, '/api/state');
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get('www-authenticate'), /Basic/);

  const wrong = await request(baseUrl, '/api/state', {
    headers: { Authorization: `Basic ${Buffer.from('admin:wrong').toString('base64')}` },
  });
  assert.equal(wrong.status, 401);

  const basic = await request(baseUrl, '/api/state', {
    headers: { Authorization: `Basic ${Buffer.from('admin:hunter2').toString('base64')}` },
  });
  assert.equal(basic.status, 200);

  const bearer = await request(baseUrl, '/api/state', {
    headers: { Authorization: 'Bearer api-secret' },
  });
  assert.equal(bearer.status, 200);

  const health = await request(baseUrl, '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
});

test('serves the UI shell with security headers', async (t) => {
  const { baseUrl } = await startApp(t);
  const response = await fetch(`${baseUrl}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(response.headers.get('content-security-policy'), /default-src 'self'/);
  assert.match(await response.text(), /Reddilert/);
});

test('settings API reads masked config, saves updates, and sends test email', async (t) => {
  const updates = [];
  const settingsService = {
    get: () => ({
      server: { host: '0.0.0.0', port: 3000, restartRequired: false },
      email: { driver: 'smtp', smtpPassSet: true },
      access: { appPasswordSet: true },
    }),
    update(body) {
      updates.push(body);
      return {
        settings: {
          server: { host: body.host, port: body.port, restartRequired: false },
          email: { driver: 'smtp', smtpPassSet: true },
          access: { appPasswordSet: true },
        },
        warnings: [],
        changed: { email: true, appPassword: false, apiToken: false },
        restartRequired: false,
      };
    },
  };
  const { baseUrl, mailer } = await startApp(t, {}, { settingsService });

  const current = await request(baseUrl, '/api/settings');
  assert.equal(current.status, 200);
  assert.equal(current.body.settings.email.smtpPassSet, true);
  assert.equal(current.body.settings.access.appPasswordSet, true);

  const saved = await request(baseUrl, '/api/settings', {
    method: 'PUT',
    body: { host: '127.0.0.1', port: 3000, emailDriver: 'smtp' },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.server.host, '127.0.0.1');
  assert.equal(updates.length, 1);

  const sent = await request(baseUrl, '/api/settings/test-email', {
    method: 'POST',
    body: { to: 'settings@example.com' },
  });
  assert.equal(sent.status, 200);
  assert.equal(mailer.tests.length, 1);
  assert.equal(mailer.tests[0].to, 'settings@example.com');
  assert.equal(mailer.tests[0].subscription, undefined);

  const invalid = await request(baseUrl, '/api/settings/test-email', {
    method: 'POST',
    body: { to: 'not-an-email' },
  });
  assert.equal(invalid.status, 400);
});
