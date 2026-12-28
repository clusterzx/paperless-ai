/**
 * Words typed into the search of the built-in archive (#1186, #1189): phrases, names with single
 * letters, and titles while they are typed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ftsHighlight, ftsMatch } from '../../src/server/archive/ftsQuery.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { migrate } from '../../src/server/db/database.js';
import type { DocumentFilter } from '../../src/server/backend/types.js';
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
    expect(mark('rechnungen', 'Rechnung und Stromrechnungen, gerechnet')).toBe('<Rechnung> und <Stromrechnungen>, gerechnet');
    expect(mark('haus', 'Hausrat im Krankenhaus, nicht zuhause')).toBe('<Hausrat> im <Krankenhaus>, nicht zuhause');
    expect(mark('"rechnung"', 'Rechnung, Stromrechnung')).toBe('<Rechnung>, Stromrechnung');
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
    // The pickers (workflow test, playground) find parts of words, too.
    const res = await h.inject({ method: 'GET', url: '/api/documents?query=beitrag&page=1&pageSize=20', headers: { cookie } });
    expect((res.json() as DocumentListResponse).results.map((d) => d.title)).toEqual(['ADAC Mitgliedsbeitrag']);
  });
});

describe('parts of words in the built-in archive', () => {
  let h: Harness;
  const local = () => h.ctx.archive() as LocalBackend;
  let n = 0;
  // The same file twice would be one document.
  const add = async (title: string, text = 'nothing') =>
    (
      await local().ingest(SYSTEM_SCOPE, { data: Buffer.from(`${text} ${++n}`), filename: 'note.txt' }, 'api', {
        title,
        skipAnalysis: true,
      })
    ).documentId!;
  const find = async (filter: DocumentFilter) => {
    const res = await local().queryDocuments(SYSTEM_SCOPE, { filter, withCount: true });
    expect(res.count).toBe(res.results.length);
    return res.results.map((d) => d.title);
  };
  beforeEach(async () => {
    h = await createHarness({ archive: 'builtin' });
    local().ensureDefaultLibrary();
  });
  afterEach(() => h.close());

  it('finds a word inside of another one, in the title, the text and the tags', async () => {
    await add('Stromrechnung');
    await add('Juli', 'Anbei die Gasrechnungen');
    await add('Schreiben', 'Rechnungsnummer');
    await add('Mietverträge');
    await add('Werkvertragsentwurf');
    await add('Übergröße', 'ÉLECTRICITÉ');
    for (const q of ['rechnung', 'Rechnungen', 'RECHNUNG'])
      expect((await find({ query: q })).sort(), q).toEqual(['Juli', 'Schreiben', 'Stromrechnung']);
    expect(await find({ titleQuery: 'rechnung' })).toEqual(['Stromrechnung']);
    expect(await find({ contentQuery: 'rechnung' }).then((t) => t.sort())).toEqual(['Juli', 'Schreiben']);
    expect(await find({ query: 'größe' })).toEqual(['Übergröße']);
    expect(await find({ query: 'grosse' })).toEqual([]);
    expect(await find({ query: 'lectricite' })).toEqual(['Übergröße']);
    expect((await find({ query: 'vertrag' })).sort()).toEqual(['Mietverträge', 'Werkvertragsentwurf']);
    expect(await find({ query: 'rechnung juli' })).toEqual(['Juli']);
    expect(await find({ query: 'rechnung vertrag' })).toEqual([]);
    // Exactly as typed in quotes, and left out is only what begins with it.
    expect(await find({ query: '"rechnung"' })).toEqual([]);
    expect((await find({ query: 'rechnung', notQuery: 'strom' })).sort()).toEqual(['Juli', 'Schreiben']);
    expect((await find({ notQuery: 'rechnung' })).sort()).toEqual([
      'Juli',
      'Mietverträge',
      'Stromrechnung',
      'Werkvertragsentwurf',
      'Übergröße',
    ]);
  });

  it('finds words of four letters at the end of another one only, and shorter ones not', async () => {
    await add('Krankenhaus');
    await add('Zuhause');
    await add('Erdgas');
    expect(await find({ query: 'haus' })).toEqual(['Krankenhaus']);
    expect(await find({ query: 'hause' })).toEqual(['Zuhause']);
    expect(await find({ query: 'gas' })).toEqual([]);
  });

  it('lists titles first, then whole words, then parts', async () => {
    const part = await add('Brief A', 'Stromrechnung');
    const text = await add('Brief B', 'Rechnung');
    const compound = await add('Stromrechnung');
    const title = await add('Rechnung');
    const newerPart = await add('Brief C', 'Gasrechnung');
    const newerCompound = await add('Gasrechnung', 'Rechnung');
    const order = [title, newerCompound, compound, text, newerPart, part];
    for (const rankCandidates of [1, 5000]) {
      local().rankCandidates = rankCandidates;
      for (const limit of [1, 2, 4, 5, 20]) {
        const byCursor: number[] = [];
        let cursor: string | null = null;
        do {
          const page = await local().queryDocuments(SYSTEM_SCOPE, { filter: { query: 'rechnung' }, limit, cursor });
          byCursor.push(...page.results.map((d) => d.id));
          cursor = page.nextCursor;
        } while (cursor);
        expect(byCursor, `pages of ${limit}`).toEqual(order);
        const byPage: number[] = [];
        for (let page = 1; page <= 7; page++)
          byPage.push(
            ...(await local().queryDocuments(SYSTEM_SCOPE, { filter: { query: 'rechnung' }, limit, page })).results.map(
              (d) => d.id,
            ),
          );
        expect(byPage, `page numbers of ${limit}`).toEqual(order);
      }
    }
  });

  it('has the words of an archive from before, and forgets those of deleted documents', async () => {
    const words = () =>
      (h.ctx.db.prepare('SELECT word FROM lib_words ORDER BY word').all() as { word: string }[]).map((r) => r.word);
    const id = await add('Stromrechnung', 'Élan vital, Straße 12345, ŁÓDŹ, a1b2c3, abc, 2024Sommer');
    await add('Gasrechnung');
    const all = words();
    expect(all).toEqual(['2024sommer', 'gasrechnung', 'nothing', 'straße', 'stromrechnung', 'vital']);
    // From the full text index: the same words.
    h.ctx.db.exec('DELETE FROM lib_words; DELETE FROM schema_migrations WHERE version = 34');
    migrate(h.ctx.db);
    expect(words()).toEqual(all);

    // The weekly upkeep adds what is missing, and removes the words of deleted documents.
    h.ctx.db.exec("DELETE FROM lib_words WHERE word IN ('stromrechnung', 'straße')");
    expect(await local().maintenance.tidyWords()).toBe(0);
    expect(words()).toEqual(all);
    local().purgeRow(local().row(id)!, { actor: 'system', ref: 'test' });
    expect(await local().maintenance.tidyWords()).toBe(4);
    expect(words()).toEqual(['gasrechnung', 'nothing']);
    expect(await find({ query: 'rechnung' })).toEqual(['Gasrechnung']);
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
