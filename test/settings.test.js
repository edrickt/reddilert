import assert from 'node:assert/strict';
import test from 'node:test';
import { assertValidConfig, loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import {
  applyStoredSettings,
  createSettingsService,
  loadStoredSettings,
} from '../src/settings.js';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

function makeHarness(t) {
  const config = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    EMAIL_FROM: 'Reddilert <alerts@example.com>',
    REDDIT_SOURCE: 'auto',
    REDDIT_USER_AGENT: 'test-agent',
  });
  const db = openDb(':memory:');
  t.after(() => db.close());

  const counts = { mailer: 0, fetcher: 0 };
  const mailer = {
    replace() {
      counts.mailer += 1;
    },
  };
  const fetcher = {
    replace() {
      counts.fetcher += 1;
    },
  };
  const service = createSettingsService({
    config,
    db,
    mailer,
    fetcher,
    logger: silentLog,
    bootHost: config.host,
    bootPort: config.port,
  });
  return { config, db, service, counts };
}

function settingsInput(overrides = {}) {
  return {
    host: '0.0.0.0',
    port: '3000',
    baseUrl: 'http://localhost:3000',
    emailDriver: 'console',
    emailFrom: 'Reddilert <alerts@example.com>',
    smtpHost: '',
    smtpPort: '587',
    smtpSecure: false,
    smtpUser: '',
    smtpPass: '',
    clearSmtpPass: false,
    redditSource: 'auto',
    redditClientId: '',
    redditClientSecret: '',
    clearRedditClientSecret: false,
    redditUserAgent: 'test-agent',
    redditFixtureDir: './fixtures/reddit',
    redditMinIntervalMs: '',
    pollTickSeconds: '15',
    subscriptionIntervalSeconds: '60',
    pollMaxGapSeconds: '21600',
    maxEmailsPerTick: '25',
    appPassword: '',
    clearAppPassword: false,
    apiToken: '',
    clearApiToken: false,
    ...overrides,
  };
}

test('settings update masks secrets, persists them, and reloads runtimes', (t) => {
  const { config, db, service, counts } = makeHarness(t);

  assert.equal(service.get().email.smtpPassSet, false);
  assert.equal(service.get().access.appPasswordSet, false);

  const result = service.update(
    settingsInput({
      emailDriver: 'smtp',
      emailFrom: 'Alerts <alerts@example.com>',
      smtpHost: 'smtp.example.com',
      smtpPort: '465',
      smtpSecure: true,
      smtpUser: 'smtp-user',
      smtpPass: 'smtp-secret',
      redditSource: 'oauth',
      redditClientId: 'client-id',
      redditClientSecret: 'reddit-secret',
      pollTickSeconds: '20',
      subscriptionIntervalSeconds: '120',
      pollMaxGapSeconds: '3600',
      maxEmailsPerTick: '10',
      appPassword: 'hunter2',
      apiToken: 'api-secret',
    }),
  );

  assert.equal(result.changed.email, true);
  assert.equal(result.changed.reddit, true);
  assert.equal(result.changed.appPassword, true);
  assert.equal(result.changed.apiToken, true);
  assert.equal(counts.mailer, 1);
  assert.equal(counts.fetcher, 1);

  assert.equal(result.settings.email.smtpPassSet, true);
  assert.equal(result.settings.reddit.clientSecretSet, true);
  assert.equal(result.settings.access.appPasswordSet, true);
  assert.equal(result.settings.access.apiTokenSet, true);
  assert.equal('smtpPass' in result.settings.email, false);
  assert.equal('clientSecret' in result.settings.reddit, false);
  assert.equal('appPassword' in result.settings.access, false);
  assert.equal('apiToken' in result.settings.access, false);

  const serialized = JSON.stringify(result.settings);
  assert.equal(serialized.includes('smtp-secret'), false);
  assert.equal(serialized.includes('reddit-secret'), false);
  assert.equal(serialized.includes('hunter2'), false);
  assert.equal(serialized.includes('api-secret'), false);

  assert.equal(config.email.driver, 'smtp');
  assert.equal(config.email.smtpPass, 'smtp-secret');
  assert.equal(config.reddit.source, 'oauth');
  assert.equal(config.poll.intervalSeconds, 120);
  assert.equal(config.appPassword, 'hunter2');

  const stored = loadStoredSettings(db);
  assert.equal(stored.email.smtpPass, 'smtp-secret');
  assert.equal(stored.reddit.clientSecret, 'reddit-secret');
  assert.equal(stored.access.appPassword, 'hunter2');
});

test('blank secrets keep saved values and clear flags remove them', (t) => {
  const { config, db, service, counts } = makeHarness(t);
  service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPass: 'first-secret',
      redditSource: 'oauth',
      redditClientId: 'client-id',
      redditClientSecret: 'first-reddit-secret',
      appPassword: 'first-app-password',
    }),
  );

  const kept = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPass: '',
      redditSource: 'oauth',
      redditClientId: 'client-id',
      redditClientSecret: '',
      appPassword: '',
    }),
  );
  assert.equal(kept.settings.email.smtpPassSet, true);
  assert.equal(kept.settings.reddit.clientSecretSet, true);
  assert.equal(kept.settings.access.appPasswordSet, true);
  assert.equal(config.email.smtpPass, 'first-secret');
  assert.equal(counts.mailer, 1);
  assert.equal(counts.fetcher, 1);

  const cleared = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      clearSmtpPass: true,
      redditSource: 'auto',
      redditClientId: 'client-id',
      clearRedditClientSecret: true,
      clearAppPassword: true,
    }),
  );
  assert.equal(cleared.settings.email.smtpPassSet, false);
  assert.equal(cleared.settings.reddit.clientSecretSet, false);
  assert.equal(cleared.settings.access.appPasswordSet, false);
  assert.equal(config.email.smtpPass, '');
  assert.equal(config.reddit.clientSecret, '');
  assert.equal(config.appPassword, '');
  assert.equal(counts.mailer, 2);
  assert.equal(counts.fetcher, 2);
  assert.equal(loadStoredSettings(db).email.smtpPass, '');
});

test('host and port changes persist and report restart required', (t) => {
  const { config, db, service } = makeHarness(t);
  const result = service.update(
    settingsInput({
      host: '127.0.0.1',
      port: '3456',
      baseUrl: 'http://127.0.0.1:3456',
    }),
  );

  assert.equal(result.restartRequired, true);
  assert.deepEqual(result.settings.server.restartFields.sort(), ['host', 'port']);
  assert.equal(result.settings.server.host, '127.0.0.1');
  assert.equal(result.settings.server.port, 3456);
  assert.equal(config.host, '127.0.0.1');
  assert.equal(config.port, 3456);

  const fresh = loadConfig({
    DATABASE_PATH: ':memory:',
    EMAIL_DRIVER: 'console',
    REDDIT_SOURCE: 'auto',
    REDDIT_USER_AGENT: 'test-agent',
  });
  const applied = applyStoredSettings(fresh, loadStoredSettings(db));
  assertValidConfig(applied);
  assert.equal(applied.host, '127.0.0.1');
  assert.equal(applied.port, 3456);
});

test('invalid settings are rejected without being persisted', (t) => {
  const { config, db, service } = makeHarness(t);

  assert.throws(
    () => service.update(settingsInput({ emailDriver: 'smtp', smtpHost: '' })),
    /SMTP_HOST/,
  );
  assert.equal(loadStoredSettings(db), null);
  assert.equal(config.email.driver, 'console');

  assert.throws(
    () =>
      service.update(
        settingsInput({ redditSource: 'oauth', redditClientId: '', redditClientSecret: '' }),
      ),
    /REDDIT_CLIENT_ID/,
  );

  assert.throws(
    () => service.update(settingsInput({ smtpPass: 'x', clearSmtpPass: true })),
    /cannot be set and removed/,
  );

  assert.throws(() => service.update(settingsInput({ baseUrl: 'not a url' })), /valid URL/);

  assert.throws(
    () => service.update(settingsInput({ apiToken: 'token-only' })),
    /Set an app password before enabling an API token/,
  );
});
