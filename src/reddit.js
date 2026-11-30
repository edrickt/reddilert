import fs from 'node:fs/promises';
import path from 'node:path';

const SUBREDDIT_PATTERN = /^[A-Za-z0-9_]{2,21}$/;
const DEFAULT_MIN_INTERVAL_MS = { public: 6000, oauth: 1000, arctic: 5000, fixture: 0 };
const ARCTIC_BASE = 'https://arctic-shift.photon-reddit.com';
const ARCTIC_FIELDS = 'id,title,selftext,author,created_utc,subreddit';
const REMOVED_SENTINELS = new Set(['[removed]', '[deleted]']);

export class RedditError extends Error {
  constructor(message, { status = null, retryAfter = null } = {}) {
    super(message);
    this.name = 'RedditError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function normalizePost(data) {
  const createdUtc = Number(data.created_utc);
  return {
    id: String(data.id),
    title: typeof data.title === 'string' ? data.title : '',
    selftext: typeof data.selftext === 'string' ? data.selftext : '',
    author: typeof data.author === 'string' ? data.author : '[deleted]',
    permalink: typeof data.permalink === 'string' ? data.permalink : '',
    createdUtc: Number.isFinite(createdUtc) ? createdUtc : 0,
    subreddit: typeof data.subreddit === 'string' ? data.subreddit : '',
  };
}

function isRemovedPost(data) {
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const selftext = typeof data.selftext === 'string' ? data.selftext.trim() : '';
  return REMOVED_SENTINELS.has(title) || REMOVED_SENTINELS.has(selftext);
}

function parseRetryAfterSeconds(value, nowMs) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds : null;
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isNaN(timestamp)) {
    return Math.max(0, Math.ceil((timestamp - nowMs) / 1000));
  }
  return null;
}

function dedupeAndSort(posts) {
  const seen = new Set();
  return posts
    .filter((post) => {
      if (!post.id || seen.has(post.id)) return false;
      seen.add(post.id);
      return true;
    })
    .sort((a, b) => b.createdUtc - a.createdUtc);
}

function parseListing(payload) {
  const children = payload?.data?.children;
  if (!Array.isArray(children)) {
    throw new RedditError('Reddit returned an unexpected response. The endpoint may be blocked.');
  }
  return dedupeAndSort(
    children
      .map((child) => child?.data)
      .filter((data) => data && data.id)
      .map(normalizePost),
  );
}

function httpError(status, body, retryAfter, apiName = 'Reddit') {
  if (apiName === 'Reddit') {
    if (status === 401) {
      return new RedditError(
        'Reddit rejected the credentials (HTTP 401). Check the client ID/secret.',
        { status },
      );
    }
    if (status === 403) {
      return new RedditError(
        'Reddit refused the request (HTTP 403). Anonymous access is blocked from this network; set REDDIT_SOURCE=arctic or configure OAuth credentials.',
        { status },
      );
    }
    if (status === 404) {
      return new RedditError('Subreddit not found, private, or banned (HTTP 404).', { status });
    }
    if (status === 429) {
      return new RedditError(
        `Reddit rate-limited the request (HTTP 429).${retryAfter ? ` Retry after ${retryAfter}s.` : ''} Set REDDIT_SOURCE=arctic as a fallback.`,
        { status, retryAfter },
      );
    }
  }

  let detail = '';
  try {
    const parsed = JSON.parse(body);
    detail = String(parsed?.error ?? parsed?.message ?? '');
  } catch {
    detail = String(body ?? '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180);
  }
  if (status === 429) {
    return new RedditError(
      `${apiName} rate-limited the request (HTTP 429).${retryAfter ? ` Retry after ${retryAfter}s.` : ''}`,
      { status, retryAfter },
    );
  }
  return new RedditError(
    `${apiName} request failed (HTTP ${status})${detail ? `: ${detail}` : '.'}`,
    { status },
  );
}

export function createRedditFetcher(config, log, { now = Date.now } = {}) {
  const reddit = config.reddit;
  const source =
    reddit.source === 'auto'
      ? reddit.clientId && reddit.clientSecret
        ? 'oauth'
        : 'arctic'
      : reddit.source;
  const minIntervalMs = reddit.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS[source];

  let lastRequestAt = 0;
  let blockedUntil = 0;
  let requestChain = Promise.resolve();
  let accessToken = null;
  let accessTokenExpiresAt = 0;
  let tokenPromise = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function ensureNotBlocked(apiName) {
    const remainingMs = blockedUntil - now();
    if (remainingMs <= 0) return;
    const retryAfter = Math.max(1, Math.ceil(remainingMs / 1000));
    throw new RedditError(`${apiName} is rate-limited; retry after ${retryAfter}s.`, {
      status: 429,
      retryAfter,
    });
  }

  function retryAfterSecondsFor(headers) {
    const retryAfter = parseRetryAfterSeconds(headers.get('retry-after'), now());
    if (retryAfter !== null) return retryAfter;
    const reset = Number(headers.get('x-ratelimit-reset'));
    if (Number.isFinite(reset) && reset > 0) return reset;
    return 60;
  }

  function rateLimited(operation, apiName = 'Reddit') {
    const result = requestChain.then(async () => {
      ensureNotBlocked(apiName);
      const wait = lastRequestAt + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      try {
        return await operation();
      } finally {
        lastRequestAt = now();
      }
    });
    requestChain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function fetchText(url, options = {}, apiName = 'Reddit') {
    let response;
    try {
      response = await fetch(url, {
        method: options.method ?? 'GET',
        headers: { 'User-Agent': reddit.userAgent, ...options.headers },
        body: options.body,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new RedditError(`${apiName} request timed out after 15 seconds.`);
      }
      throw new RedditError(`Could not reach ${apiName}: ${error?.message ?? error}`);
    }

    let body;
    try {
      body = await response.text();
    } catch (error) {
      throw new RedditError(
        `${apiName} response could not be read: ${error?.message ?? error}`,
      );
    }
    if (!response.ok) {
      if (response.status === 429) {
        const retryAfter = retryAfterSecondsFor(response.headers);
        blockedUntil = Math.max(blockedUntil, now() + retryAfter * 1000);
        throw httpError(response.status, body, retryAfter, apiName);
      }
      const retryAfter = Number(response.headers.get('retry-after')) || null;
      throw httpError(response.status, body, retryAfter, apiName);
    }
    const remaining = response.headers.get('x-ratelimit-remaining');
    const reset = Number(response.headers.get('x-ratelimit-reset'));
    if (remaining === '0' && Number.isFinite(reset) && reset > 0) {
      blockedUntil = Math.max(blockedUntil, now() + reset * 1000);
    }
    return body;
  }

  function parseJson(body, context, apiName = 'Reddit') {
    try {
      return JSON.parse(body);
    } catch {
      throw new RedditError(`${apiName} returned invalid JSON for ${context}.`);
    }
  }

  async function getAccessToken() {
    if (accessToken && Date.now() < accessTokenExpiresAt - 60_000) return accessToken;
    if (tokenPromise) return tokenPromise;

    tokenPromise = (async () => {
      const body = new URLSearchParams({ grant_type: 'client_credentials' });
      const basic = Buffer.from(`${reddit.clientId}:${reddit.clientSecret}`).toString('base64');
      const text = await rateLimited(() =>
        fetchText('https://www.reddit.com/api/v1/access_token', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body,
        }),
      );
      const payload = parseJson(text, 'the OAuth token');
      if (!payload.access_token) {
        throw new RedditError(
          `Reddit OAuth failed: ${payload.error ?? 'no access token returned'}.`,
        );
      }
      accessToken = payload.access_token;
      accessTokenExpiresAt = Date.now() + Number(payload.expires_in || 3600) * 1000;
      log.info('Reddit OAuth token acquired.');
      return accessToken;
    })().finally(() => {
      tokenPromise = null;
    });

    return tokenPromise;
  }

  async function fetchPublic(subreddit) {
    const url = `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/new.json?limit=100&raw_json=1`;
    const body = await rateLimited(() => fetchText(url));
    return parseListing(parseJson(body, `r/${subreddit}`));
  }

  async function fetchOauth(subreddit, allowRetry = true) {
    const token = await getAccessToken();
    const url = `https://oauth.reddit.com/r/${encodeURIComponent(subreddit)}/new?limit=100&raw_json=1`;
    try {
      const body = await rateLimited(() =>
        fetchText(url, { headers: { Authorization: `Bearer ${token}` } }),
      );
      return parseListing(parseJson(body, `r/${subreddit}`));
    } catch (error) {
      if (allowRetry && error instanceof RedditError && error.status === 401) {
        accessToken = null;
        accessTokenExpiresAt = 0;
        return fetchOauth(subreddit, false);
      }
      throw error;
    }
  }

  async function fetchArctic(subreddit) {
    const params = new URLSearchParams({
      subreddit,
      limit: '100',
      sort: 'desc',
      fields: ARCTIC_FIELDS,
    });
    const body = await rateLimited(
      () => fetchText(`${ARCTIC_BASE}/api/posts/search?${params}`, {}, 'Arctic Shift'),
      'Arctic Shift',
    );
    const payload = parseJson(body, `r/${subreddit} from Arctic Shift`, 'Arctic Shift');
    if (!Array.isArray(payload?.data)) {
      throw new RedditError('Arctic Shift returned an unexpected response.');
    }
    const posts = payload.data
      .filter((item) => item && item.id && !isRemovedPost(item))
      .map((item) =>
        normalizePost({
          ...item,
          permalink: `/r/${subreddit}/comments/${item.id}/`,
        }),
      );
    return dedupeAndSort(posts);
  }

  async function fetchFixture(subreddit) {
    const file = path.resolve(reddit.fixtureDir, `${subreddit.toLowerCase()}.json`);
    let body;
    try {
      body = await fs.readFile(file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        throw new RedditError(`No fixture found for r/${subreddit} at ${file}.`);
      }
      throw new RedditError(`Could not read fixture ${file}: ${error?.message ?? error}`);
    }

    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new RedditError(`Fixture ${file} is not valid JSON.`);
    }

    const items = Array.isArray(payload)
      ? payload
      : (payload?.data?.children ?? payload?.posts);
    if (!Array.isArray(items)) {
      throw new RedditError(`Fixture ${file} must be a Reddit listing or an array of posts.`);
    }
    const posts = dedupeAndSort(
      items
        .map((item) => item?.data ?? item)
        .filter((item) => item && item.id)
        .map(normalizePost),
    );
    const newestCreatedUtc = posts[0]?.createdUtc ?? 0;
    if (newestCreatedUtc > 0) {
      const shiftSeconds = Math.floor(now() / 1000) - newestCreatedUtc;
      for (const post of posts) {
        if (post.createdUtc !== 0) post.createdUtc += shiftSeconds;
      }
    }
    return posts;
  }

  return {
    source,
    minIntervalMs,
    async fetchNewPosts(subreddit) {
      if (!SUBREDDIT_PATTERN.test(subreddit)) {
        throw new RedditError(`Invalid subreddit name "${subreddit}".`);
      }
      if (source === 'fixture') return fetchFixture(subreddit);
      if (source === 'oauth') return fetchOauth(subreddit);
      if (source === 'arctic') return fetchArctic(subreddit);
      return fetchPublic(subreddit);
    },
  };
}

export function createRedditFetcherManager(config, log) {
  let current = createRedditFetcher(config, log);

  return {
    get source() {
      return current.source;
    },
    get minIntervalMs() {
      return current.minIntervalMs;
    },
    fetchNewPosts(subreddit) {
      return current.fetchNewPosts(subreddit);
    },
    replace() {
      current = createRedditFetcher(config, log);
      return current;
    },
  };
}
