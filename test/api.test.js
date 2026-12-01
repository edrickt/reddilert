import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import test from 'node:test';
import { createApp, isLoopbackAddress } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createSettingsService } from '../src/settings.js';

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
  const settingsService =
    appOptions.settingsService ??
    appOptions.settingsServiceFactory?.({
      config,
      db,
      mailer,
      logger: silentLog,
    }) ?? {
      get: () => ({ email: { smtpPassSet: false }, access: { appPasswordSet: false } }),
      update: () => ({ settings: {}, warnings: [], changed: {}, restartRequired: false }),
    };
  const listenHost = appOptions.listenHost ?? '127.0.0.1';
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
    app.server.listen(0, listenHost, resolve);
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

function rawRequest(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let response = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.end(payload));
    socket.on('data', (chunk) => {
      response += chunk;
    });
    socket.on('close', () => resolve(response));
    socket.on('error', reject);
  });
}

function findNonInternalIPv4() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if ((entry.family === 'IPv4' || entry.family === 4) && !entry.internal) {
        return entry.address;
      }
    }
  }
  return null;
}

function hostRequest(baseUrl, path, host, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${baseUrl}${path}`,
      { method, headers: { ...headers, Host: host } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          let payload = null;
          if (body) {
            try {
              payload = JSON.parse(body);
            } catch {
              payload = body;
            }
          }
          resolve({ status: res.statusCode, headers: res.headers, body: payload });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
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
  // The app shows its own login screen; a Basic challenge would replace it with
  // the browser's native dialog.
  assert.equal(anonymous.headers.get('www-authenticate'), null);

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

  const mutationAuth = `Basic ${Buffer.from('admin:hunter2').toString('base64')}`;
  const created = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: 'programming',
      keywords: 'rust',
      email: 'me@example.com',
      matchMode: 'any',
    },
    headers: { Authorization: mutationAuth },
  });
  assert.equal(created.status, 201);
  const id = created.body.subscription.id;

  const paused = await request(baseUrl, `/api/subscriptions/${id}`, {
    method: 'PATCH',
    body: { active: false },
    headers: { Authorization: mutationAuth },
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.subscription.active, false);

  const unauthorizedPatch = await request(baseUrl, `/api/subscriptions/${id}`, {
    method: 'PATCH',
    body: { active: true },
  });
  assert.equal(unauthorizedPatch.status, 401);

  const unauthorizedDelete = await request(baseUrl, `/api/subscriptions/${id}`, {
    method: 'DELETE',
  });
  assert.equal(unauthorizedDelete.status, 401);

  const deleted = await request(baseUrl, `/api/subscriptions/${id}`, {
    method: 'DELETE',
    headers: { Authorization: 'Bearer api-secret' },
  });
  assert.equal(deleted.status, 204);

  const health = await request(baseUrl, '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  const foreignHost = await hostRequest(baseUrl, '/api/state', 'evil.example', {
    headers: { Authorization: 'Bearer api-secret' },
  });
  assert.equal(foreignHost.status, 200);
});

test('clearing the app password re-enables Host validation without a restart', async (t) => {
  const { baseUrl, settingsService } = await startApp(
    t,
    { APP_PASSWORD: 'hunter2' },
    {
      settingsServiceFactory: ({ config, db, mailer }) =>
        createSettingsService({
          config,
          db,
          mailer,
          fetcher: { replace() {}, source: 'fixture' },
          logger: silentLog,
          bootHost: config.host,
          bootPort: config.port,
        }),
    },
  );

  settingsService.update({
    port: 3000,
    baseUrl: 'http://alert-box.lan:3000',
    smtpPort: 587,
    pollTickSeconds: 15,
    subscriptionIntervalSeconds: 60,
    pollMaxGapSeconds: 21_600,
    maxEmailsPerTick: 25,
    clearAppPassword: true,
    clearApiToken: true,
  });

  // With no credentials the server trusts loopback only, which makes the Host
  // allowlist the sole defence against a rebound hostname pointing at 127.0.0.1.
  const rebound = await hostRequest(baseUrl, '/api/state', 'evil.example');
  assert.equal(rebound.status, 403);
  assert.match(rebound.body.error, /Invalid Host header/);

  // The allowlist must follow the saved Base URL, not the value seen at boot.
  const savedBaseUrl = await hostRequest(baseUrl, '/api/state', 'alert-box.lan:3000');
  assert.equal(savedBaseUrl.status, 200);

  const loopback = await request(baseUrl, '/api/state');
  assert.equal(loopback.status, 200);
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

test('malformed request targets get a 400 without crashing the server', async (t) => {
  const { baseUrl } = await startApp(t);
  const { port } = new URL(baseUrl);

  const raw = await rawRequest(port, 'GET //[ HTTP/1.1\r\nHost: x\r\n\r\n');
  assert.match(raw, /^HTTP\/1\.1 400 /);
  assert.match(raw, /"error":"Bad request\."/);

  const health = await request(baseUrl, '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
});

test('isLoopbackAddress detects IPv4 and IPv6 loopback addresses', () => {
  for (const address of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) {
    assert.equal(isLoopbackAddress(address), true, address);
  }
  for (const address of ['10.0.0.5', '::ffff:10.0.0.5', undefined]) {
    assert.equal(isLoopbackAddress(address), false, String(address));
  }
});

test('rejects cross-site state-changing API requests', async (t) => {
  const { baseUrl, mailer, checks } = await startApp(t);

  const created = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: 'programming',
      keywords: 'rust',
      email: 'me@example.com',
      matchMode: 'any',
    },
  });
  assert.equal(created.status, 201);
  const id = created.body.subscription.id;

  const evilCheck = await request(baseUrl, `/api/subscriptions/${id}/check`, {
    method: 'POST',
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(evilCheck.status, 403);
  assert.deepEqual(checks, []);

  const crossSiteCheck = await request(baseUrl, `/api/subscriptions/${id}/check`, {
    method: 'POST',
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossSiteCheck.status, 403);
  assert.deepEqual(checks, []);

  const sameOriginCheck = await request(baseUrl, `/api/subscriptions/${id}/check`, {
    method: 'POST',
    headers: { Origin: baseUrl },
  });
  assert.equal(sameOriginCheck.status, 200);
  assert.deepEqual(checks, [id]);

  const evilSettings = await request(baseUrl, '/api/settings/test-email', {
    method: 'POST',
    body: { to: 'settings@example.com' },
    headers: { Origin: 'http://evil.example' },
  });
  assert.equal(evilSettings.status, 403);
  assert.equal(mailer.tests.length, 0);
});

test('accepts state-changing requests proxied under the configured Base URL', async (t) => {
  const { baseUrl, checks } = await startApp(t, {
    BASE_URL: 'http://alerts.example.test:3000',
  });

  // A reverse proxy that does not preserve the Host header sends its own
  // upstream host while the browser still reports the public Base URL as Origin.
  const created = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: 'programming',
      keywords: 'rust',
      email: 'me@example.com',
      matchMode: 'any',
    },
    headers: { Origin: 'http://alerts.example.test:3000' },
  });
  assert.equal(created.status, 201);

  const id = created.body.subscription.id;
  const check = await request(baseUrl, `/api/subscriptions/${id}/check`, {
    method: 'POST',
    headers: { Origin: 'http://alerts.example.test:3000' },
  });
  assert.equal(check.status, 200);
  assert.deepEqual(checks, [id]);
});

test('throttles test email sends per app', async (t) => {
  const { baseUrl, mailer } = await startApp(t);

  const created = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: 'programming',
      keywords: 'rust',
      email: 'me@example.com',
      matchMode: 'any',
    },
  });
  assert.equal(created.status, 201);
  const id = created.body.subscription.id;

  const missing = await request(baseUrl, '/api/subscriptions/99999/test-email', {
    method: 'POST',
  });
  assert.equal(missing.status, 404);
  assert.equal(mailer.tests.length, 0);

  const invalid = await request(baseUrl, '/api/settings/test-email', {
    method: 'POST',
    body: { to: 'not-an-email' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(mailer.tests.length, 0);

  const first = await request(baseUrl, '/api/settings/test-email', {
    method: 'POST',
    body: { to: 'first@example.com' },
  });
  assert.equal(first.status, 200);
  assert.equal(mailer.tests.length, 1);
  assert.equal(mailer.tests[0].to, 'first@example.com');

  const second = await request(baseUrl, '/api/settings/test-email', {
    method: 'POST',
    body: { to: 'second@example.com' },
  });
  assert.equal(second.status, 429);
  assert.equal(typeof second.body.error, 'string');
  assert.equal(mailer.tests.length, 1);

  const subscriptionSend = await request(baseUrl, `/api/subscriptions/${id}/test-email`, {
    method: 'POST',
  });
  assert.equal(subscriptionSend.status, 429);
  assert.equal(mailer.tests.length, 1);
});

test('unauthenticated access is loopback-only', async (t) => {
  const { baseUrl } = await startApp(t, {}, { listenHost: '0.0.0.0' });
  const { port } = new URL(baseUrl);

  const loopback = await request(baseUrl, '/api/state');
  assert.equal(loopback.status, 200);

  const address = findNonInternalIPv4();
  if (!address) {
    t.diagnostic('No non-internal IPv4 address found; skipping non-loopback assertion.');
    return;
  }

  const remote = await request(`http://${address}:${port}`, '/api/state');
  assert.equal(remote.status, 401);
});

test('rejects invalid Host headers when no credentials are configured', async (t) => {
  const { baseUrl } = await startApp(t, { BASE_URL: 'http://reddilert.internal:3000' });
  const { port } = new URL(baseUrl);

  for (const host of ['evil.example', 'null', '[']) {
    const api = await hostRequest(baseUrl, '/api/state', host);
    assert.equal(api.status, 403, host);
    assert.deepEqual(api.body, { error: 'Invalid Host header.' });

    const health = await hostRequest(baseUrl, '/healthz', host);
    assert.equal(health.status, 403, host);
  }

  const shell = await hostRequest(baseUrl, '/', 'evil.example');
  assert.equal(shell.status, 403);

  for (const host of [
    `localhost:${port}`,
    `127.0.0.1:${port}`,
    `[::1]:${port}`,
    `reddilert.internal:${port}`,
  ]) {
    const response = await hostRequest(baseUrl, '/api/state', host);
    assert.equal(response.status, 200, host);
  }
});

test('settings update persists through the real settings service', async (t) => {
  const replacements = { mailer: 0, fetcher: 0 };
  const { baseUrl, db } = await startApp(t, {}, {
    settingsServiceFactory: ({ config, db: settingsDb, mailer, logger }) =>
      createSettingsService({
        config,
        db: settingsDb,
        mailer: {
          ...mailer,
          replace() {
            replacements.mailer += 1;
          },
        },
        fetcher: {
          replace() {
            replacements.fetcher += 1;
          },
        },
        logger,
        bootHost: config.host,
        bootPort: config.port,
      }),
  });

  const current = await request(baseUrl, '/api/settings');
  assert.equal(current.status, 200);
  const settings = current.body.settings;
  const updatedFrom =
    settings.email.from === 'Reddilert <updated@example.com>'
      ? 'Reddilert <updated2@example.com>'
      : 'Reddilert <updated@example.com>';

  const payload = {
    host: settings.server.host,
    port: String(settings.server.port),
    baseUrl: settings.server.baseUrl,
    emailDriver: settings.email.driver,
    emailFrom: updatedFrom,
    smtpHost: settings.email.smtpHost,
    smtpPort: String(settings.email.smtpPort),
    smtpSecure: settings.email.smtpSecure,
    smtpUser: settings.email.smtpUser,
    smtpPass: '',
    clearSmtpPass: false,
    redditSource: settings.reddit.source,
    redditClientId: settings.reddit.clientId,
    redditClientSecret: '',
    clearRedditClientSecret: false,
    redditUserAgent: settings.reddit.userAgent,
    redditFixtureDir: settings.reddit.fixtureDir,
    redditMinIntervalMs: settings.reddit.minIntervalMs ?? '',
    pollTickSeconds: '20',
    subscriptionIntervalSeconds: String(settings.poll.intervalSeconds),
    pollMaxGapSeconds: String(settings.poll.maxGapSeconds),
    maxEmailsPerTick: String(settings.poll.maxEmailsPerTick),
    appPassword: '',
    clearAppPassword: false,
    apiToken: '',
    clearApiToken: false,
  };

  const saved = await request(baseUrl, '/api/settings', { method: 'PUT', body: payload });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.settings.poll.tickSeconds, 20);
  assert.deepEqual(saved.body.warnings, []);
  assert.equal(replacements.mailer, 1);

  const stored = db.getSetting('app');
  assert.ok(stored);
  assert.equal(JSON.parse(stored.value).poll.tickSeconds, 20);

  const after = await request(baseUrl, '/api/settings');
  assert.equal(after.status, 200);
  assert.equal(after.body.settings.poll.tickSeconds, 20);
  assert.equal(after.body.settings.email.from, updatedFrom);
});

test('API rejects wrong content types, malformed JSON, and unknown routes', async (t) => {
  const { baseUrl } = await startApp(t);

  const wrongType = await request(baseUrl, '/api/subscriptions', {
    method: 'POST',
    body: {
      subreddit: 'programming',
      keywords: 'rust',
      email: 'me@example.com',
      matchMode: 'any',
    },
    headers: { 'Content-Type': 'text/plain' },
  });
  assert.equal(wrongType.status, 415);

  const malformed = await fetch(`${baseUrl}/api/subscriptions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"subreddit":',
  });
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /not valid JSON/);

  const unknown = await request(baseUrl, '/api/nope');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error, 'Not found.');
});

function cookieFrom(response) {
  const header = response.headers.get('set-cookie');
  return header ? header.split(';')[0] : null;
}

test('the shell and sign-in endpoints are reachable without a session', async (t) => {
  const { baseUrl } = await startApp(t, { APP_PASSWORD: 'hunter2' });

  const shell = await request(baseUrl, '/');
  assert.equal(shell.status, 200, 'the login screen has to load before signing in');

  const script = await request(baseUrl, '/app.js');
  assert.equal(script.status, 200);

  const info = await request(baseUrl, '/api/session');
  assert.equal(info.status, 200);
  assert.deepEqual(info.body, { passwordRequired: true, authenticated: false });

  const blocked = await request(baseUrl, '/api/state');
  assert.equal(blocked.status, 401);
});

test('signing in sets a session cookie that authorizes the API', async (t) => {
  const { baseUrl } = await startApp(t, { APP_PASSWORD: 'hunter2' });

  const wrong = await request(baseUrl, '/api/login', {
    method: 'POST',
    body: { password: 'nope' },
  });
  assert.equal(wrong.status, 401);
  assert.equal(cookieFrom(wrong), null);
  assert.match(wrong.body.error, /not correct/);

  const login = await request(baseUrl, '/api/login', {
    method: 'POST',
    body: { password: 'hunter2' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.ok, true);

  const setCookie = login.headers.get('set-cookie');
  assert.match(setCookie, /^reddilert_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Max-Age=43200/, 'sessions last twelve hours');

  const cookie = cookieFrom(login);
  const state = await request(baseUrl, '/api/state', { headers: { Cookie: cookie } });
  assert.equal(state.status, 200);

  const info = await request(baseUrl, '/api/session', { headers: { Cookie: cookie } });
  assert.deepEqual(info.body, { passwordRequired: true, authenticated: true });

  const logout = await request(baseUrl, '/api/logout', {
    method: 'POST',
    headers: { Cookie: cookie },
  });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);

  const after = await request(baseUrl, '/api/state', { headers: { Cookie: cookie } });
  assert.equal(after.status, 401, 'a logged-out token is revoked server-side');
});

test('a forged or empty session cookie is rejected', async (t) => {
  const { baseUrl } = await startApp(t, { APP_PASSWORD: 'hunter2' });

  for (const value of ['reddilert_session=', 'reddilert_session=forged']) {
    const response = await request(baseUrl, '/api/state', { headers: { Cookie: value } });
    assert.equal(response.status, 401, value);
  }
});

test('repeated bad passwords are throttled', async (t) => {
  const { baseUrl } = await startApp(t, { APP_PASSWORD: 'hunter2' });

  let last = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    last = await request(baseUrl, '/api/login', { method: 'POST', body: { password: 'nope' } });
    assert.equal(last.status, 401, `attempt ${attempt + 1}`);
  }

  const throttled = await request(baseUrl, '/api/login', {
    method: 'POST',
    body: { password: 'hunter2' },
  });
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) > 0);
  assert.equal(cookieFrom(throttled), null, 'the correct password does not bypass the throttle');
});

test('changing the app password revokes every session', async (t) => {
  const { baseUrl } = await startApp(
    t,
    { APP_PASSWORD: 'hunter2' },
    {
      settingsServiceFactory: ({ config, db, mailer }) =>
        createSettingsService({
          config,
          db,
          mailer,
          fetcher: { replace() {}, source: 'fixture' },
          logger: silentLog,
          bootHost: config.host,
          bootPort: config.port,
        }),
    },
  );

  const login = await request(baseUrl, '/api/login', {
    method: 'POST',
    body: { password: 'hunter2' },
  });
  assert.equal(login.status, 200);
  const cookie = cookieFrom(login);
  assert.equal((await request(baseUrl, '/api/state', { headers: { Cookie: cookie } })).status, 200);

  const saved = await request(baseUrl, '/api/settings', {
    method: 'PUT',
    body: {
      port: 3000,
      smtpPort: 587,
      pollTickSeconds: 15,
      subscriptionIntervalSeconds: 60,
      pollMaxGapSeconds: 21_600,
      maxEmailsPerTick: 25,
      appPassword: 'brand-new-secret',
    },
    headers: { Cookie: cookie },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.changed.appPassword, true);

  const stale = await request(baseUrl, '/api/state', { headers: { Cookie: cookie } });
  assert.equal(stale.status, 401, 'the old session is revoked by the password change');

  const newLogin = await request(baseUrl, '/api/login', {
    method: 'POST',
    body: { password: 'brand-new-secret' },
  });
  assert.equal(newLogin.status, 200);
});
