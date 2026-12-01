import os from 'node:os';
import { assertValidConfig, loadConfig } from './config.js';
import { openDb } from './db.js';
import { createLogger } from './log.js';
import { createMailerManager } from './mailer.js';
import { createPoller } from './poller.js';
import { createRedditFetcherManager } from './reddit.js';
import {
  applyStoredSettings,
  createSettingsService,
  loadStoredSettings,
} from './settings.js';
import { createApp } from './app.js';

async function main() {
  let config = loadConfig();
  const logger = createLogger(config.logLevel);
  const db = openDb(config.databasePath);

  let storedSettingsRejected = false;
  try {
    const stored = loadStoredSettings(db);
    if (stored) {
      const candidate = applyStoredSettings(config, stored);
      assertValidConfig(candidate);
      config = candidate;
      logger.info('Loaded settings from the database.');
    }
  } catch (error) {
    storedSettingsRejected = true;
    logger.warn(`Saved settings ignored: ${error.message}`);
  }
  assertValidConfig(config);

  // Losing the saved settings also loses the saved app password. The fallback
  // configuration may then bind to a LAN interface with no authentication at
  // all, so refuse to expose it: localhost access still works for fixing the
  // settings in the UI.
  if (
    storedSettingsRejected &&
    !config.appPassword &&
    !config.apiToken &&
    !['127.0.0.1', 'localhost', '::1'].includes(config.host)
  ) {
    logger.warn(
      'Saved settings could not be loaded and the fallback configuration has no app password or API token; binding to 127.0.0.1 so the app is not exposed unauthenticated.',
    );
    config.host = '127.0.0.1';
  }

  const mailer = createMailerManager(config, logger);
  const fetcher = createRedditFetcherManager(config, logger);
  const poller = createPoller({
    db,
    config,
    fetchPosts: fetcher.fetchNewPosts,
    mailer,
    log: logger,
  });
  const settingsService = createSettingsService({
    config,
    db,
    mailer,
    fetcher,
    logger,
    bootHost: config.host,
    bootPort: config.port,
  });
  const app = createApp({
    config,
    db,
    poller,
    mailer,
    settingsService,
    logger,
    redditSource: () => fetcher.source,
  });

  logger.info(
    `Storage: ${config.databasePath} · Email: ${mailer.driver} · Reddit: ${fetcher.source}`,
  );
  if (!config.appPassword && !config.apiToken && !['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    logger.warn(
      'No app password or API token is set. Anyone who can reach this port can use the app and change settings. Set an app password in Settings.',
    );
  }

  let pollTimer;
  let inFlightTick = null;
  let shuttingDown = false;

  app.server.on('error', (error) => {
    logger.error(`HTTP server error: ${error.message}`);
    clearTimeout(pollTimer);
    process.exitCode = 1;
    try {
      mailer.close();
    } catch {}
    try {
      db.close();
    } catch {}
    process.exit(1);
  });

  app.server.listen(config.port, config.host, () => {
    // Emitted regardless of LOG_LEVEL: the menu bar and tray helpers wait for
    // these two lines before reporting the server as healthy.
    logger.always(`Listening on ${config.host}:${config.port}`);
    logger.always(`Local: http://localhost:${config.port}`);
    if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
      for (const addresses of Object.values(os.networkInterfaces())) {
        for (const address of addresses ?? []) {
          if (address.family === 'IPv4' && !address.internal) {
            logger.info(`LAN:   http://${address.address}:${config.port}`);
          }
        }
      }
    }
    if (mailer.driver === 'smtp') {
      mailer
        .verify()
        .then(() => logger.info('SMTP connection verified.'))
        .catch((error) => logger.warn(`SMTP check failed: ${error.message}`));
    }
    schedulePoll(1500);
  });

  function schedulePoll(delayMs) {
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      if (shuttingDown) return;
      inFlightTick = (async () => {
        try {
          await poller.tick();
        } catch (error) {
          logger.error('Scheduled poll failed:', error);
        }
      })();
      await inFlightTick;
      inFlightTick = null;
      if (!shuttingDown) schedulePoll(Math.max(1, config.poll.tickSeconds) * 1000);
    }, delayMs);
  }

  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}; shutting down.`);
    clearTimeout(pollTimer);
    try {
      await app.close();
    } catch (error) {
      logger.warn(`HTTP close failed: ${error.message}`);
    }
    if (inFlightTick) {
      try {
        await inFlightTick;
      } catch (error) {
        logger.warn(`Scheduled poll close failed: ${error.message}`);
      }
    }
    mailer.close();
    db.close();
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(`Reddilert failed to start: ${error.message}`);
  process.exit(1);
});
