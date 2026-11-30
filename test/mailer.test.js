import assert from 'node:assert/strict';
import test from 'node:test';
import { createMailer } from '../src/mailer.js';

const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

function makeConfig(emailOverrides = {}) {
  return {
    baseUrl: 'http://localhost:3000',
    email: {
      driver: 'smtp',
      from: 'Reddilert <alerts@example.org>',
      smtpHost: 'smtp.example.com',
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: 'smtp-user',
      smtpPass: 'smtp-secret',
      ...emailOverrides,
    },
  };
}

function makeTransport(captured) {
  return {
    sendMail(message) {
      captured.message = message;
      return Promise.resolve({ messageId: 'stub' });
    },
    verify() {
      return Promise.resolve();
    },
    close() {},
  };
}

function makeMailer(emailOverrides, captured) {
  return createMailer(makeConfig(emailOverrides), silentLog, {
    createTransport(options) {
      captured.options = options;
      return makeTransport(captured);
    },
  });
}

test('smtp transport requires STARTTLS when smtpSecure is false', () => {
  const captured = {};
  makeMailer({ smtpPort: 587, smtpSecure: false }, captured);

  assert.equal(captured.options.host, 'smtp.example.com');
  assert.equal(captured.options.port, 587);
  assert.equal(captured.options.secure, false);
  assert.equal(captured.options.requireTLS, true);
});

test('smtp transport uses implicit TLS without requireTLS when smtpSecure is true', () => {
  const captured = {};
  makeMailer({ smtpPort: 465, smtpSecure: true }, captured);

  assert.equal(captured.options.port, 465);
  assert.equal(captured.options.secure, true);
  assert.equal(captured.options.requireTLS, false);
});

test('sendAlert falls back to the constructed reddit URL for unsafe permalinks', async () => {
  const captured = {};
  const mailer = makeMailer({}, captured);
  const expected = 'https://www.reddit.com/r/test/comments/abc123/';

  for (const permalink of ['javascript:alert(1)', 'https://evil.example/x']) {
    await mailer.sendAlert({
      to: 'subscriber@example.org',
      subscription: { subreddit: 'test', keywords: ['keyword'] },
      post: {
        id: 'abc123',
        subreddit: 'test',
        title: 'A matching post',
        author: 'someone',
        permalink,
      },
      matchedKeywords: ['keyword'],
    });

    assert.equal(captured.message.text.includes(expected), true);
    assert.equal(captured.message.text.includes('javascript:'), false);
    assert.equal(captured.message.text.includes('evil.example'), false);
    assert.equal(captured.message.html.includes(expected), true);
    assert.equal(captured.message.html.includes('javascript:'), false);
    assert.equal(captured.message.html.includes('evil.example'), false);
  }

  await mailer.sendAlert({
    to: 'subscriber@example.org',
    subscription: { subreddit: 'other', keywords: ['keyword'] },
    post: {
      id: 'xyz789',
      subreddit: 'other',
      title: 'Another post',
      author: 'someone',
      permalink: 'https://www.reddit.com/r/other/comments/xyz789/slug/',
    },
    matchedKeywords: ['keyword'],
  });

  assert.equal(
    captured.message.text.includes('https://www.reddit.com/r/other/comments/xyz789/slug/'),
    true,
  );
});
