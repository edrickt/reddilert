import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionStore, SESSION_TTL_MS } from '../src/session.js';

test('a session verifies until its ttl expires', () => {
  let clock = 1_800_000_000_000;
  const sessions = createSessionStore({ now: () => clock });
  const token = sessions.create();

  assert.equal(sessions.verify(token), true);

  clock += SESSION_TTL_MS - 1;
  assert.equal(sessions.verify(token), true, 'still valid one millisecond before expiry');

  clock += 1;
  assert.equal(sessions.verify(token), false, 'expired exactly at the ttl');
});

test('tokens are unique and never repeat', () => {
  const sessions = createSessionStore();
  const tokens = new Set(Array.from({ length: 100 }, () => sessions.create()));
  assert.equal(tokens.size, 100);
  assert.ok([...tokens].every((token) => token.length >= 32));
});

test('revoke drops one session and revokeAll drops the rest', () => {
  const sessions = createSessionStore();
  const first = sessions.create();
  const second = sessions.create();

  sessions.revoke(first);
  assert.equal(sessions.verify(first), false);
  assert.equal(sessions.verify(second), true);

  sessions.revokeAll();
  assert.equal(sessions.verify(second), false);
  assert.equal(sessions.size, 0);
});

test('unknown and malformed tokens never verify', () => {
  const sessions = createSessionStore();
  assert.equal(sessions.verify(undefined), false);
  assert.equal(sessions.verify(''), false);
  assert.equal(sessions.verify('not-a-real-token'), false);
  assert.equal(sessions.verify({}), false);
});

test('expired sessions are pruned when a new one is created', () => {
  let clock = 1_800_000_000_000;
  const sessions = createSessionStore({ now: () => clock });

  sessions.create();
  sessions.create();
  assert.equal(sessions.size, 2);

  clock += SESSION_TTL_MS + 1;
  sessions.create();
  assert.equal(sessions.size, 1, 'only the live session survives');
});
