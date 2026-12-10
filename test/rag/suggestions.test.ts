import { describe, expect, it } from 'vitest';
import {
  languageName,
  normalizeSuggestions,
  parseScopeId,
  requestLanguage,
  scopeId,
  suggestionScope,
} from '../../src/server/rag/suggestions.js';

describe('chat suggestions helpers', () => {
  it('scopes a batch by the sorted libraries and the language, stored as an id', () => {
    expect(suggestionScope([3, 1, 2], 'DE')).toEqual({ libraries: [1, 2, 3], lang: 'de' });
    expect(scopeId(suggestionScope(null, 'en'))).toBe('all:en');
    expect(scopeId(suggestionScope([3, 1, 2], 'de'))).toBe('1,2,3:de');
    expect(scopeId(suggestionScope([], 'de'))).toBe('none:de');
    for (const id of ['all:en', '1,2,3:de', 'none:fr']) expect(scopeId(parseScopeId(id)!)).toBe(id);
    for (const id of ['', 'all', 'x:en', '1,:de', 'all:eng']) expect(parseScopeId(id)).toBeNull();
  });

  it('names the language for the prompt', () => {
    expect(languageName('de')).toBe('German');
    expect(languageName('fr')).toBe('French');
    expect(languageName('qq')).toContain('"qq"');
  });

  it('takes ?lang=, else the preferred language of Accept-Language, else English', () => {
    expect(requestLanguage('FR', 'de-DE')).toBe('fr');
    expect(requestLanguage(undefined, 'de-DE,de;q=0.9,en;q=0.8')).toBe('de');
    // by weight, not by position; "*" is no language
    expect(requestLanguage(undefined, 'en;q=0.5, fr')).toBe('fr');
    expect(requestLanguage(undefined, '*, fr;q=0.5')).toBe('fr');
    // the preferred language has no two-letter code: English, not the next one
    expect(requestLanguage(undefined, 'fil, de;q=0.8')).toBe('en');
    expect(requestLanguage(undefined, 'de;q=0')).toBe('en');
    expect(requestLanguage(undefined, '')).toBe('en');
    expect(requestLanguage(undefined, undefined)).toBe('en');
  });

  it('cleans what the AI returned', () => {
    expect(
      normalizeSuggestions({
        suggestions: [
          { text: '  "What did I pay?"  ', category: 'document' },
          { text: 'what did i pay?', category: 'document' },
          { text: '2) Who wrote to me last?', category: 'Correspondent' },
          'A bare string question?',
          { text: '', category: 'general' },
          { category: 'general' },
          null,
        ],
      }),
    ).toEqual([
      { text: 'What did I pay?', category: 'document' },
      { text: 'Who wrote to me last?', category: 'general' },
      { text: 'A bare string question?', category: 'general' },
    ]);
    expect(normalizeSuggestions({ suggestions: 'nope' })).toEqual([]);
    expect(normalizeSuggestions(null)).toEqual([]);
    expect(normalizeSuggestions({ suggestions: Array.from({ length: 15 }, (_, i) => `Question ${i}?`) })).toHaveLength(10);
  });
});
