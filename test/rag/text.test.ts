import { afterEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/server/db/database.js';
import { openIndexDatabase } from '../../src/server/db/indexDatabase.js';
import { RagStore } from '../../src/server/rag/store.js';
import {
  asksForRecency,
  buildFtsQuery,
  makeSnippet,
  mentionedMonths,
  mentionedYears,
  overlapScore,
  queryTerms,
  stem,
  tokenize,
} from '../../src/server/rag/text.js';

let db: Db | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

describe('tokenize / queryTerms', () => {
  it('tokenises unicode words and numbers', () => {
    expect(tokenize('Grüße, Müller-Lüdenscheidt! Rechnung #2024-17 l’été')).toEqual(['grüße', 'müller-lüdenscheidt', 'rechnung', '2024-17', 'l’été']);
  });

  it('splits long runs of marks in linear time', () => {
    const started = Date.now();
    expect(tokenize(`a${'-'.repeat(200_000)}b c’’’`)).toEqual([`a${'-'.repeat(200_000)}b`, 'c']);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('removes stop words (en/de/fr) and duplicates', () => {
    expect(queryTerms('What is the amount of my latest electricity invoice from ACME? The invoice!')).toEqual([
      'amount',
      'latest',
      'electricity',
      'invoice',
      'acme',
    ]);
    expect(queryTerms('Wie hoch war die letzte Stromrechnung von Vattenfall?')).toEqual(['hoch', 'letzte', 'stromrechnung', 'vattenfall']);
    expect(queryTerms('Quelle est la facture de EDF')).toEqual(['quelle', 'facture', 'edf']);
  });

  it('drops single characters and limits the number of terms', () => {
    expect(queryTerms('a b c dd')).toEqual(['dd']);
    const many = Array.from({ length: 50 }, (_, i) => `term${i}`).join(' ');
    expect(queryTerms(many)).toHaveLength(24);
    expect(queryTerms(many, 5)).toHaveLength(5);
  });

  it('splits words at apostrophes like the FTS index', () => {
    expect(queryTerms("O'Brien's policy")).toEqual(['brien', 'policy']);
    expect(queryTerms("Facture d'électricité")).toEqual(['facture', 'électricité']);
    expect(queryTerms('Avis d’imposition')).toEqual(['avis', 'imposition']);
    expect(queryTerms("Qu'est-ce que l'assurance habitation")).toEqual(['est-ce', 'assurance', 'habitation']);
    expect(queryTerms("Bolletta dell'acqua")).toEqual(['bolletta', 'dell', 'acqua']);
  });

  it('leaves no fragments of English contractions', () => {
    expect(queryTerms("What's the rent we're paying? You've got it, we'll see, I'm sure")).toEqual(['rent', 'paying', 'got', 'see', 'sure']);
  });
});

describe('stem', () => {
  it('strips common German/English inflection suffixes from longer words', () => {
    expect(stem('rechnungen')).toBe('rechn');
    expect(stem('versicherung')).toBe('versicher');
    expect(stem('verträge')).toBe('verträg');
    expect(stem('invoices')).toBe('invoic');
    expect(stem('kosten')).toBe('kost');
  });

  it('keeps short words and numbers untouched', () => {
    expect(stem('miete')).toBe('miete');
    expect(stem('tax')).toBe('tax');
    expect(stem('sr-2024-0315')).toBe('sr-2024-0315');
    expect(stem('20245')).toBe('20245');
  });
});

describe('buildFtsQuery', () => {
  it('quotes every term and uses (stemmed) prefix search for longer words', () => {
    expect(buildFtsQuery(['invoice', 'acme', 'tax', '2024', '12345'])).toBe('"invoic"* OR "acme"* OR "tax" OR "2024" OR "12345"');
  });

  it('deduplicates terms that share a stem', () => {
    expect(buildFtsQuery(['rechnung', 'rechnungen'])).toBe('"rechn"*');
  });

  it('returns null without terms', () => {
    expect(buildFtsQuery([])).toBeNull();
    expect(buildFtsQuery(['""', '"'])).toBeNull();
  });

  it('cannot inject FTS5 syntax', () => {
    db = openIndexDatabase(':memory:');
    const store = new RagStore(db);
    store.upsertDocument(
      { id: 1, modified: null, contentHash: 'h', title: 'Doc', correspondent: null, documentType: null, tags: [], created: null },
      ['hello world near column'],
    );
    const nasty = [
      'hello" OR world',
      'NEAR(hello world)',
      'meta:hello',
      'body : world *',
      '^hello',
      '-world',
      'AND OR NOT',
      '(((',
      '"unbalanced',
      'col"umn',
      "it's",
    ];
    for (const input of nasty) {
      const q = buildFtsQuery(queryTerms(input));
      if (!q) continue;
      expect(() => db!.prepare('SELECT rowid FROM rag_fts WHERE rag_fts MATCH ?').all(q)).not.toThrow();
    }
    // raw terms (not only those from queryTerms) are safe as well
    const raw = buildFtsQuery(['he"llo', 'wor*ld', 'a:b', 'NEAR(x'])!;
    expect(() => db!.prepare('SELECT rowid FROM rag_fts WHERE rag_fts MATCH ?').all(raw)).not.toThrow();
    expect(store.ftsSearch(buildFtsQuery(['hello', 'column'])!, 10).map((h) => h.id)).toHaveLength(1);
  });
});

describe('makeSnippet', () => {
  const long =
    'Introduction text that is not relevant at all. '.repeat(10) +
    'The total amount of the electricity invoice is 123.45 EUR, payable until March. ' +
    'Closing remarks that are not relevant either. '.repeat(10);

  it('returns short text unchanged (whitespace collapsed)', () => {
    expect(makeSnippet('  short\n\ntext ', ['short'])).toBe('short text');
  });

  it('centres the snippet on the query terms', () => {
    const s = makeSnippet(long, ['electricity', 'amount'], 200);
    expect(s).toContain('electricity invoice');
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s.length).toBeLessThanOrEqual(202);
  });

  it('starts at the beginning without matching terms', () => {
    const s = makeSnippet(long, ['nomatch'], 100);
    expect(s.startsWith('Introduction')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
  });
});

describe('overlapScore / recency / years', () => {
  it('scores lexical overlap', () => {
    expect(overlapScore('invoice invoice tax', ['invoice', 'tax'])).toBeGreaterThan(overlapScore('invoice', ['invoice', 'tax']));
    expect(overlapScore('nothing', ['invoice'])).toBe(0);
    expect(overlapScore('anything', [])).toBe(0);
  });

  it('detects questions about the most recent document', () => {
    expect(asksForRecency('What was my latest invoice?')).toBe(true);
    expect(asksForRecency('Wie hoch war die letzte Stromrechnung?')).toBe(true);
    expect(asksForRecency('Show the most recent letter')).toBe(true);
    expect(asksForRecency('Was ist im Vertrag geregelt?')).toBe(false);
    // no false positives inside other words
    expect(asksForRecency('the lastname field')).toBe(false);
  });

  it('extracts years', () => {
    expect(mentionedYears('Steuer 2023 und 2024, nicht 1850 oder 12024')).toEqual([2023, 2024]);
    expect(mentionedYears('no year')).toEqual([]);
  });

  it('extracts months in several languages and numeric forms', () => {
    expect(mentionedMonths('Stromrechnung März 2024')).toEqual([{ year: 2024, month: 3 }]);
    expect(mentionedMonths('invoice from Sept. 2023 and dec 2022')).toEqual([
      { year: 2023, month: 9 },
      { year: 2022, month: 12 },
    ]);
    expect(mentionedMonths('Abrechnung 03/2024, 2024-11 und 3.2024')).toEqual([
      { year: 2024, month: 3 },
      { year: 2024, month: 11 },
    ]);
    // a year alone, unknown words or impossible months are no month mention
    expect(mentionedMonths('Steuer 2024')).toEqual([]);
    expect(mentionedMonths('Rechnung 2024 13/2024 2024-13')).toEqual([]);
  });
});
