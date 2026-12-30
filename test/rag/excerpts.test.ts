import { describe, expect, it } from 'vitest';
import { chunkText } from '../../src/server/rag/chunker.js';
import { joinPassages, morePassages, termStems, type Passage } from '../../src/server/rag/excerpts.js';
import { estimateTokens, normalizeContent } from '../../src/server/ai/tokens.js';

const BILL = Array.from({ length: 6 }, (_, page) =>
  Array.from(
    { length: 8 },
    (_, line) =>
      `Seite ${page + 1}, Zeile ${line + 1}: ${
        page === 4 && line === 3
          ? 'Gesamtkosten brutto 1.234,56 EUR für den Abrechnungszeitraum.'
          : 'Allgemeine Hinweise zu Netzentgelten und Messstellenbetrieb.'
      }`,
  ).join('\n'),
).join('\n\n');

const passages = (text: string): Passage[] => chunkText(text).map((t, idx) => ({ idx, text: t }));
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('joinPassages', () => {
  it('puts neighbouring passages together without their overlap', () => {
    const all = passages(BILL);
    expect(all.length).toBeGreaterThan(3);
    expect(flat(joinPassages(all))).toBe(flat(normalizeContent(BILL)));
  });

  it('keeps the document order and marks gaps', () => {
    const all = passages(BILL);
    const text = joinPassages([all[3], all[0]]);
    expect(text.indexOf(all[0].text.slice(0, 30))).toBe(0);
    expect(text).toContain(`\n…\n${all[3].text}`);
  });
});

describe('morePassages', () => {
  const all = passages(BILL);
  const stems = termStems(['gesamtkosten', 'brutto']);

  it('takes the whole document when it fits', () => {
    expect(morePassages(all, [all[0]], stems, 100_000)).toEqual(all);
  });

  it('adds the passages with search terms first and stays within the limit', () => {
    const total = all.findIndex((p) => p.text.includes('Gesamtkosten'));
    expect(total).toBeGreaterThan(1);
    const limit = estimateTokens(all[0].text) + estimateTokens(all[total].text) + 10;
    const picked = morePassages(all, [all[0]], stems, limit);
    expect(picked.map((p) => p.idx)).toEqual([0, total]);
    expect(estimateTokens(joinPassages(picked))).toBeLessThanOrEqual(limit);
  });

  it.each([
    ['débiteurs', 'TOTAL DEBITEURS 1 234,56'],
    ['debiteurs', 'Total débiteurs 1 234,56'],
    ['póliza', 'POLIZA 12345'],
    ['prämie', 'PRAMIE 123,45'],
  ])('finds "%s" in "%s", like the keyword search', (term, answer) => {
    const pages = Array.from({ length: 10 }, (_, idx) => ({
      idx,
      text: `${idx === 8 ? answer : ''} ${`Card payment shop ${idx}. `.repeat(25)}`,
    }));
    const picked = morePassages(pages, [pages[0]], termStems([term]), 500);
    expect(picked.map((p) => p.idx)).toContain(8);
  });

  it('adds neighbours of the chosen passages before others', () => {
    const limit = estimateTokens(all[2].text) * 2 + 10;
    const picked = morePassages(all, [all[2]], [], limit);
    expect(picked.map((p) => p.idx).sort()).toEqual([1, 2]);
  });

  it('keeps the chosen passages when nothing more fits', () => {
    expect(morePassages(all, [all[1]], stems, 10)).toEqual([all[1]]);
  });
});

describe('termStems', () => {
  it('stems words like the keyword search and keeps numbers', () => {
    expect(termStems(['rechnungen', '2024', 'strom', 'rechnung'])).toEqual(['rechn', '2024', 'strom']);
  });
});
