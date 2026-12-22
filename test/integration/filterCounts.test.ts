/**
 * #1165: the counts of the filter panel in the built-in archive. A group chosen as "any of these"
 * (correspondents, document types, tags, libraries) is counted without its own choice, so that a
 * second one can be added; everything else counts within the whole filter.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import type { DocumentFacetsResponse } from '../../src/shared/api.js';

let h: Harness;
let cookie: string;
beforeEach(async () => {
  h = await createHarness({ archive: 'builtin' });
  cookie = await h.login();
});
afterEach(() => h.close());

const local = () => h.ctx.archive() as LocalBackend;
const facets = async (query: string) => {
  const res = await h.inject({ method: 'GET', url: `/api/documents/facets?${query}`, headers: { cookie } });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as DocumentFacetsResponse;
};
const byName = (list: { id: number; count: number }[], names: Map<number, string>) =>
  Object.fromEntries(list.map((x) => [names.get(x.id) ?? x.id, x.count]));

describe('filter counts (#1165)', () => {
  it('counts a group chosen as "any of these" without its own choice', async () => {
    const home = local().ensureDefaultLibrary();
    const work = (
      (await h.inject({ method: 'POST', url: '/api/libraries', headers: { cookie }, payload: { name: 'Work' } })).json() as {
        id: number;
      }
    ).id;
    let n = 0;
    const add = async (libraryId: number, correspondent: string, documentType: string, tags: string[]) => {
      const res = await local().ingest(SYSTEM_SCOPE, { data: makePdf([[`document ${++n}`]]), filename: `d${n}.pdf` }, 'api', {
        libraryId,
        correspondent,
        documentType,
        tags,
        skipAnalysis: true,
      });
      expect(res.status, res.reason).toBe('stored');
    };
    await add(home, 'Insurance A', 'Policy', ['Car']);
    await add(home, 'Insurance A', 'Invoice', ['Car', 'Paid']);
    await add(home, 'Insurance B', 'Invoice', ['House']);
    await add(work, 'Insurance B', 'Policy', ['House', 'Paid']);
    await add(work, 'Carpenter', 'Invoice', ['House']);

    const corr = new Map<number, string>();
    const types = new Map<number, string>();
    const tags = new Map<number, string>();
    for (const lib of [home, work]) {
      const meta = h.ctx.metadata(lib);
      const snap = await meta.snapshot(true);
      for (const c of snap.correspondents) corr.set(c.id, `${c.name}@${lib}`);
      for (const d of snap.documentTypes) types.set(d.id, `${d.name}@${lib}`);
      for (const t of snap.tags) tags.set(t.id, `${t.name}@${lib}`);
    }
    const id = (names: Map<number, string>, name: string) => [...names].find(([, v]) => v === name)![0];
    const libs = new Map([
      [home, 'Home'],
      [work, 'Work'],
    ]);

    // Insurance A chosen: Insurance B and the other library stay with their counts.
    const a = await facets(`correspondent=${id(corr, `Insurance A@${home}`)}`);
    expect(a.total).toBe(2);
    expect(byName(a.correspondents, corr)).toEqual({
      [`Insurance A@${home}`]: 2,
      [`Insurance B@${home}`]: 1,
      [`Insurance B@${work}`]: 1,
      [`Carpenter@${work}`]: 1,
    });
    // The other groups count within the choice.
    expect(byName(a.documentTypes, types)).toEqual({ [`Policy@${home}`]: 1, [`Invoice@${home}`]: 1 });
    expect(byName(a.libraries ?? [], libs)).toEqual({ Home: 2 });

    // Two correspondents and a document type: each group without its own choice, within the others.
    const ab = await facets(
      `correspondent=${id(corr, `Insurance A@${home}`)},${id(corr, `Insurance B@${home}`)}&documentType=${id(types, `Invoice@${home}`)}`,
    );
    expect(ab.total).toBe(2);
    expect(byName(ab.correspondents, corr)).toEqual({ [`Insurance A@${home}`]: 1, [`Insurance B@${home}`]: 1 });
    expect(byName(ab.documentTypes, types)).toEqual({ [`Invoice@${home}`]: 2, [`Policy@${home}`]: 1 });

    // A library chosen: the other one keeps its count.
    const w = await facets(`library=${work}`);
    expect(w.total).toBe(2);
    expect(byName(w.libraries ?? [], libs)).toEqual({ Home: 3, Work: 2 });
    expect(byName(w.correspondents, corr)).toEqual({ [`Insurance B@${work}`]: 1, [`Carpenter@${work}`]: 1 });

    // Tags: "any of these" without the own choice, "all of these" within it; excluded tags stay excluded.
    const car = id(tags, `Car@${home}`);
    const paid = id(tags, `Paid@${home}`);
    const any = await facets(`library=${home}&tags=${car}`);
    expect(byName(any.tags, tags)).toEqual({ [`Car@${home}`]: 2, [`Paid@${home}`]: 1, [`House@${home}`]: 1 });
    const all = await facets(`library=${home}&tagsAll=${car}`);
    expect(byName(all.tags, tags)).toEqual({ [`Car@${home}`]: 2, [`Paid@${home}`]: 1 });
    const none = await facets(`library=${home}&tags=${car}&tagsNone=${paid}`);
    expect(none.total).toBe(1);
    expect(byName(none.tags, tags)).toEqual({ [`Car@${home}`]: 1, [`House@${home}`]: 1 });
  });
});
