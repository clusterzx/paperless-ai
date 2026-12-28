/** #1169: the document search of the playground takes document ids. */
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { typedDocumentIds } from '../../src/server/http/documentQuery.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import type { DocumentSummary } from '../../src/shared/api.js';

let h: Harness;
afterEach(() => h?.close());

const search = async (query: string, headers: Record<string, string>, limit = 16) => {
  const res = await h.inject({
    method: 'GET',
    url: `/api/playground/documents?limit=${limit}&query=${encodeURIComponent(query)}`,
    headers,
  });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as DocumentSummary[]).map((d) => d.id);
};

describe('typed document ids (#1169)', () => {
  it('reads one or several ids, and nothing else', () => {
    expect(typedDocumentIds('1234')).toEqual([1234]);
    expect(typedDocumentIds(' #1234 ')).toEqual([1234]);
    expect(typedDocumentIds('12, #34,56')).toEqual([12, 34, 56]);
    expect(typedDocumentIds('12, 12, 7,')).toEqual([12, 7]);
    for (const other of ['', '#', '0', 'invoice 12', '12 34', '12.5', '2024-01', '-5', ',', '99999999999', '4294967296'])
      expect(typedDocumentIds(other), other).toBeNull();
  });

  it('finds documents of Paperless-ngx: the one with the id first, then the text search', async () => {
    h = await createHarness();
    const headers = { cookie: await h.login() };
    h.paperless.addDocument({ id: 1, title: 'Water', content: 'meter 7' });
    h.paperless.addDocument({ id: 7, title: 'Gas', content: 'gas' });
    h.paperless.addDocument({ id: 9, title: 'Power', content: 'power' });
    expect(await search('7', headers)).toEqual([7, 1]);
    // With the number sign it can only be the id.
    expect(await search('#7', headers)).toEqual([7]);
    expect(await search('#55', headers)).toEqual([]);
    expect(await search('9, 1, 55', headers)).toEqual([9, 1]);
    expect(await search('power', headers)).toEqual([9]);
    expect((await search('', headers)).length).toBe(3);
  });

  it('shows only documents the user may read in the built-in archive', async () => {
    h = await createHarness({ archive: 'builtin' });
    const admin = { cookie: await h.login() };
    const b = h.ctx.archive() as LocalBackend;
    const secret = b.ensureDefaultLibrary();
    const id = h.ctx.repos.users.create('anna', 'x', 'member');
    const anna = {
      'x-api-key': h.ctx.repos.apiKeys.create(id, { name: 'k', scopes: ['read', 'write'] as never, libraryIds: null }).key,
    };
    const own = (
      (await h.inject({ method: 'POST', url: '/api/libraries', headers: anna, payload: { name: 'Anna' } })).json() as {
        id: number;
      }
    ).id;
    const add = async (libraryId: number, title: string) =>
      (
        await b.ingest(SYSTEM_SCOPE, { data: makePdf([[title]]), filename: `${title}.pdf` }, 'api', {
          libraryId,
          skipAnalysis: true,
        })
      ).documentId!;
    const [hidden, visible] = [await add(secret, 'salary'), await add(own, 'letter')];
    // Each sees the documents of the own libraries, whatever ids are typed.
    for (const query of [`${hidden}, ${visible}`, `${visible},${hidden}`]) {
      expect(await search(query, admin)).toEqual([hidden]);
      expect(await search(query, anna)).toEqual([visible]);
    }
    expect(await search(`${hidden}`, anna)).toEqual([]);
  });
});
