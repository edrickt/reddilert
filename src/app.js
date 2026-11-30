import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeKeywords } from './match.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_FILES = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/index.html': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['public/styles.css', 'text/css; charset=utf-8'],
};
const MAX_SUBSCRIPTIONS = 50;
const MAX_BODY_BYTES = 32 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function isAuthorized(req, config) {
  if (!config.appPassword && !config.apiToken) return true;
  const header = req.headers.authorization ?? '';
  if (config.apiToken && header.startsWith('Bearer ')) {
    return safeEqual(header.slice(7).trim(), config.apiToken);
  }
  if (config.appPassword && header.startsWith('Basic ')) {
    let decoded;
    try {
      decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
    } catch {
      return false;
    }
    const separator = decoded.indexOf(':');
    const password = separator === -1 ? decoded : decoded.slice(separator + 1);
    return safeEqual(password, config.appPassword);
  }
  return false;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJson(req) {
  const contentType = (req.headers['content-type'] ?? '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new HttpError(415, 'Send JSON with Content-Type: application/json.');
  }

  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  if (size === 0) return {};

  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return parsed;
}

function cleanSubreddit(value) {
  let name = String(value ?? '').trim();
  name = name.replace(/^https?:\/\/(?:www\.)?reddit\.com\//i, '');
  name = name.replace(/^\/?r\//i, '');
  name = name.split(/[/?#]/)[0].trim();
  if (!/^[A-Za-z0-9_]{2,21}$/.test(name)) {
    throw new HttpError(
      400,
      'Enter a subreddit name like "programming" (2–21 letters, numbers, or underscores).',
    );
  }
  return name;
}

function cleanEmail(value) {
  const email = String(value ?? '').trim();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Enter a valid recipient email address.');
  }
  return email;
}

function parseLimit(value, fallback = 50) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, 200);
}

async function servePublicFile(res, pathname) {
  const definition = PUBLIC_FILES[pathname];
  if (!definition) return false;
  const [relativePath, contentType] = definition;
  let body;
  try {
    body = await fs.readFile(path.join(PROJECT_ROOT, relativePath));
  } catch (error) {
    throw new HttpError(500, `Could not read ${relativePath}: ${error.message}`);
  }
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
  });
  res.end(body);
  return true;
}

export function createApp({ config, db, poller, mailer, settingsService, logger, redditSource }) {
  async function handleApi(req, res, url) {
    const { pathname } = url;

    if (pathname === '/api/state' && req.method === 'GET') {
      sendJson(res, 200, {
        subscriptions: db.listSubscriptions(),
        runtime: {
          emailDriver: mailer.driver,
          redditSource: typeof redditSource === 'function' ? redditSource() : redditSource,
          baseUrl: config.baseUrl,
          pollIntervalSeconds: config.poll.intervalSeconds,
          tickSeconds: config.poll.tickSeconds,
          maxEmailsPerTick: config.poll.maxEmailsPerTick,
        },
      });
      return;
    }

    if (pathname === '/api/settings' && req.method === 'GET') {
      if (!settingsService) throw new HttpError(503, 'Settings are not available.');
      sendJson(res, 200, { settings: settingsService.get() });
      return;
    }

    if (pathname === '/api/settings' && req.method === 'PUT') {
      if (!settingsService) throw new HttpError(503, 'Settings are not available.');
      const body = await readJson(req);
      try {
        const result = settingsService.update(body);
        sendJson(res, 200, result);
      } catch (error) {
        throw new HttpError(400, error.message);
      }
      return;
    }

    if (pathname === '/api/settings/test-email' && req.method === 'POST') {
      const body = await readJson(req);
      const to = cleanEmail(body.to);
      try {
        await mailer.sendTest({ to });
      } catch (error) {
        throw new HttpError(502, `Could not send test email: ${error.message}`);
      }
      sendJson(res, 200, { ok: true, driver: mailer.driver });
      return;
    }

    if (pathname === '/api/subscriptions' && req.method === 'POST') {
      const body = await readJson(req);
      const subreddit = cleanSubreddit(body.subreddit);
      const email = cleanEmail(body.email);
      let keywords;
      try {
        keywords = normalizeKeywords(body.keywords);
      } catch (error) {
        throw new HttpError(400, error.message);
      }
      const matchMode = body.matchMode ?? 'any';
      if (!['any', 'all'].includes(matchMode)) {
        throw new HttpError(400, 'matchMode must be "any" or "all".');
      }
      if (db.countSubscriptions() >= MAX_SUBSCRIPTIONS) {
        throw new HttpError(409, `You can create at most ${MAX_SUBSCRIPTIONS} alerts.`);
      }

      const subscription = db.createSubscription({
        subreddit,
        keywords,
        matchMode,
        email,
        createdAt: Math.floor(Date.now() / 1000),
      });
      sendJson(res, 201, { subscription });
      return;
    }

    const route = pathname.match(/^\/api\/subscriptions\/(\d+)(?:\/(matches|check|test-email))?$/);
    if (!route) {
      sendJson(res, 404, { error: 'Not found.' });
      return;
    }

    const id = Number(route[1]);
    const action = route[2];
    const subscription = db.getSubscription(id);

    if (!action && req.method === 'PATCH') {
      if (!subscription) throw new HttpError(404, 'Alert not found.');
      const body = await readJson(req);
      if (typeof body.active !== 'boolean') {
        throw new HttpError(400, 'active must be true or false.');
      }
      db.setActive(id, body.active);
      sendJson(res, 200, { subscription: db.getSubscription(id) });
      return;
    }

    if (!action && req.method === 'DELETE') {
      if (!subscription) throw new HttpError(404, 'Alert not found.');
      db.deleteSubscription(id);
      res.writeHead(204);
      res.end();
      return;
    }

    if (action === 'matches' && req.method === 'GET') {
      if (!subscription) throw new HttpError(404, 'Alert not found.');
      const matches = db.listMatches(id, parseLimit(url.searchParams.get('limit')));
      sendJson(res, 200, { matches });
      return;
    }

    if (action === 'check' && req.method === 'POST') {
      if (!subscription) throw new HttpError(404, 'Alert not found.');
      if (!subscription.active) {
        throw new HttpError(409, 'Resume this alert before checking it.');
      }
      const result = await poller.checkSubscription(id);
      if (!result) throw new HttpError(404, 'Alert not found.');
      sendJson(res, 200, { result });
      return;
    }

    if (action === 'test-email' && req.method === 'POST') {
      if (!subscription) throw new HttpError(404, 'Alert not found.');
      try {
        await mailer.sendTest({ to: subscription.email, subscription });
      } catch (error) {
        throw new HttpError(502, `Could not send test email: ${error.message}`);
      }
      sendJson(res, 200, { ok: true, driver: mailer.driver });
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:",
    );

    const url = new URL(req.url ?? '/', 'http://localhost');

    try {
      if (url.pathname === '/healthz') {
        sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
        return;
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (!isAuthorized(req, config)) {
        if (config.appPassword) res.setHeader('WWW-Authenticate', 'Basic realm="Reddilert"');
        sendJson(res, 401, { error: 'Authentication required.' });
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
        return;
      }

      if (req.method === 'GET' && (await servePublicFile(res, url.pathname))) return;
      sendText(res, 404, 'Not found.');
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message });
        return;
      }
      logger.error(`${req.method} ${url.pathname} failed:`, error);
      sendJson(res, 500, { error: 'Internal server error.' });
    }
  });

  return {
    server,
    close() {
      if (!server.listening) return Promise.resolve();
      return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
