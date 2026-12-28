/**
 * Words typed into the search of the built-in archive (#1186, #1189): phrases, names with single
 * letters, and titles while they are typed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ftsHighlight, ftsMatch } from '../../src/server/archive/ftsQuery.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { DocumentListResponse } from '../../src/shared/api.js';
import { createHarness, type Harness } from '../helpers/appHarness.js';

describe('the condition for the full text index', () => {
  it.each([
    // Endings of longer words do not count, the last word may be unfinished.
    ['rechnungen strom', '"rechn"* AND "strom"*'],
    ['adac kfz', '"adac"* AND "kfz"*'],
    ['kfz adac', '"kfz" AND "adac"*'],
    ['2024 rechnung', '"2024" AND "rechn"*'],
    ['rechnung 20', '"rechn"* AND "20"*'],
    ['r', '"r"*'],
    // Phrases: exactly as typed, also "the"; without the closing quote the last word goes on.
    ['"Example Ltd"', '"example ltd"'],
    ['"Miller"', '"miller"'],
    ['Miller', '"mill"*'],
    ['"The Who" tickets', '"the who" AND "ticket"*'],
    ['contract "Example Lt', '"contract"* AND "example lt"*'],
    // Names with single letters or digits stay together.
    ['A&B contract', '"a b" AND "contract"*'],
    ['1&2 bill', '"1 2" AND "bill"*'],
    ['H&M', '"h m"*'],
    ['E.ON Vertrag', '"e on" AND "vertrag"*'],
    // Other joined words: hyphens keep them together, the rest are words of their own.
    ['Kfz-Versicherung', '"kfz versicher"*'],
    ['Scan_20241203_00', '"scan"* AND "20241203" AND "00"*'],
    ["Facture d'électricité", '"factur"* AND "électricité"*'],
    ["O'B", '"b"*'],
    // Words like "der" only count when there is nothing else.
    ['die Kündigung', '"kündig"*'],
    ['Rechnung für', '"rechn"*'],
    ['die', '"die"*'],
    // Nothing of the syntax of FTS5 comes through.
    ['x" OR title:* NEAR(', '"x" AND "title"* AND "near"*'],
  ])('%s', (text, expected) => {
    expect(ftsMatch(text)).toBe(expected);
  });

  it('is empty without a letter or digit', () => {
    for (const text of ['', ' ', '"', '""', '(', '- & -', '*']) expect(ftsMatch(text), text).toBeNull();
  });

  it('leaves out only what was typed', () => {
    expect(ftsMatch('"Example Ltd" werbung ab', { any: true })).toBe('"example ltd" OR "werb"* OR "ab"');
    expect(ftsMatch('"Old one"', { any: true, column: 'title' })).toBe('title : ("old one")');
  });

  it('marks what was found', () => {
    const mark = (query: string, text: string) => text.replace(ftsHighlight(query)!, '<$&>');
    expect(mark('rechnungen', 'Rechnung und Berechnung')).toBe('<Rechnung> und Berechnung');
    expect(mark('"Example Ltd"', 'Example Ltd or Ltd example')).toBe('<Example Ltd> or Ltd example');
    expect(mark('A&B', 'Contract with A&B')).toBe('Contract with <A&B>');
    expect(mark('"mill"', 'mill, million')).toBe('<mill>, million');
  });
});

describe('the search of the built-in archive', () => {
  let h: Harness;
  let cookie: string;
  beforeEach(async () => {
    h = await createHarness({ archive: 'builtin' });
    cookie = await h.login();
    (h.ctx.archive() as LocalBackend).ensureDefaultLibrary();
  });
  afterEach(() => h.close());

  const add = async (title: string, text: string) =>
    (
      await (h.ctx.archive() as LocalBackend).ingest(SYSTEM_SCOPE, { data: Buffer.from(text), filename: 'note.txt' }, 'api', {
        title,
        skipAnalysis: true,
      })
    ).documentId!;

  it('finds phrases, names like A&B and exact words (#1186)', async () => {
    const lines = [
      'Contract with Example Ltd',
      'Contract with Other Ltd',
      'Contract with Other Ltd, see the example on page 2',
      'Contract with A&B Services',
      'Contract with a private person',
      'Contract worth one million',
    ];
    for (const [i, line] of lines.entries()) await add(`Paper ${i + 1}`, line);
    const find = async (q: string) => {
      const res = await h.inject({
        method: 'GET',
        url: `/api/documents?q=${encodeURIComponent(q)}&sort=title`,
        headers: { cookie },
      });
      return (res.json() as DocumentListResponse).results.map((d) => Number(d.title.slice(-1)));
    };
    expect(await find('"Example Ltd"')).toEqual([1]);
    expect(await find('Example Ltd')).toEqual([1, 3]);
    expect(await find('text:"Example Ltd"')).toEqual([1]);
    expect(await find('contract -"Example Ltd"')).toEqual([2, 3, 4, 5, 6]);
    expect(await find('contract -text:"Example Ltd"')).toEqual([2, 3, 4, 5, 6]);
    expect(await find('-example')).toEqual([2, 4, 5, 6]);
    expect(await find('A&B contract')).toEqual([4]);
    expect(await find('contract A&B')).toEqual([4]);
    expect(await find('"Miller"')).toEqual([]);
    expect(await find('"million"')).toEqual([6]);
    expect(await find('title:"Paper 3"')).toEqual([3]);
    expect(await find('-title:"Paper 3" title:paper')).toEqual([1, 2, 4, 5, 6]);
  });

  it('never loses a document while its title is typed (#1189)', async () => {
    const titles = [
      'Rechnung Stadtwerke 2024',
      'ADAC Mitgliedsbeitrag',
      'Scan_20241203_0017',
      'Kfz-Versicherung',
      'Die Kündigung',
      'IKEA 4711-99',
      'Q1/2024 - Übersicht (Entwurf)',
      '(Kopie) E.ON Abschlag Nr. 5',
      "Facture d'électricité de l'été",
      'H&M, 1&1 und C&A',
      'Vitamin B 12',
      'info@example.com #42',
      'The Who',
      '19" Monitor',
      '請求書 2024年',
    ];
    for (const [i, t] of titles.entries()) await add(t, `Something else ${i}`);
    const lost: string[] = [];
    for (const t of titles) {
      for (let n = 1; n <= t.length; n++) {
        const typed = t.slice(0, n);
        const res = await h.inject({
          method: 'GET',
          url: `/api/documents?query=${encodeURIComponent(typed)}&page=1&pageSize=20`,
          headers: { cookie },
        });
        if (!(res.json() as DocumentListResponse).results.some((d) => d.title === t)) lost.push(typed);
      }
    }
    expect(lost).toEqual([]);
  });
});

describe('a picker with Paperless-ngx as the archive', () => {
  it('finds a document while its title is typed (#1189)', async () => {
    const h = await createHarness();
    try {
      const title = 'Rechnung Stadtwerke 2024';
      h.paperless.addDocument({ id: 1, title, content: 'Strom' });
      h.paperless.addDocument({ id: 2, title: 'Vertrag', content: 'Gas' });
      const headers = { cookie: await h.login() };
      const find = async (params: string) =>
        (
          (await h.inject({ method: 'GET', url: `/api/documents?${params}`, headers })).json() as DocumentListResponse
        ).results.map((d) => d.id);
      for (let n = 1; n <= title.length; n++)
        expect(await find(`query=${encodeURIComponent(title.slice(0, n))}`), title.slice(0, n)).toContain(1);
      expect(await find('query=Stadtw')).toEqual([1]);
      // The document list keeps the search of Paperless-ngx with its syntax.
      expect(await find('q=Stadtw')).toEqual([]);
      expect(await find(`q=${encodeURIComponent('Rechnung OR Vertrag')}`)).toEqual([]);
      expect(await find(`q=${encodeURIComponent('Vertrag -"Gas"')}`)).toEqual([]);
    } finally {
      await h.close();
    }
  });
});
