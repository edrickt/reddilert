import path from 'node:path';
import { assertValidConfig } from './config.js';

export const SETTINGS_KEY = 'app';
const SETTINGS_VERSION = 1;

function cleanText(value, fallback = '') {
  const result = value === undefined || value === null ? fallback : String(value);
  return result.trim();
}

function parseInteger(value, name, { min, max, allowEmpty = false }) {
  if (allowEmpty && (value === undefined || value === null || String(value).trim() === '')) {
    return null;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function parseBoolean(value, name) {
  if (typeof value === 'boolean') return value;
  const normalized = String(value ?? '').trim().toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'off', 'no', ''].includes(normalized)) return false;
  throw new Error(`${name} must be true or false.`);
}

function normalizeBaseUrl(value) {
  const text = cleanText(value);
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('Base URL must be a valid URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Base URL must start with http:// or https://.');
  }
  return text.replace(/\/+$/, '');
}

function secretSupplied(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function resolveSecret(value, clear, current, label) {
  if (clear) {
    if (secretSupplied(value)) {
      throw new Error(`${label} cannot be set and removed at the same time.`);
    }
    return '';
  }
  if (secretSupplied(value)) {
    return String(value);
  }
  return current ?? '';
}

function fixtureDirectory(value, fallback) {
  const directory = cleanText(value, fallback);
  return directory ? path.resolve(directory) : '';
}

export function settingsFromConfig(config) {
  return {
    version: SETTINGS_VERSION,
    server: {
      host: config.host,
      port: config.port,
      baseUrl: config.baseUrl,
    },
    email: {
      driver: config.email.driver,
      from: config.email.from,
      smtpHost: config.email.smtpHost,
      smtpPort: config.email.smtpPort,
      smtpSecure: config.email.smtpSecure,
      smtpUser: config.email.smtpUser,
      smtpPass: config.email.smtpPass,
    },
    reddit: {
      source: config.reddit.source,
      clientId: config.reddit.clientId,
      clientSecret: config.reddit.clientSecret,
      userAgent: config.reddit.userAgent,
      fixtureDir: config.reddit.fixtureDir,
      minIntervalMs: config.reddit.minIntervalMs,
    },
    poll: {
      tickSeconds: config.poll.tickSeconds,
      intervalSeconds: config.poll.intervalSeconds,
      maxGapSeconds: config.poll.maxGapSeconds,
      maxEmailsPerTick: config.poll.maxEmailsPerTick,
    },
    access: {
      appPassword: config.appPassword,
      apiToken: config.apiToken,
    },
  };
}

function configFromSettings(baseConfig, settings) {
  return {
    ...baseConfig,
    host: settings.server.host,
    port: settings.server.port,
    baseUrl: settings.server.baseUrl,
    appPassword: settings.access.appPassword,
    apiToken: settings.access.apiToken,
    email: { ...baseConfig.email, ...settings.email },
    reddit: { ...baseConfig.reddit, ...settings.reddit },
    poll: { ...baseConfig.poll, ...settings.poll },
  };
}

export function loadStoredSettings(db) {
  const row = db.getSetting(SETTINGS_KEY);
  if (!row) return null;
  let parsed;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    throw new Error('Saved settings are not valid JSON.');
  }
  if (!parsed || parsed.version !== SETTINGS_VERSION) {
    throw new Error('Saved settings use an unsupported version.');
  }
  return parsed;
}

export function applyStoredSettings(baseConfig, stored) {
  const fallback = settingsFromConfig(baseConfig);
  const merged = {
    version: SETTINGS_VERSION,
    server: { ...fallback.server, ...(stored.server ?? {}) },
    email: { ...fallback.email, ...(stored.email ?? {}) },
    reddit: { ...fallback.reddit, ...(stored.reddit ?? {}) },
    poll: { ...fallback.poll, ...(stored.poll ?? {}) },
    access: { ...fallback.access, ...(stored.access ?? {}) },
  };
  return configFromSettings(baseConfig, merged);
}

export function publicSettings(config, { bootHost, bootPort }) {
  const restartFields = [];
  if (config.host !== bootHost) restartFields.push('host');
  if (config.port !== bootPort) restartFields.push('port');

  return {
    server: {
      host: config.host,
      port: config.port,
      baseUrl: config.baseUrl,
      databasePath: config.databasePath,
      currentHost: bootHost,
      currentPort: bootPort,
      restartRequired: restartFields.length > 0,
      restartFields,
    },
    email: {
      driver: config.email.driver,
      from: config.email.from,
      smtpHost: config.email.smtpHost,
      smtpPort: config.email.smtpPort,
      smtpSecure: config.email.smtpSecure,
      smtpUser: config.email.smtpUser,
      smtpPassSet: Boolean(config.email.smtpPass),
    },
    reddit: {
      source: config.reddit.source,
      clientId: config.reddit.clientId,
      clientSecretSet: Boolean(config.reddit.clientSecret),
      userAgent: config.reddit.userAgent,
      fixtureDir: config.reddit.fixtureDir,
      minIntervalMs: config.reddit.minIntervalMs,
    },
    poll: { ...config.poll },
    access: {
      appPasswordSet: Boolean(config.appPassword),
      apiTokenSet: Boolean(config.apiToken),
    },
  };
}

export function createSettingsService({
  config,
  db,
  mailer,
  fetcher,
  logger,
  bootHost,
  bootPort,
  now = Date.now,
}) {
  function get() {
    return publicSettings(config, { bootHost, bootPort });
  }

  function update(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new Error('Settings must be a JSON object.');
    }

    const current = settingsFromConfig(config);
    const clearSmtpPass = parseBoolean(input.clearSmtpPass, 'Clear SMTP password');
    const settings = {
      version: SETTINGS_VERSION,
      server: {
        host: cleanText(input.host, current.server.host),
        port: parseInteger(input.port, 'Port', { min: 1, max: 65535 }),
        baseUrl: normalizeBaseUrl(input.baseUrl ?? current.server.baseUrl),
      },
      email: {
        driver: cleanText(input.emailDriver, current.email.driver).toLowerCase(),
        from: cleanText(input.emailFrom, current.email.from),
        smtpHost: cleanText(input.smtpHost, current.email.smtpHost),
        smtpPort: parseInteger(input.smtpPort, 'SMTP port', { min: 1, max: 65535 }),
        smtpSecure: parseBoolean(input.smtpSecure, 'SMTP security'),
        smtpUser: cleanText(input.smtpUser, current.email.smtpUser),
        smtpPass: resolveSecret(
          input.smtpPass,
          clearSmtpPass,
          current.email.smtpPass,
          'SMTP password',
        ),
      },
      reddit: {
        source: cleanText(input.redditSource, current.reddit.source).toLowerCase(),
        clientId: cleanText(input.redditClientId, current.reddit.clientId),
        clientSecret: resolveSecret(
          input.redditClientSecret,
          parseBoolean(input.clearRedditClientSecret, 'Clear Reddit client secret'),
          current.reddit.clientSecret,
          'Reddit client secret',
        ),
        userAgent: cleanText(input.redditUserAgent, current.reddit.userAgent),
        fixtureDir: fixtureDirectory(
          cleanText(input.redditFixtureDir, '') || current.reddit.fixtureDir,
          current.reddit.fixtureDir,
        ),
        minIntervalMs: parseInteger(input.redditMinIntervalMs, 'Request interval', {
          min: 0,
          max: 600_000,
          allowEmpty: true,
        }),
      },
      poll: {
        tickSeconds: parseInteger(input.pollTickSeconds, 'Poll tick', { min: 1, max: 3600 }),
        intervalSeconds: parseInteger(input.subscriptionIntervalSeconds, 'Check interval', {
          min: 5,
          max: 86_400,
        }),
        maxGapSeconds: parseInteger(input.pollMaxGapSeconds, 'Max gap', { min: 60 }),
        maxEmailsPerTick: parseInteger(input.maxEmailsPerTick, 'Max emails per tick', {
          min: 1,
          max: 1000,
        }),
      },
      access: {
        appPassword: resolveSecret(
          input.appPassword,
          parseBoolean(input.clearAppPassword, 'Clear app password'),
          current.access.appPassword,
          'App password',
        ).trim(),
        apiToken: resolveSecret(
          input.apiToken,
          parseBoolean(input.clearApiToken, 'Clear API token'),
          current.access.apiToken,
          'API token',
        ).trim(),
      },
    };

    if (
      settings.email.smtpHost !== current.email.smtpHost &&
      Boolean(current.email.smtpPass) &&
      !clearSmtpPass &&
      !secretSupplied(input.smtpPass)
    ) {
      throw new Error('Re-enter the SMTP password when changing the SMTP host.');
    }

    if (settings.access.apiToken && !settings.access.appPassword) {
      throw new Error(
        'Set an app password before enabling an API token. The web UI cannot sign in with a token alone.',
      );
    }

    if (
      settings.poll.maxGapSeconds < settings.poll.intervalSeconds
    ) {
      throw new Error(
        'Max gap must be at least the check interval; a smaller gap skips the posts created between two checks.',
      );
    }

    const candidate = configFromSettings(config, settings);
    assertValidConfig(candidate);

    const emailChanged = JSON.stringify(candidate.email) !== JSON.stringify(config.email);
    const redditChanged = JSON.stringify(candidate.reddit) !== JSON.stringify(config.reddit);
    const appPasswordChanged = candidate.appPassword !== config.appPassword;
    const apiTokenChanged = candidate.apiToken !== config.apiToken;
    const previous = {
      host: config.host,
      port: config.port,
    };

    db.setSetting(SETTINGS_KEY, JSON.stringify(settings), Math.floor(now() / 1000));

    Object.assign(config, {
      host: candidate.host,
      port: candidate.port,
      baseUrl: candidate.baseUrl,
      appPassword: candidate.appPassword,
      apiToken: candidate.apiToken,
      email: candidate.email,
      reddit: candidate.reddit,
      poll: candidate.poll,
    });

    const warnings = [];
    if (emailChanged) {
      try {
        mailer.replace();
      } catch (error) {
        warnings.push(`Email settings saved but the mailer could not reload: ${error.message}`);
        logger.warn('Mailer reload failed:', error);
      }
    }
    if (redditChanged) {
      try {
        fetcher.replace();
      } catch (error) {
        warnings.push(`Reddit settings saved but the source could not reload: ${error.message}`);
        logger.warn('Reddit source reload failed:', error);
      }
    }

    const publicView = publicSettings(config, { bootHost, bootPort });
    return {
      settings: publicView,
      warnings,
      changed: {
        email: emailChanged,
        reddit: redditChanged,
        appPassword: appPasswordChanged,
        apiToken: apiTokenChanged,
        host: previous.host !== config.host,
        port: previous.port !== config.port,
      },
      restartRequired: publicView.server.restartRequired,
    };
  }

  return { get, update };
}
