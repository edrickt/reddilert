import assert from 'node:assert/strict';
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
