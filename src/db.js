import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subreddit TEXT NOT NULL,
  keywords TEXT NOT NULL,
  match_mode TEXT NOT NULL DEFAULT 'any' CHECK (match_mode IN ('any', 'all')),
  email TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  last_checked_at INTEGER,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS seen_posts (
  subscription_id INTEGER NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  permalink TEXT NOT NULL DEFAULT '',
  created_utc INTEGER NOT NULL DEFAULT 0,
  matched INTEGER NOT NULL DEFAULT 0 CHECK (matched IN (0, 1)),
  alerted INTEGER NOT NULL DEFAULT 0 CHECK (alerted IN (0, 1)),
  alert_error TEXT,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (subscription_id, post_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_seen_matches
  ON seen_posts (subscription_id, matched, created_utc DESC);

CREATE INDEX IF NOT EXISTS idx_seen_alerted
  ON seen_posts (subscription_id, alerted);

CREATE INDEX IF NOT EXISTS idx_seen_created
  ON seen_posts (created_utc);

CREATE INDEX IF NOT EXISTS idx_seen_seen_at
  ON seen_posts (seen_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

function parseKeywords(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function mapSubscription(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    subreddit: row.subreddit,
    keywords: parseKeywords(row.keywords),
    matchMode: row.match_mode,
    email: row.email,
    active: Boolean(row.active),
    createdAt: Number(row.created_at),
    lastCheckedAt: row.last_checked_at === null ? null : Number(row.last_checked_at),
    lastError: row.last_error ?? null,
    ...(row.match_count === undefined
      ? {}
      : {
          matchCount: Number(row.match_count),
          alertCount: Number(row.alert_count),
        }),
    ...(row.latest_match_title === undefined
      ? {}
      : {
          latestMatch:
            row.latest_match_title === null
              ? null
              : {
                  title: row.latest_match_title,
                  createdUtc: Number(row.latest_match_at),
                },
        }),
  };
}

function mapMatch(row) {
  return {
    postId: row.post_id,
    title: row.title,
    author: row.author,
    permalink: row.permalink,
    createdUtc: Number(row.created_utc),
    alerted: Boolean(row.alerted),
    alertError: row.alert_error ?? null,
    seenAt: Number(row.seen_at),
  };
}

export function openDb(databasePath) {
  const fileBacked = databasePath !== ':memory:';
  if (fileBacked) {
    fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);

  if (fileBacked) {
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.chmodSync(`${databasePath}${suffix}`, 0o600);
      } catch (error) {
        if (suffix !== '' && error.code === 'ENOENT') continue;
        throw error;
      }
    }
  }

  const statements = {
    insertSubscription: db.prepare(`
      INSERT INTO subscriptions (subreddit, keywords, match_mode, email, active, created_at)
      VALUES (?, ?, ?, ?, 1, ?)
    `),
    getSubscription: db.prepare('SELECT * FROM subscriptions WHERE id = ?'),
    listSubscriptions: db.prepare(`
      SELECT s.*,
        (SELECT COUNT(*) FROM seen_posts p
          WHERE p.subscription_id = s.id AND p.matched = 1) AS match_count,
        (SELECT COUNT(*) FROM seen_posts p
          WHERE p.subscription_id = s.id AND p.alerted = 1) AS alert_count,
        (SELECT p.title FROM seen_posts p
          WHERE p.subscription_id = s.id AND p.matched = 1
          ORDER BY p.created_utc DESC, p.seen_at DESC
          LIMIT 1) AS latest_match_title,
        (SELECT p.created_utc FROM seen_posts p
          WHERE p.subscription_id = s.id AND p.matched = 1
          ORDER BY p.created_utc DESC, p.seen_at DESC
          LIMIT 1) AS latest_match_at
      FROM subscriptions s
      ORDER BY s.id DESC
    `),
    listDueSubscriptions: db.prepare(`
      SELECT * FROM subscriptions
      WHERE active = 1 AND (last_checked_at IS NULL OR last_checked_at <= ?)
      ORDER BY last_checked_at IS NULL DESC, last_checked_at ASC, id ASC
      LIMIT ?
    `),
    countSubscriptions: db.prepare('SELECT COUNT(*) AS count FROM subscriptions'),
    setActive: db.prepare('UPDATE subscriptions SET active = ? WHERE id = ?'),
    deleteSubscription: db.prepare('DELETE FROM subscriptions WHERE id = ?'),
    markChecked: db.prepare(
      'UPDATE subscriptions SET last_checked_at = ?, last_error = ? WHERE id = ?',
    ),
    hasSeen: db.prepare(
      'SELECT 1 AS found FROM seen_posts WHERE subscription_id = ? AND post_id = ?',
    ),
    insertSeen: db.prepare(`
      INSERT OR IGNORE INTO seen_posts
        (subscription_id, post_id, title, author, permalink, created_utc, matched, alerted, seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    `),
    recordAlert: db.prepare(`
      UPDATE seen_posts SET alerted = ?, alert_error = ?
      WHERE subscription_id = ? AND post_id = ?
    `),
    listMatches: db.prepare(`
      SELECT * FROM seen_posts
      WHERE subscription_id = ? AND matched = 1
      ORDER BY created_utc DESC, seen_at DESC
      LIMIT ?
    `),
    pruneSeen: db.prepare(`
      DELETE FROM seen_posts
      WHERE (created_utc > 0 AND created_utc < ?)
         OR (created_utc = 0 AND seen_at < ?)
    `),
    getSetting: db.prepare('SELECT value, updated_at FROM settings WHERE key = ?'),
    setSetting: db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `),
  };

  return {
    close: () => db.close(),

    createSubscription({ subreddit, keywords, matchMode, email, createdAt }) {
      const result = statements.insertSubscription.run(
        subreddit,
        JSON.stringify(keywords),
        matchMode,
        email,
        createdAt,
      );
      return mapSubscription(statements.getSubscription.get(Number(result.lastInsertRowid)));
    },

    getSubscription(id) {
      return mapSubscription(statements.getSubscription.get(id));
    },

    listSubscriptions() {
      return statements.listSubscriptions.all().map(mapSubscription);
    },

    listDueSubscriptions(dueAt, limit = 50) {
      return statements.listDueSubscriptions.all(dueAt, limit).map(mapSubscription);
    },

    countSubscriptions() {
      return Number(statements.countSubscriptions.get().count);
    },

    setActive(id, active) {
      const result = statements.setActive.run(active ? 1 : 0, id);
      return Number(result.changes) > 0;
    },

    deleteSubscription(id) {
      return Number(statements.deleteSubscription.run(id).changes) > 0;
    },

    markChecked(id, { at, error }) {
      statements.markChecked.run(at, error ?? null, id);
    },

    hasSeen(subscriptionId, postId) {
      return Boolean(statements.hasSeen.get(subscriptionId, postId));
    },

    insertSeen({
      subscriptionId,
      postId,
      title,
      author,
      permalink,
      createdUtc,
      matched,
      seenAt,
    }) {
      const result = statements.insertSeen.run(
        subscriptionId,
        postId,
        title,
        author,
        permalink,
        createdUtc,
        matched ? 1 : 0,
        seenAt,
      );
      return Number(result.changes) > 0;
    },

    recordAlert(subscriptionId, postId, alerted, error) {
      statements.recordAlert.run(alerted ? 1 : 0, error ?? null, subscriptionId, postId);
    },

    listMatches(subscriptionId, limit = 50) {
      return statements.listMatches.all(subscriptionId, limit).map(mapMatch);
    },

    pruneSeen(beforeSeconds) {
      return Number(statements.pruneSeen.run(beforeSeconds, beforeSeconds).changes);
    },

    getSetting(key) {
      const row = statements.getSetting.get(key);
      return row ? { value: row.value, updatedAt: Number(row.updated_at) } : null;
    },

    setSetting(key, value, updatedAt) {
      statements.setSetting.run(key, value, updatedAt);
    },
  };
}
