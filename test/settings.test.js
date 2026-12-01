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

function persistSmtpSettings(service, overrides = {}) {
  return service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPass: 'first-secret',
      ...overrides,
    }),
  );
}

test('changing the SMTP host requires re-entering the saved password', (t) => {
  const { config, db, service } = makeHarness(t);
  persistSmtpSettings(service);
  const storedBefore = loadStoredSettings(db);

  for (const smtpPass of ['', '   ']) {
    assert.throws(
      () =>
        service.update(
          settingsInput({
            emailDriver: 'smtp',
            smtpHost: 'smtp2.example.com',
            smtpPass,
          }),
        ),
      /Re-enter the SMTP password/,
    );
  }

  assert.deepEqual(loadStoredSettings(db), storedBefore);
  assert.equal(config.email.smtpHost, 'smtp.example.com');
  assert.equal(config.email.smtpPass, 'first-secret');
});

test('changing the SMTP host without a saved password needs no password', (t) => {
  const { config, db, service } = makeHarness(t);

  const result = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPass: '',
    }),
  );

  assert.equal(result.settings.email.smtpHost, 'smtp.example.com');
  assert.equal(result.settings.email.smtpPassSet, false);
  assert.equal(config.email.smtpPass, '');
  assert.equal(loadStoredSettings(db).email.smtpPass, '');
});

test('keeping the SMTP host with a blank password keeps the saved password', (t) => {
  const { config, db, service } = makeHarness(t);
  persistSmtpSettings(service);

  const result = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPass: '   ',
    }),
  );

  assert.equal(result.settings.email.smtpPassSet, true);
  assert.equal(config.email.smtpPass, 'first-secret');
  assert.equal(loadStoredSettings(db).email.smtpPass, 'first-secret');
});

test('changing the SMTP host with a new password succeeds', (t) => {
  const { config, db, service } = makeHarness(t);
  persistSmtpSettings(service);

  const result = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp2.example.com',
      smtpPass: 'second-secret',
    }),
  );

  assert.equal(result.settings.email.smtpHost, 'smtp2.example.com');
  assert.equal(result.settings.email.smtpPassSet, true);
  assert.equal(config.email.smtpHost, 'smtp2.example.com');
  assert.equal(config.email.smtpPass, 'second-secret');
  assert.equal(loadStoredSettings(db).email.smtpHost, 'smtp2.example.com');
  assert.equal(loadStoredSettings(db).email.smtpPass, 'second-secret');
});

test('changing the SMTP host with clearSmtpPass clears the saved password', (t) => {
  const { config, db, service } = makeHarness(t);
  persistSmtpSettings(service);

  const result = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp2.example.com',
      clearSmtpPass: true,
    }),
  );

  assert.equal(result.settings.email.smtpHost, 'smtp2.example.com');
  assert.equal(result.settings.email.smtpPassSet, false);
  assert.equal(config.email.smtpPass, '');
  assert.equal(loadStoredSettings(db).email.smtpPass, '');
});

test('whitespace-only secrets are treated as absent', (t) => {
  const { config, service } = makeHarness(t);

  const empty = service.update(
    settingsInput({
      smtpPass: '   ',
      redditClientSecret: '\t\n',
      appPassword: '  ',
      apiToken: '\t',
    }),
  );

  assert.equal(empty.settings.email.smtpPassSet, false);
  assert.equal(empty.settings.reddit.clientSecretSet, false);
  assert.equal(empty.settings.access.appPasswordSet, false);
  assert.equal(empty.settings.access.apiTokenSet, false);
  assert.equal(config.email.smtpPass, '');
  assert.equal(config.reddit.clientSecret, '');
  assert.equal(config.appPassword, '');
  assert.equal(config.apiToken, '');

  persistSmtpSettings(service, {
    redditSource: 'oauth',
    redditClientId: 'client-id',
    redditClientSecret: 'reddit-secret',
    appPassword: 'app-secret',
    apiToken: 'token-secret',
  });

  const kept = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPass: '   ',
      redditSource: 'oauth',
      redditClientId: 'client-id',
      redditClientSecret: ' ',
      appPassword: '\t',
      apiToken: '  ',
    }),
  );

  assert.equal(kept.settings.email.smtpPassSet, true);
  assert.equal(kept.settings.reddit.clientSecretSet, true);
  assert.equal(kept.settings.access.appPasswordSet, true);
  assert.equal(kept.settings.access.apiTokenSet, true);
  assert.equal(config.email.smtpPass, 'first-secret');
  assert.equal(config.reddit.clientSecret, 'reddit-secret');
  assert.equal(config.appPassword, 'app-secret');
  assert.equal(config.apiToken, 'token-secret');
});

test('whitespace-only secrets do not conflict with clear flags', (t) => {
  const { config, service } = makeHarness(t);
  persistSmtpSettings(service, {
    redditSource: 'oauth',
    redditClientId: 'client-id',
    redditClientSecret: 'reddit-secret',
    appPassword: 'app-secret',
    apiToken: 'token-secret',
  });

  const cleared = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPass: '   ',
      clearSmtpPass: true,
      redditClientSecret: '\t',
      clearRedditClientSecret: true,
      appPassword: '  ',
      clearAppPassword: true,
      apiToken: '\n',
      clearApiToken: true,
    }),
  );

  assert.equal(cleared.settings.email.smtpPassSet, false);
  assert.equal(cleared.settings.reddit.clientSecretSet, false);
  assert.equal(cleared.settings.access.appPasswordSet, false);
  assert.equal(cleared.settings.access.apiTokenSet, false);
  assert.equal(config.email.smtpPass, '');
  assert.equal(config.reddit.clientSecret, '');
  assert.equal(config.appPassword, '');
  assert.equal(config.apiToken, '');
});

test('assertValidConfig enforces SMTP TLS and port combinations', () => {
  const smtpConfig = (port, secure) =>
    loadConfig({
      DATABASE_PATH: ':memory:',
      EMAIL_DRIVER: 'smtp',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: String(port),
      SMTP_SECURE: String(secure),
      REDDIT_USER_AGENT: 'test-agent',
    });

  assert.throws(() => assertValidConfig(smtpConfig(587, true)), /STARTTLS/);
  assert.throws(() => assertValidConfig(smtpConfig(2525, true)), /implicit TLS/);
  assert.throws(() => assertValidConfig(smtpConfig(465, false)), /implicit TLS/);
  assert.doesNotThrow(() => assertValidConfig(smtpConfig(465, true)));
  assert.doesNotThrow(() => assertValidConfig(smtpConfig(587, false)));
});

test('settings updates reject a max gap shorter than the check interval', (t) => {
  // Boot-time validation stays permissive: a configuration saved by an older
  // build must not stop the app from loading (server.js would otherwise discard
  // every saved setting, including the app password). The poller floors the
  // window instead, and only new saves are rejected.
  const permissive = loadConfig({
    DATABASE_PATH: ':memory:',
    SUBSCRIPTION_INTERVAL_SECONDS: '3600',
    POLL_MAX_GAP_SECONDS: '60',
  });
  assert.doesNotThrow(() => assertValidConfig(permissive));

  const { service } = makeHarness(t);
  assert.throws(
    () =>
      service.update(
        settingsInput({ subscriptionIntervalSeconds: '3600', pollMaxGapSeconds: '60' }),
      ),
    /Max gap must be at least the check interval/,
  );

  const result = service.update(
    settingsInput({ subscriptionIntervalSeconds: '3600', pollMaxGapSeconds: '3600' }),
  );
  assert.equal(result.settings.poll.maxGapSeconds, 3600);
});

test('settings updates enforce SMTP TLS and port combinations', (t) => {
  const { db, service } = makeHarness(t);

  assert.throws(
    () =>
      service.update(
        settingsInput({
          emailDriver: 'smtp',
          smtpHost: 'smtp.example.com',
          smtpPort: '587',
          smtpSecure: true,
        }),
      ),
    /STARTTLS/,
  );
  assert.throws(
    () =>
      service.update(
        settingsInput({
          emailDriver: 'smtp',
          smtpHost: 'smtp.example.com',
          smtpPort: '465',
          smtpSecure: false,
        }),
      ),
    /implicit TLS/,
  );
  assert.equal(loadStoredSettings(db), null);

  const result = service.update(
    settingsInput({
      emailDriver: 'smtp',
      smtpHost: 'smtp.example.com',
      smtpPort: '465',
      smtpSecure: true,
      smtpPass: 'smtp-secret',
    }),
  );
  assert.equal(result.settings.email.smtpSecure, true);
  assert.equal(result.settings.email.smtpPort, 465);
});
