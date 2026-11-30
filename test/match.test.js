import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesKeywords, matchingKeywords, normalizeKeywords } from '../src/match.js';

test('normalizeKeywords trims, deduplicates, and accepts comma-separated input', () => {
  assert.deepEqual(normalizeKeywords(' Rust, self-hosted ,RUST, big data '), [
    'Rust',
    'self-hosted',
    'big data',
  ]);
  assert.deepEqual(normalizeKeywords(['homelab', '  ']), ['homelab']);
});

test('normalizeKeywords rejects empty and oversized lists', () => {
  assert.throws(() => normalizeKeywords(' , '), /at least one keyword/);
  assert.throws(() => normalizeKeywords([]), /at least one keyword/);
  const tooMany = Array.from({ length: 21 }, (_, index) => `keyword${index}`);
  assert.throws(() => normalizeKeywords(tooMany), /at most 20 keywords/);
  assert.throws(() => normalizeKeywords(['x'.repeat(65)]), /at most 64 characters/);
});

test('matching is case-insensitive substring matching over title and body text', () => {
  const text = 'Ask: is Rust still worth it?\nI use it for homelab CLI tools.';
  assert.deepEqual(matchingKeywords(text, ['rust', 'CLI', 'missing']), ['rust', 'CLI']);
  assert.equal(matchesKeywords(text, ['rust', 'cli'], 'all'), true);
  assert.equal(matchesKeywords(text, ['rust', 'missing'], 'all'), false);
  assert.equal(matchesKeywords(text, ['rust', 'missing'], 'any'), true);
  assert.equal(matchesKeywords(text, ['missing'], 'any'), false);
});

test('multi-word keywords match as literal phrases', () => {
  assert.equal(matchesKeywords('A guide to big data pipelines', ['big data']), true);
  assert.equal(matchesKeywords('Big, mostly data-related thoughts', ['big data']), false);
});
