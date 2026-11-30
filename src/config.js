import path from 'node:path';

const REDDIT_SOURCES = new Set(['auto', 'oauth', 'public', 'arctic', 'fixture']);
const EMAIL_DRIVERS = new Set(['console', 'smtp']);

function integer(value, fallback, { name, min = 0, max = Number.MAX_SAFE_INTEGER }) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function boolean(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  throw new Error(`Expected a boolean value, got "${value}".`);
}

function text(value, fallback = '') {
  const result = value === undefined || value === null ? fallback : String(value);
  return result.trim();
}

export function loadConfig(env = process.env) {
  const port = integer(env.PORT, 3000, { name: 'PORT', min: 1, max: 65535 });
  const emailDriver = text(env.EMAIL_DRIVER, 'console').toLowerCase();
  if (!EMAIL_DRIVERS.has(emailDriver)) {
    throw new Error('EMAIL_DRIVER must be "console" or "smtp".');
  }

  const redditSource = text(env.REDDIT_SOURCE, 'auto').toLowerCase();
  if (!REDDIT_SOURCES.has(redditSource)) {
    throw new Error('REDDIT_SOURCE must be auto, oauth, public, arctic, or fixture.');
  }

  const minIntervalRaw = text(env.REDDIT_MIN_INTERVAL_MS);
  const config = {
    port,
    host: text(env.HOST, '0.0.0.0'),
    baseUrl: (text(env.BASE_URL, `http://localhost:${port}`) || `http://localhost:${port}`).replace(/\/+$/, ''),
    databasePath: text(env.DATABASE_PATH, './data/reddilert.db') || './data/reddilert.db',
    apiToken: text(env.API_TOKEN),
    appPassword: text(env.APP_PASSWORD),
    logLevel: text(env.LOG_LEVEL, 'info').toLowerCase(),
    reddit: {
      source: redditSource,
      clientId: text(env.REDDIT_CLIENT_ID),
      clientSecret: text(env.REDDIT_CLIENT_SECRET),
      userAgent:
        text(env.REDDIT_USER_AGENT) || 'web:reddilert:v0.1.0 (self-hosted keyword alerts)',
      fixtureDir: path.resolve(text(env.FIXTURE_DIR, './fixtures/reddit') || './fixtures/reddit'),
      minIntervalMs: minIntervalRaw === '' ? null : integer(minIntervalRaw, null, {
        name: 'REDDIT_MIN_INTERVAL_MS',
        min: 0,
        max: 600_000,
      }),
    },
    poll: {
      tickSeconds: integer(env.POLL_TICK_SECONDS, 15, {
        name: 'POLL_TICK_SECONDS',
        min: 1,
        max: 3600,
      }),
      intervalSeconds: integer(env.SUBSCRIPTION_INTERVAL_SECONDS, 60, {
        name: 'SUBSCRIPTION_INTERVAL_SECONDS',
        min: 5,
        max: 86_400,
      }),
      maxGapSeconds: integer(env.POLL_MAX_GAP_SECONDS, 21_600, {
        name: 'POLL_MAX_GAP_SECONDS',
        min: 60,
      }),
      maxEmailsPerTick: integer(env.MAX_EMAILS_PER_TICK, 25, {
        name: 'MAX_EMAILS_PER_TICK',
        min: 1,
        max: 1000,
      }),
    },
    email: {
      driver: emailDriver,
      from: text(env.EMAIL_FROM, 'Reddilert <alerts@example.com>'),
      smtpHost: text(env.SMTP_HOST),
      smtpPort: integer(env.SMTP_PORT, 587, { name: 'SMTP_PORT', min: 1, max: 65535 }),
      smtpSecure: boolean(env.SMTP_SECURE, false),
      smtpUser: text(env.SMTP_USER),
      smtpPass: env.SMTP_PASS === undefined ? '' : String(env.SMTP_PASS),
    },
  };

  return config;
}

export function assertValidConfig(config) {
  if (!config.host || typeof config.host !== 'string') {
    throw new Error('HOST must not be empty.');
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }

  let baseUrl;
  try {
    baseUrl = new URL(config.baseUrl);
  } catch {
    throw new Error('BASE_URL must be a valid URL.');
  }
  if (!['http:', 'https:'].includes(baseUrl.protocol)) {
    throw new Error('BASE_URL must start with http:// or https://.');
  }

  if (!EMAIL_DRIVERS.has(config.email.driver)) {
    throw new Error('EMAIL_DRIVER must be "console" or "smtp".');
  }
  if (!config.email.from) throw new Error('EMAIL_FROM must not be empty.');
  if (!Number.isInteger(config.email.smtpPort) || config.email.smtpPort < 1 || config.email.smtpPort > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }
  if (config.email.driver === 'smtp' && !config.email.smtpHost) {
    throw new Error('EMAIL_DRIVER=smtp requires SMTP_HOST.');
  }
  if (config.email.driver === 'smtp') {
    if (config.email.smtpSecure && [587, 2525].includes(config.email.smtpPort)) {
      throw new Error(
        `SMTP_SECURE=true uses implicit TLS, but port ${config.email.smtpPort} requires STARTTLS (SMTP_SECURE=false). Use port 465 for implicit TLS.`,
      );
    }
    if (!config.email.smtpSecure && config.email.smtpPort === 465) {
      throw new Error(
        'SMTP port 465 uses implicit TLS and requires SMTP_SECURE=true; use SMTP_SECURE=false with STARTTLS on port 587 or 2525.',
      );
    }
  }

  if (!REDDIT_SOURCES.has(config.reddit.source)) {
    throw new Error('REDDIT_SOURCE must be auto, oauth, public, arctic, or fixture.');
  }
  if (!config.reddit.userAgent) throw new Error('REDDIT_USER_AGENT must not be empty.');
  if (config.reddit.source === 'oauth' && (!config.reddit.clientId || !config.reddit.clientSecret)) {
    throw new Error('REDDIT_SOURCE=oauth requires REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET.');
  }
  if (config.reddit.source === 'fixture' && !config.reddit.fixtureDir) {
    throw new Error('REDDIT_SOURCE=fixture requires a fixture directory.');
  }
  if (
    config.reddit.minIntervalMs !== null &&
    (!Number.isInteger(config.reddit.minIntervalMs) ||
      config.reddit.minIntervalMs < 0 ||
      config.reddit.minIntervalMs > 600_000)
  ) {
    throw new Error('REDDIT_MIN_INTERVAL_MS must be empty or an integer between 0 and 600000.');
  }

  const pollRanges = {
    tickSeconds: [1, 3600],
    intervalSeconds: [5, 86_400],
    maxGapSeconds: [60, Number.MAX_SAFE_INTEGER],
    maxEmailsPerTick: [1, 1000],
  };
  for (const [key, [min, max]] of Object.entries(pollRanges)) {
    const value = config.poll[key];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${key} must be an integer between ${min} and ${max}.`);
    }
  }
}
