import { describe, expect, it } from 'vitest';
import { languageName, normalizeSuggestions, suggestionKey } from '../../src/server/rag/suggestions.js';
import { acceptedLanguage } from '../../src/server/routes/rag.js';

describe('chat suggestions helpers', () => {
  it('keys a batch by the sorted libraries and the language', () => {
    expect(suggestionKey(null, 'en')).toBe('all:en');
    expect(suggestionKey([3, 1, 2], 'de')).toBe('1,2,3:de');
    expect(suggestionKey([], 'de')).toBe('none:de');
  });

  it('names the language for the prompt', () => {
    expect(languageName('de')).toBe('German');
    expect(languageName('fr')).toBe('French');
    expect(languageName('qq')).toContain('"qq"');
  });

  it('takes the first two-letter language of Accept-Language', () => {
    expect(acceptedLanguage('de-DE,de;q=0.9,en;q=0.8')).toBe('de');
    expect(acceptedLanguage('*, fr;q=0.5')).toBe('fr');
    expect(acceptedLanguage('')).toBeNull();
    expect(acceptedLanguage(undefined)).toBeNull();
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
