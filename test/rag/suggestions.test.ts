import { describe, expect, it } from 'vitest';
import { DEFAULT_RAG_SUGGESTION_FILTERS } from '../../src/shared/api.js';
import {
  audience,
  audienceId,
  filtersSchema,
  languageName,
  normalizeCandidates,
  pickSuggestions,
  requestLanguage,
  spreadByCorrespondent,
} from '../../src/server/rag/suggestions.js';

describe('chat suggestions helpers', () => {
  it('stores questions per audience: libraries, filters and language, however they were written', () => {
    const f = DEFAULT_RAG_SUGGESTION_FILTERS;
    const a = audience([3, 1, 2], { ...f, tags: { mode: 'only', values: ['b', ' a', 'b'] } }, 'DE');
    expect(a).toEqual({ libraries: [1, 2, 3], filters: { ...f, tags: { mode: 'only', values: ['a', 'b'] } }, lang: 'de' });
    expect(audienceId(a)).toBe(audienceId(audience([2, 3, 1], { ...f, tags: { mode: 'only', values: ['a', 'b'] } }, 'de')));
    // Other libraries, filters or language: another audience.
    expect(audienceId(audience(null, f, 'de'))).not.toBe(audienceId(audience([1], f, 'de')));
    expect(audienceId(audience(null, f, 'de'))).not.toBe(audienceId(audience(null, f, 'en')));
    expect(audienceId(audience(null, f, 'de'))).not.toBe(audienceId(audience(null, { ...f, addedWithinDays: 7 }, 'de')));
  });

  it('accepts only the offered periods and limits', () => {
    const f = DEFAULT_RAG_SUGGESTION_FILTERS;
    expect(filtersSchema.safeParse(f).success).toBe(true);
    expect(filtersSchema.safeParse({ ...f, addedWithinDays: null }).success).toBe(true);
    expect(filtersSchema.safeParse({ ...f, addedWithinDays: 12 }).success).toBe(false);
    expect(filtersSchema.safeParse({ ...f, deadlinesWithinDays: 5 }).success).toBe(false);
    expect(filtersSchema.safeParse({ ...f, maxPerCorrespondent: 6 }).success).toBe(false);
    expect(filtersSchema.safeParse({ ...f, minDocumentsPerCorrespondent: 0 }).success).toBe(false);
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

  it('cleans what the AI returned and keeps only questions about documents it was shown', () => {
    const shown = new Set([1, 2]);
    expect(
      normalizeCandidates(
        {
          suggestions: [
            { text: '  "What did I pay?"  ', category: 'document', documentId: 1 },
            { text: 'what did i pay?', category: 'document', documentId: 2 },
            { text: '2) Who wrote to me last?', category: 'Correspondent', documentId: '2' },
            { text: 'About a document it was not shown?', category: 'general', documentId: 3 },
            { text: 'Without a document?', category: 'general' },
            { text: '', category: 'general', documentId: 1 },
            'A bare string question?',
            null,
          ],
        },
        shown,
      ),
    ).toEqual([
      { text: 'What did I pay?', category: 'document', documentId: 1 },
      { text: 'Who wrote to me last?', category: 'general', documentId: 2 },
    ]);
    expect(normalizeCandidates({ suggestions: 'nope' }, shown)).toEqual([]);
    expect(normalizeCandidates(null, shown)).toEqual([]);
  });

  it('shows the best checked questions: by rank, one per document, a limit per correspondent, five at most', () => {
    const q = (documentId: number, text = `Q${documentId}`) => ({ text, category: 'general' as const, documentId });
    const correspondent: Record<number, string | null> = { 1: 'A', 2: 'A', 3: 'B', 4: null, 5: null, 6: 'C', 7: 'D', 8: 'E' };
    const passed = [
      { candidate: q(1), rank: 2 },
      { candidate: q(2), rank: 0 },
      { candidate: q(2, 'Q2 again'), rank: 0 },
      { candidate: q(3), rank: 1 },
      { candidate: q(4), rank: 3 },
      { candidate: q(5), rank: 3 },
      { candidate: q(6), rank: 4 },
      { candidate: q(7), rank: 4 },
    ];
    const picked = pickSuggestions(passed, (id) => correspondent[id], 1).map((c) => c.text);
    expect(picked).toEqual(['Q2', 'Q3', 'Q4', 'Q5', 'Q6']);
    expect(pickSuggestions(passed, (id) => correspondent[id], 2).map((c) => c.text)).toEqual(['Q2', 'Q3', 'Q1', 'Q4', 'Q5']);
    expect(pickSuggestions([], () => null, 1)).toEqual([]);
  });

  it('spreads the documents the AI reads over the correspondents', () => {
    const docs = [
      { id: 1, correspondent: 'A' },
      { id: 2, correspondent: 'A' },
      { id: 3, correspondent: 'A' },
      { id: 4, correspondent: 'B' },
      { id: 5, correspondent: null },
      { id: 6, correspondent: 'B' },
    ];
    expect(spreadByCorrespondent(docs, 4).map((d) => d.id)).toEqual([1, 4, 5, 2]);
    expect(spreadByCorrespondent(docs, 10).map((d) => d.id)).toEqual([1, 4, 5, 2, 6, 3]);
  });
});
