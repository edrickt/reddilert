import { randomBytes } from 'node:crypto';

export const SESSION_COOKIE = 'reddilert_session';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * In-memory browser sessions. Tokens live only in this process, so a restart
 * signs every device out and a logout can really revoke a token. The store keeps
 * no secrets at rest: a token is 32 random bytes and carries no user data.
 */
export function createSessionStore({ now = Date.now, ttlMs = SESSION_TTL_MS } = {}) {
  const expiresAt = new Map();

  function prune() {
    const current = now();
    for (const [token, expiry] of expiresAt) {
      if (expiry <= current) expiresAt.delete(token);
    }
  }

  return {
    ttlMs,
    create() {
      prune();
      const token = randomBytes(32).toString('base64url');
      expiresAt.set(token, now() + ttlMs);
      return token;
    },
    verify(token) {
      if (typeof token !== 'string' || token.length === 0) return false;
      const expiry = expiresAt.get(token);
      if (expiry === undefined) return false;
      if (expiry <= now()) {
        expiresAt.delete(token);
        return false;
      }
      return true;
    },
    revoke(token) {
      if (typeof token === 'string' && token.length > 0) expiresAt.delete(token);
    },
    revokeAll() {
      expiresAt.clear();
    },
    get size() {
      return expiresAt.size;
    },
  };
}
