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

test('matching normalizes Unicode composition in both directions', () => {
  const composed = 'caf\u00e9';
  const decomposed = 'cafe\u0301';
  assert.equal(matchesKeywords(`a ${decomposed} visit`, [composed]), true);
  assert.equal(matchesKeywords(`a ${composed} visit`, [decomposed]), true);
  assert.deepEqual(matchingKeywords(`a ${decomposed} visit`, [composed]), [composed]);
});

test('normalizeKeywords deduplicates composed and decomposed spellings', () => {
  const composed = 'caf\u00e9';
  const decomposed = 'cafe\u0301';
  assert.deepEqual(normalizeKeywords([composed, decomposed]), [composed]);
  assert.deepEqual(normalizeKeywords([decomposed, composed]), [decomposed]);
});

test('lookalike letters are not treated as equivalent', () => {
  assert.equal(matchesKeywords('\u0131stanbul', ['istanbul']), false);
  assert.equal(matchesKeywords('istanbul', ['\u0131stanbul']), false);
});

test('multi-word keywords match as literal phrases', () => {
  assert.equal(matchesKeywords('A guide to big data pipelines', ['big data']), true);
  assert.equal(matchesKeywords('Big, mostly data-related thoughts', ['big data']), false);
});
