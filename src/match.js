export const MAX_KEYWORDS = 20;
export const MAX_KEYWORD_LENGTH = 64;

/**
 * Accepts an array of strings or one comma-separated string. Keywords are
 * matched literally (case-insensitive substring), so punctuation is allowed.
 */
export function normalizeKeywords(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(',');
  const keywords = [];
  const seen = new Set();

  for (const item of raw) {
    const keyword = String(item ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    if (!keyword) continue;
    if (keyword.length > MAX_KEYWORD_LENGTH) {
      throw new Error(`Each keyword must be at most ${MAX_KEYWORD_LENGTH} characters.`);
    }
    const key = keyword.normalize('NFC').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    keywords.push(keyword);
  }

  if (keywords.length === 0) throw new Error('Add at least one keyword.');
  if (keywords.length > MAX_KEYWORDS) {
    throw new Error(`Use at most ${MAX_KEYWORDS} keywords per alert.`);
  }
  return keywords;
}

export function matchingKeywords(text, keywords) {
  const haystack = String(text ?? '').normalize('NFC').toLowerCase();
  return keywords.filter((keyword) => haystack.includes(keyword.normalize('NFC').toLowerCase()));
}

export function matchesKeywords(text, keywords, mode = 'any') {
  const matched = matchingKeywords(text, keywords);
  if (mode === 'all') return matched.length === keywords.length && keywords.length > 0;
  return matched.length > 0;
}
