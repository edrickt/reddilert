import { timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeKeywords } from './match.js';
import { createSessionStore, SESSION_COOKIE } from './session.js';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_FILES = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/index.html': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['public/styles.css', 'text/css; charset=utf-8'],
};
const MAX_SUBSCRIPTIONS = 50;
const MAX_BODY_BYTES = 32 * 1024;
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;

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

export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  const family = isIP(address);
  if (family === 4) return address.startsWith('127.');
  if (family === 6) {
    const normalized = address.toLowerCase();
    return normalized === '::1' || normalized.startsWith('::ffff:127.');
  }
  return false;
}

function parseCookies(header) {
  const cookies = new Map();
  if (typeof header !== 'string') return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    const value = part.slice(index + 1).trim();
    cookies.set(name, value.replace(/^"(.*)"$/, '$1'));
  }
  return cookies;
}

function sessionToken(req) {
  return parseCookies(req.headers.cookie).get(SESSION_COOKIE) ?? '';
}

function sessionCookie(value, { maxAgeSeconds, secure }) {
  const parts = [
    `${SESSION_COOKIE}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function baseUrlIsSecure(baseUrl) {
  try {
    return new URL(baseUrl).protocol === 'https:';
  } catch {
    return false;
  }
}

function isAuthorized(req, config, sessions) {
  if (!config.appPassword && !config.apiToken) {
    return isLoopbackAddress(req.socket?.remoteAddress);
  }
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
  // The browser signs in through the app's own form, which sets this cookie.
  return Boolean(config.appPassword) && sessions.verify(sessionToken(req));
}

function validateRequestOrigin(req, config) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw new HttpError(403, 'Cross-site requests are not allowed.');
  }
  const origin = req.headers.origin;
  if (origin === undefined) return;
  let originHost;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    throw new HttpError(403, 'Cross-site requests are not allowed.');
  }
  if (!originHost) throw new HttpError(403, 'Cross-site requests are not allowed.');

  // Accept the request's own Host and the configured Base URL. A reverse proxy
  // that does not preserve the upstream Host header makes the two differ for a
  // legitimate same-origin request, which would otherwise 403 every write.
  const accepted = new Set([String(req.headers.host ?? '').toLowerCase()]);
  try {
    accepted.add(new URL(config.baseUrl).host.toLowerCase());
  } catch {
    // assertValidConfig already rejects an unparsable Base URL.
  }
  if (!accepted.has(originHost)) {
    throw new HttpError(403, 'Cross-site requests are not allowed.');
  }
}

function parseHostHeader(value) {
  if (typeof value !== 'string') return null;
  const header = value.trim();
  if (!header) return null;
  if (header === '::1') return '::1';
  let match = /^\[([^\]]+)\](?::(\d+))?$/.exec(header);
  if (match) {
    if (!match[1].includes(':')) return null;
  } else {
    match = /^([^:]+)(?::(\d+))?$/.exec(header);
    if (!match) return null;
  }
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (port < 1 || port > 65535) return null;
  }
  return match[1].toLowerCase();
}

function baseUrlHostname(baseUrl) {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1)
      : hostname;
  } catch {
    return null;
  }
}

function validateHostHeader(req, allowedHostname) {
  const hostname = parseHostHeader(req.headers.host);
  const allowed =
    hostname === 'localhost' ||
    hostname === '::1' ||
    (isIP(hostname) === 4 && hostname.startsWith('127.')) ||
    (allowedHostname !== null && hostname === allowedHostname);
  if (!allowed) throw new HttpError(403, 'Invalid Host header.');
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

export function createApp({
  config,
  db,
  poller,
  mailer,
  settingsService,
  logger,
  redditSource,
  sessions = createSessionStore(),
}) {
  const TEST_EMAIL_COOLDOWN_MS = 5_000;
  let lastTestEmailAt = 0;
  const loginFailures = new Map();

  function loginKey(req) {
    return String(req.socket?.remoteAddress ?? 'unknown');
  }

  function loginRetryAfter(key) {
    const entry = loginFailures.get(key);
    if (!entry) return null;
    const current = Date.now();
    if (entry.resetAt <= current) {
      loginFailures.delete(key);
      return null;
    }
    if (entry.count < LOGIN_MAX_FAILURES) return null;
    return Math.max(1, Math.ceil((entry.resetAt - current) / 1000));
  }

  function recordLoginFailure(key) {
    const current = Date.now();
    const entry = loginFailures.get(key);
    if (!entry || entry.resetAt <= current) {
      loginFailures.set(key, { count: 1, resetAt: current + LOGIN_WINDOW_MS });
      return;
    }
    entry.count += 1;
  }

  function reserveTestEmailSlot() {
    const now = Date.now();
    if (now - lastTestEmailAt < TEST_EMAIL_COOLDOWN_MS) {
      throw new HttpError(429, 'Wait a few seconds before sending another test email.');
    }
    lastTestEmailAt = now;
  }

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
        // Changing the password invalidates every browser session, including
        // this one, so the operator must sign in again with the new password.
        if (result.changed?.appPassword) sessions.revokeAll();
        sendJson(res, 200, result);
      } catch (error) {
        throw new HttpError(400, error.message);
      }
      return;
    }

    if (pathname === '/api/settings/test-email' && req.method === 'POST') {
      const body = await readJson(req);
      const to = cleanEmail(body.to);
      reserveTestEmailSlot();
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
      reserveTestEmailSlot();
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

    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { error: 'Bad request.' });
      return;
    }

    try {
      const authorized = isAuthorized(req, config, sessions);

      // Credentials and Base URL can change at runtime through the settings
      // service, which mutates `config` in place. Read them per request: a
      // snapshot here would leave the loopback-trust branch below gated on
      // stale values (a cleared password would silently disable the Host
      // allowlist until restart).
      if (!config.appPassword && !config.apiToken) {
        if (!authorized) {
          sendJson(res, 401, { error: 'Authentication required.' });
          return;
        }
        validateHostHeader(req, baseUrlHostname(config.baseUrl));
      }

      if (url.pathname === '/healthz') {
        sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
        return;
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      // The sign-in endpoints and the static shell are reachable without a
      // session; otherwise the login screen could not render. None of them
      // expose stored data.
      if (url.pathname === '/api/session' && req.method === 'GET') {
        sendJson(res, 200, {
          passwordRequired: Boolean(config.appPassword),
          authenticated: authorized,
        });
        return;
      }

      if (url.pathname === '/api/login' && req.method === 'POST') {
        validateRequestOrigin(req, config);
        if (!config.appPassword) {
          throw new HttpError(
            400,
            'No app password is set yet. Set one on the host machine, then sign in.',
          );
        }
        const key = loginKey(req);
        const retryAfter = loginRetryAfter(key);
        if (retryAfter !== null) {
          res.setHeader('Retry-After', String(retryAfter));
          throw new HttpError(
            429,
            `Too many sign-in attempts. Try again in ${retryAfter} seconds.`,
          );
        }
        const body = await readJson(req);
        const password = typeof body.password === 'string' ? body.password : '';
        if (!safeEqual(password, config.appPassword)) {
          recordLoginFailure(key);
          throw new HttpError(401, 'That password is not correct.');
        }
        loginFailures.delete(key);
        res.setHeader(
          'Set-Cookie',
          sessionCookie(sessions.create(), {
            maxAgeSeconds: Math.round(sessions.ttlMs / 1000),
            secure: baseUrlIsSecure(config.baseUrl),
          }),
        );
        sendJson(res, 200, { ok: true });
        return;
      }

      if (url.pathname === '/api/logout' && req.method === 'POST') {
        validateRequestOrigin(req, config);
        sessions.revoke(sessionToken(req));
        res.setHeader(
          'Set-Cookie',
          sessionCookie('', { maxAgeSeconds: 0, secure: baseUrlIsSecure(config.baseUrl) }),
        );
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'GET' && (await servePublicFile(res, url.pathname))) return;

      if (!authorized) {
        // Deliberately no WWW-Authenticate header: a Basic challenge would
        // replace the app's own login screen with the browser dialog.
        sendJson(res, 401, { error: 'Authentication required.' });
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        validateRequestOrigin(req, config);
        await handleApi(req, res, url);
        return;
      }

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
