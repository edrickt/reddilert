import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDb } from '../src/db.js';

function seen(post) {
  return {
    author: 'someone',
    permalink: `/r/test/comments/${post.postId}/post/`,
    seenAt: post.createdUtc,
    matched: true,
    ...post,
  };
}

test('listSubscriptions exposes the newest matched post', () => {
  const db = openDb(':memory:');
  try {
    const subscription = db.createSubscription({
      subreddit: 'programming',
      keywords: ['rust'],
      matchMode: 'any',
      email: 'me@example.com',
      createdAt: 100,
    });

    db.insertSeen(
      seen({
        subscriptionId: subscription.id,
        postId: 'old',
        title: 'Old match',
        createdUtc: 200,
      }),
    );
    db.insertSeen(
      seen({
        subscriptionId: subscription.id,
        postId: 'new',
        title: 'Newest match',
        createdUtc: 400,
      }),
    );
    db.insertSeen({
      subscriptionId: subscription.id,
      postId: 'unmatched',
      title: 'Newer unmatched post',
      author: 'someone',
      permalink: '/r/test/comments/unmatched/post/',
      createdUtc: 600,
      matched: false,
      seenAt: 600,
    });

    const [listed] = db.listSubscriptions();
    assert.equal(listed.matchCount, 2);
    assert.deepEqual(listed.latestMatch, { title: 'Newest match', createdUtc: 400 });
  } finally {
    db.close();
  }
});

test('listSubscriptions returns no latest match for a new alert', () => {
  const db = openDb(':memory:');
  try {
    db.createSubscription({
      subreddit: 'programming',
      keywords: ['rust'],
      matchMode: 'any',
      email: 'me@example.com',
      createdAt: 100,
    });

    const [listed] = db.listSubscriptions();
    assert.equal(listed.latestMatch, null);
  } finally {
    db.close();
  }
});

test(
  'file-backed databases and their directories are private',
  { skip: process.platform === 'win32' },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reddilert-db-test-'));
    const dir = path.join(root, 'data');
    const file = path.join(dir, 'reddilert.db');
    let db;
    try {
      db = openDb(file);

      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${file}${suffix}`;
        if (fs.existsSync(sidecar)) {
          assert.equal(fs.statSync(sidecar).mode & 0o777, 0o600, sidecar);
        }
      }
    } finally {
      db?.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(':memory: databases still open', () => {
  const db = openDb(':memory:');
  try {
    assert.equal(db.countSubscriptions(), 0);
  } finally {
    db.close();
  }
});
