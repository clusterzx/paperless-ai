/**
 * Editing PDFs: turn, remove and reorder pages as a new version (undo: the version before), split
 * into new documents, merge into one – with the metadata of the source and the rights of the caller.
 */
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { DocumentDetail, DocumentVersionInfo } from '../../src/shared/api.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const local = () => h.ctx.archive() as LocalBackend;
async function threePages(title = 'Vertrag') {
  return (await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Seite eins Vertrag'], ['Seite zwei Anlage'], ['Seite drei Unterschrift']]), filename: `${title}.pdf` }, 'api', { skipAnalysis: true, title, correspondent: 'Kanzlei', tags: ['Wichtig'] })).documentId!;
}
async function pdfOf(cookie: string, id: number) {
  const res = await h.inject({ method: 'GET', url: `/api/documents/${id}/file`, headers: { cookie } });
  return PDFDocument.load(res.rawPayload);
}

describe('editing PDFs', () => {
  it('turns, removes and reorders pages as a new version that can be undone', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const id = await threePages();

    // The editor shows every page as a small image.
    const image = await h.inject({ method: 'GET', url: `/api/documents/${id}/pages/2/image`, headers: { cookie } });
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/webp');
    expect((await h.inject({ method: 'GET', url: `/api/documents/${id}/pages/4/image`, headers: { cookie } })).statusCode).toBe(404);

    const turn = await h.inject({ method: 'POST', url: `/api/documents/${id}/pages`, headers: { cookie }, payload: { pages: [{ page: 1 }, { page: 2, rotate: 90 }, { page: 3 }] } });
    expect(turn.statusCode, turn.body).toBe(200);
    expect(turn.json()).toMatchObject({ version: 2, pages: 3, comment: '1 page(s) turned' });
    const turned = await pdfOf(cookie, id);
    expect(turned.getPages().map((p) => p.getRotation().angle)).toEqual([0, 90, 0]);
    expect(((await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail).content).toContain('Seite zwei Anlage');

    const reorder = await h.inject({ method: 'POST', url: `/api/documents/${id}/pages`, headers: { cookie }, payload: { pages: [{ page: 2 }, { page: 1 }] } });
    expect(reorder.json()).toMatchObject({ version: 3, pages: 2, comment: '1 page(s) removed' });
    const content = ((await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail).content;
    expect(content).not.toContain('Unterschrift');
    expect(content.indexOf('Anlage')).toBeLessThan(content.indexOf('Vertrag'));
    // Turned before, it stays turned.
    expect((await pdfOf(cookie, id)).getPages().map((p) => p.getRotation().angle)).toEqual([90, 0]);

    // The versions say what happened; the first one is still there.
    const versions = (await h.inject({ method: 'GET', url: `/api/documents/${id}/versions`, headers: { cookie } })).json() as DocumentVersionInfo[];
    expect(versions.map((v) => [v.version, v.comment])).toEqual([
      [3, '1 page(s) removed'],
      [2, '1 page(s) turned'],
      [1, ''],
    ]);
    await h.inject({ method: 'POST', url: `/api/documents/${id}/versions/1/activate`, headers: { cookie } });
    expect((await pdfOf(cookie, id)).getPageCount()).toBe(3);

    // Nothing to do, no page left, a page that is not there.
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/pages`, headers: { cookie }, payload: { pages: [{ page: 1 }, { page: 2 }, { page: 3 }] } })).statusCode).toBe(400);
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/pages`, headers: { cookie }, payload: { pages: [] } })).statusCode).toBe(400);
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/pages`, headers: { cookie }, payload: { pages: [{ page: 9 }] } })).json().error).toMatch(/no page 9/);
  });

  it('splits a PDF into new documents with the same metadata', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const id = await threePages('Scan');
    const res = await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: '1, 2-3' } });
    expect(res.statusCode, res.body).toBe(200);
    const [a, b] = (res.json() as { documents: number[] }).documents;
    const docA = (await h.inject({ method: 'GET', url: `/api/documents/${a}`, headers: { cookie } })).json() as DocumentDetail;
    const docB = (await h.inject({ method: 'GET', url: `/api/documents/${b}`, headers: { cookie } })).json() as DocumentDetail;
    const orig = (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
    expect([docA.title, docB.title]).toEqual(['Scan (1/2)', 'Scan (2/2)']);
    expect(docA.correspondent).toBe(orig.correspondent);
    expect(docB.tags).toEqual(orig.tags);
    expect((await pdfOf(cookie, a)).getPageCount()).toBe(1);
    expect((await pdfOf(cookie, b)).getPageCount()).toBe(2);
    expect(docB.content).toContain('Unterschrift');
    // Wrong parts.
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: '1-2, 2-3' } })).json().error).toMatch(/two parts/);
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: '1-3' } })).statusCode).toBe(400);
    // With the original moved to the trash.
    const again = await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: [[1, 2], [3]], deleteOriginal: true } });
    expect(again.statusCode, again.body).toBe(200);
    expect((await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).statusCode).toBe(404);
  });

  it('suggests where to split a stack and takes over the titles', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const id = await threePages('Stapel');
    const answer = { documents: [{ first_page: 1, title: 'Vertrag Kanzlei', confidence: 0.95 }, { first_page: 3, title: 'Unterschrift', confidence: 0.4 }] };
    let prompt = '';
    h.llm.reply((req) => {
      prompt = req.user;
      return JSON.stringify(answer);
    });
    const res = await h.inject({ method: 'POST', url: `/api/documents/${id}/split/suggest`, headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      pages: 3,
      ocr: false,
      documents: [
        { from: 1, to: 2, title: 'Vertrag Kanzlei', confidence: 0.95 },
        { from: 3, to: 3, title: 'Unterschrift', confidence: 0.4 },
      ],
    });
    expect(prompt).toContain('=== PAGE 2 ===\nSeite zwei Anlage');
    expect(h.ocrEngine.calls).toHaveLength(0);

    const split = await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: '1-2, 3', titles: ['Vertrag Kanzlei', 'Unterschrift'] } });
    expect(split.statusCode, split.body).toBe(200);
    const [a] = (split.json() as { documents: number[] }).documents;
    expect(((await h.inject({ method: 'GET', url: `/api/documents/${a}`, headers: { cookie } })).json() as DocumentDetail).title).toBe('Vertrag Kanzlei');
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: '1-2, 3', titles: ['Nur einer'] } })).statusCode).toBe(400);

    // One document alone, without a page in the middle; all pages in one part would only be a copy.
    const one = await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: [[1, 3]], titles: ['Ohne Anlage'] } });
    expect(one.statusCode, one.body).toBe(200);
    const single = (await h.inject({ method: 'GET', url: `/api/documents/${one.json().documents[0]}`, headers: { cookie } })).json() as DocumentDetail;
    expect(single).toMatchObject({ title: 'Ohne Anlage', page_count: 2 });
    expect(single.content).not.toContain('Anlage');
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: [[1, 2, 3]] } })).statusCode).toBe(400);

    // An answer without documents is an error, not a split.
    h.llm.reply('{"documents":[]}');
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/split/suggest`, headers: { cookie } })).json().error).toMatch(/did not name/);
  });

  it('reads a scan without text before the suggestion, and only for those who may edit', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { mode: 'manual' } } });
    const cookie = await h.login();
    const id = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([[], [], []]), filename: 'scan.pdf' }, 'api', { skipAnalysis: true })).documentId!;
    h.ocrEngine.pages = 3;
    h.llm.reply(JSON.stringify({ documents: [{ first_page: 1, title: 'A', confidence: 0.9 }] }));
    const url = `/api/documents/${id}/split/suggest`;
    const res = await h.inject({ method: 'POST', url, headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ ocr: true, blank: [], documents: [{ from: 1, to: 3 }] });
    // A back side the OCR finds nothing on, or takes a punch hole for a character.
    h.ocrEngine.text = '0';
    expect((await h.inject({ method: 'POST', url, headers: { cookie } })).json()).toMatchObject({ blank: [1, 2, 3] });
    expect(h.ocrEngine.calls).toHaveLength(2);

    const viewerId = h.ctx.repos.users.create('vera', await hashPassword('vera password 1'), 'member');
    h.ctx.repos.libraries.setMember(local().ensureDefaultLibrary(), 'user', viewerId, 'viewer');
    const viewer = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(viewerId)!)}`;
    expect((await h.inject({ method: 'POST', url, headers: { cookie: viewer } })).statusCode).toBe(403);
  });

  it('gives documents of a stack nothing of its metadata, so that the analysis finds their own', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const id = await threePages('Stapel');
    const read = async (docId: number) => (await h.inject({ method: 'GET', url: `/api/documents/${docId}`, headers: { cookie } })).json() as DocumentDetail;
    const stack = await read(id);
    expect(stack.correspondent).toBeTruthy();
    const res = await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: [[3]], titles: ['Teil'], inherit: false } });
    const newId = (res.json() as { documents: number[] }).documents[0];
    const fresh = await read(newId);
    expect(fresh).toMatchObject({ title: 'Teil', tags: [], library_id: stack.library_id });
    expect(fresh.correspondent ?? null).toBeNull();
    h.llm.reply(JSON.stringify({ title: 'Reifen', tags: ['Auto'], correspondent: 'ATU', document_type: 'Rechnung', document_date: '2025-12-19', language: 'de' }));
    await h.inject({ method: 'POST', url: '/api/processing/documents', headers: { cookie }, payload: { ids: [newId] } });
    await expect.poll(async () => (await read(newId)).title, { timeout: 10_000 }).toBe('Reifen');
    const done = await read(newId);
    expect(done.correspondent).toBeTruthy();
    expect(done.correspondent).not.toBe(stack.correspondent);
    for (const tag of stack.tags ?? []) expect(done.tags).not.toContain(tag);
  });

  it('analyses a new document when asked to while it still waits for its OCR', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    h.engine.pause();
    const id = await threePages('Stapel');
    const split = await h.inject({ method: 'POST', url: `/api/documents/${id}/split`, headers: { cookie }, payload: { parts: [[1, 2]], titles: ['Vorschlag'] } });
    const newId = (split.json() as { documents: number[] }).documents[0];
    h.llm.reply(JSON.stringify({ title: 'Titel der Analyse', tags: [], correspondent: '', document_type: '', document_date: '', language: 'de' }));
    await h.inject({ method: 'POST', url: '/api/processing/documents', headers: { cookie }, payload: { ids: [newId] } });
    h.engine.resume();
    await expect
      .poll(async () => ((await h.inject({ method: 'GET', url: `/api/documents/${newId}`, headers: { cookie } })).json() as DocumentDetail).title, { timeout: 10_000 })
      .toBe('Titel der Analyse');
  });

  it('merges documents of one library and keeps the rights', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const a = await threePages('Teil A');
    const b = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Nachtrag']]), filename: 'b.pdf' }, 'api', { skipAnalysis: true, title: 'Teil B', tags: ['Nachtrag'] })).documentId!;
    const res = await h.inject({ method: 'POST', url: '/api/documents/merge', headers: { cookie }, payload: { ids: [a, b], title: 'Vertrag komplett' } });
    expect(res.statusCode, res.body).toBe(200);
    const merged = (await h.inject({ method: 'GET', url: `/api/documents/${res.json().documentId}`, headers: { cookie } })).json() as DocumentDetail;
    expect(merged.title).toBe('Vertrag komplett');
    expect(merged.tags).toHaveLength(2);
    expect((await pdfOf(cookie, merged.id)).getPageCount()).toBe(4);
    expect(merged.content.indexOf('Unterschrift')).toBeLessThan(merged.content.indexOf('Nachtrag'));

    // Another library, a viewer, a key without "delete", a file that is no PDF.
    const lib2 = h.ctx.repos.libraries.create('Andere', h.ctx.repos.users.byUsername('admin')!.id, {});
    const c = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Fremd']]), filename: 'c.pdf' }, 'api', { skipAnalysis: true, libraryId: lib2 })).documentId!;
    expect((await h.inject({ method: 'POST', url: '/api/documents/merge', headers: { cookie }, payload: { ids: [a, c] } })).json().error).toMatch(/same library/);
    const viewerId = h.ctx.repos.users.create('vera', await hashPassword('vera password 1'), 'member');
    h.ctx.repos.libraries.setMember(local().ensureDefaultLibrary(), 'user', viewerId, 'viewer');
    const viewer = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(viewerId)!)}`;
    expect((await h.inject({ method: 'POST', url: `/api/documents/${a}/pages`, headers: { cookie: viewer }, payload: { pages: [{ page: 1, rotate: 90 }] } })).statusCode).toBe(403);
    const writer = { 'x-api-key': h.ctx.repos.apiKeys.create(h.ctx.repos.users.byUsername('admin')!.id, { name: 'w', scopes: ['read', 'write'] }).key };
    expect((await h.app.inject({ method: 'POST', url: '/api/documents/merge', headers: writer, payload: { ids: [a, b], deleteOriginals: true } })).statusCode).toBe(403);
    const txt = (await local().ingest(SYSTEM_SCOPE, { data: Buffer.from('Nur Text'), filename: 'n.txt' }, 'api', { skipAnalysis: true })).documentId!;
    expect((await h.inject({ method: 'POST', url: `/api/documents/${txt}/pages`, headers: { cookie }, payload: { pages: [{ page: 1, rotate: 90 }] } })).json().error).toMatch(/Only PDFs/);
  });
});
