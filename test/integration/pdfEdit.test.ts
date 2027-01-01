/**
 * Editing PDFs: turn, remove and reorder pages as a new version (undo: the version before), split
 * into new documents, merge into one – with the metadata of the source and the rights of the caller.
 */
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf, makeScanPdf } from '../helpers/pdf.js';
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
/** How many pages the file of an OCR run had. */
const pagesRead = async (call: number) => (await PDFDocument.load(h.ocrEngine.calls[call].bytes)).getPageCount();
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
    // Asked again, the pages are not read again.
    expect((await h.inject({ method: 'POST', url, headers: { cookie } })).json()).toMatchObject({ ocr: false, blank: [], documents: [{ from: 1, to: 3 }] });
    expect(h.ocrEngine.calls).toHaveLength(1);

    const viewerId = h.ctx.repos.users.create('vera', await hashPassword('vera password 1'), 'member');
    h.ctx.repos.libraries.setMember(local().ensureDefaultLibrary(), 'user', viewerId, 'viewer');
    const viewer = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(viewerId)!)}`;
    expect((await h.inject({ method: 'POST', url, headers: { cookie: viewer } })).statusCode).toBe(403);
  });

  it.each(['0', ''])('takes pages for blank that the OCR finds nothing on, or a punch hole ("%s"), and reads them once', async (text) => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { mode: 'manual' } } });
    const cookie = await h.login();
    const id = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Rechnung der Stadtwerke'], [], []]), filename: 'scan.pdf' }, 'api', { skipAnalysis: true })).documentId!;
    Object.assign(h.ocrEngine, { pages: 2, text });
    h.llm.reply(JSON.stringify({ documents: [{ first_page: 1, title: 'A', confidence: 0.9 }] }));
    const suggest = async () => (await h.inject({ method: 'POST', url: `/api/documents/${id}/split/suggest`, headers: { cookie } })).json();
    expect(await suggest()).toMatchObject({ ocr: true, blank: [2, 3] });
    expect(await suggest()).toMatchObject({ ocr: false, blank: [2, 3] });
    // Only the pages without text went to the OCR.
    expect(h.ocrEngine.calls).toHaveLength(1);
    expect(await pagesRead(0)).toBe(2);
  });

  it('suggests with the text the OCR read when the stack came in, and reads only the pages it left out', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: true, mode: 'poor', maxPages: 2 } } });
    const cookie = await h.login();
    Object.assign(h.ocrEngine, { pages: 2, text: 'Rechnung Nr. 4711 der Stadtwerke Musterstadt' });
    const id = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([[], [], []]), filename: 'scan.pdf' }, 'api', { stack: true })).documentId!;
    await expect.poll(() => h.ctx.repos.ocr.result(id)?.status, { timeout: 10_000 }).toBe('done');
    expect(h.ocrEngine.calls).toHaveLength(1);

    Object.assign(h.ocrEngine, { pages: 1, text: 'Mahnung des Finanzamts Musterstadt' });
    let prompt = '';
    h.llm.reply((req) => {
      prompt = req.user;
      return JSON.stringify({ documents: [{ first_page: 1, title: 'A', confidence: 0.9 }, { first_page: 3, title: 'B', confidence: 0.9 }] });
    });
    const suggest = async () => (await h.inject({ method: 'POST', url: `/api/documents/${id}/split/suggest`, headers: { cookie } })).json();
    expect(await suggest()).toMatchObject({ ocr: true, blank: [], documents: [{ from: 1, to: 2 }, { from: 3, to: 3 }] });
    expect(h.ocrEngine.calls).toHaveLength(2);
    expect(await pagesRead(1)).toBe(1);
    expect(prompt).toContain('=== PAGE 2 ===\nRechnung Nr. 4711');
    expect(prompt).toContain('=== PAGE 3 ===\nMahnung des Finanzamts');
    expect(await suggest()).toMatchObject({ ocr: false });
    expect(h.ocrEngine.calls).toHaveLength(2);

    // Another version is another file, read on its own. Deleted for good, the texts are gone.
    Object.assign(h.ocrEngine, { pages: 2 });
    await h.inject({ method: 'POST', url: `/api/documents/${id}/pages`, headers: { cookie }, payload: { pages: [{ page: 2 }, { page: 1 }] } });
    await expect.poll(() => h.engine.pendingDocuments().has(id), { timeout: 10_000 }).toBe(false);
    expect(h.ocrEngine.calls).toHaveLength(3);
    expect(await suggest()).toMatchObject({ ocr: false });
    expect(prompt).toContain('=== PAGE 1 ===\nMahnung des Finanzamts');
    expect(h.ocrEngine.calls).toHaveLength(3);
    await local().deleteDocument(SYSTEM_SCOPE, id, { actor: 'system' });
    local().purge(SYSTEM_SCOPE, id, { actor: 'system' });
    expect(h.ctx.db.prepare('SELECT COUNT(*) AS c FROM ocr_page_texts').get()).toEqual({ c: 0 });
  });

  it('takes the text of the searchable PDF and reads only the pages after it', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { mode: 'manual' } } });
    const cookie = await h.login();
    const id = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([[], [], [], []]), filename: 'scan.pdf' }, 'api', { skipAnalysis: true })).documentId!;
    // Read before the texts of the pages were kept, up to page 3; page 2 is blank.
    await local().setArchivePdf(id, makePdf([['Rechnung der Stadtwerke'], [], ['Mahnung des Finanzamts'], []]), 'scan.pdf', 4, { actor: 'system' });
    h.llm.reply(JSON.stringify({ documents: [{ first_page: 1, title: 'A', confidence: 0.9 }] }));
    const res = await h.inject({ method: 'POST', url: `/api/documents/${id}/split/suggest`, headers: { cookie } });
    expect(res.json(), res.body).toMatchObject({ ocr: true, blank: [2] });
    expect(h.ocrEngine.calls).toHaveLength(1);
    expect(await pagesRead(0)).toBe(1);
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
    const b = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Nachtrag zum Vertrag vom dritten Mai, mit allen Anlagen']]), filename: 'b.pdf' }, 'api', { skipAnalysis: true, title: 'Teil B', tags: ['Nachtrag'] })).documentId!;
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

describe('editing scans whose text is not in the PDF (#1216)', () => {
  const PAGES = 'Seite eins Mietvertrag Musterstadt\n\nSeite zwei Nebenkosten im Jahr\n\nSeite drei Unterschrift der Parteien';
  const OCR_OFF = { ocr: { enabled: false } };
  let n = 0;
  /** A document as it comes from Paperless-ngx: the text is stored, the PDF has none. */
  async function imported(title: string, text = PAGES, source: 'import' | 'ocr' | 'manual' = 'import', tags: string[] = []) {
    // Every scan looks a little different: the same pages would be a duplicate.
    const data = Buffer.from(makeScanPdf(3).toString('latin1').replaceAll('72 740 300', `72 740 ${300 + ++n}`), 'latin1');
    const id = (await local().ingest(SYSTEM_SCOPE, { data, filename: `${title}.pdf` }, 'api', { skipAnalysis: true, title, tags })).documentId!;
    await h.engine.drain();
    local().setText(id, 1, text, source);
    local().refreshFts(id);
    return id;
  }
  const doc = async (cookie: string, id: number) => (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
  const edit = async (cookie: string, url: string, payload: Record<string, unknown>) => {
    const res = await h.inject({ method: 'POST', url: `/api/documents/${url}`, headers: { cookie }, payload });
    expect(res.statusCode, res.body).toBe(200);
    await h.engine.drain();
    return res.json() as { documents: number[]; documentId: number; text: string };
  };
  const found = async (q: string) => (await local().queryDocuments(SYSTEM_SCOPE, { filter: { query: q }, limit: 50 })).results.map((d) => d.id);

  it.each(['import', 'ocr', 'manual'] as const)('reads the pages again after removing and splitting, also with the OCR off (text: %s)', async (source) => {
    h = await createHarness({ archive: 'builtin', config: OCR_OFF });
    const cookie = await h.login();
    const a = await imported('Removed', PAGES, source);
    const b = await imported('Split', PAGES, source);
    expect(h.ocrEngine.calls).toHaveLength(0);

    expect((await edit(cookie, `${a}/pages`, { pages: [{ page: 1 }, { page: 2 }] })).text).toBe('reading');
    expect(h.ocrEngine.calls).toHaveLength(1);
    const text = (await doc(cookie, a)).content;
    expect(text.length).toBeGreaterThan(20);
    expect(text).not.toContain('Unterschrift');

    const split = await edit(cookie, `${b}/split`, { parts: '1, 2-3' });
    expect(split.text).toBe('reading');
    expect(h.ocrEngine.calls).toHaveLength(3);
    for (const id of split.documents) expect((await doc(cookie, id)).content).toBe(text);
    expect(await found('Stadtwerke')).toEqual(expect.arrayContaining([a, ...split.documents]));
    // Only read: nothing went to the AI, and the source keeps its text.
    expect(h.llm.chatRequests()).toHaveLength(0);
    expect((await doc(cookie, b)).content).toBe(PAGES);
  });

  it('keeps the text of turned pages and joins the texts of merged documents without OCR', async () => {
    h = await createHarness({ archive: 'builtin', config: OCR_OFF });
    const cookie = await h.login();
    const a = await imported('A');
    const b = await imported('B', 'Nachtrag zum Vertrag aus dem Archiv');
    const c = (await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Digitaler Anhang']]), filename: 'c.pdf' }, 'api', { skipAnalysis: true })).documentId!;
    expect((await edit(cookie, `${a}/pages`, { pages: [{ page: 1, rotate: 90 }, { page: 2 }, { page: 3 }] })).text).toBe('kept');
    expect((await doc(cookie, a)).content).toBe(PAGES);

    const { documentId } = await edit(cookie, 'merge', { ids: [a, b, c] });
    const text = (await doc(cookie, documentId)).content;
    for (const part of ['Mietvertrag', 'Unterschrift', 'Nachtrag', 'Digitaler Anhang']) expect(text).toContain(part);
    expect(text.indexOf('Unterschrift')).toBeLessThan(text.indexOf('Nachtrag'));
    expect(text.indexOf('Nachtrag')).toBeLessThan(text.indexOf('Digitaler'));
    expect(await found('Nachtrag')).toEqual(expect.arrayContaining([b, documentId]));
    expect(h.ocrEngine.calls).toHaveLength(0);
  });

  it('reads nothing when the PDF has the text itself', async () => {
    h = await createHarness({ archive: 'builtin', config: OCR_OFF });
    const cookie = await h.login();
    const id = await threePages();
    local().setText(id, 1, (await doc(cookie, id)).content, 'import');
    expect((await edit(cookie, `${id}/pages`, { pages: [{ page: 2 }, { page: 1 }] })).text).toBe('kept');
    expect((await edit(cookie, `${id}/split`, { parts: '1, 2' })).text).toBe('kept');
    expect(h.ocrEngine.calls).toHaveLength(0);
  });

  it('does not send the pages to a vision model that is switched off or must not have the document', async () => {
    const vision = { engine: 'vision', vision: { provider: 'openai', model: 'gpt-4o' } } as const;
    h = await createHarness({ archive: 'builtin', config: { ...OCR_OFF, processing: { automatic: true, excludeTags: ['Privat'] } } });
    const cookie = await h.login();
    const a = await imported('A');
    const b = await imported('B', PAGES, 'import', ['Privat']);
    const remove = { pages: [{ page: 1 }, { page: 2 }] };
    h.ctx.config.update({ ocr: { enabled: false, engine: 'vision', vision: { ...vision.vision, url: h.llm.openaiUrl } } });
    expect((await edit(cookie, `${a}/pages`, remove)).text).toBe('missing');
    h.ctx.config.update({ ocr: { enabled: true, mode: 'manual' } });
    expect((await edit(cookie, `${b}/pages`, remove)).text).toBe('missing');
    expect(h.llm.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
    // The version before still has the text.
    await h.inject({ method: 'POST', url: `/api/documents/${a}/versions/1/activate`, headers: { cookie } });
    expect((await doc(cookie, a)).content).toBe(PAGES);
  });

  it('is no request for an analysis: the rules for new documents still apply', async () => {
    h = await createHarness({ archive: 'builtin', config: { ...OCR_OFF, processing: { automatic: false } } });
    const cookie = await h.login();
    // Every new version is analysed again, but automatic processing is off.
    h.ctx.repos.libraries.update(local().ensureDefaultLibrary(), { settings: { reanalyzeOnNewVersion: true } });
    const waiting = (await local().ingest(SYSTEM_SCOPE, { data: makeScanPdf(3), filename: 'w.pdf' }, 'upload', {})).documentId!;
    await h.engine.drain();
    local().setText(waiting, 1, PAGES, 'ocr');
    expect((await edit(cookie, `${waiting}/pages`, { pages: [{ page: 1 }, { page: 2 }] })).text).toBe('reading');
    expect(h.ocrEngine.calls).toHaveLength(1);
    expect(h.llm.chatRequests()).toHaveLength(0);
    // It goes on waiting for a scan.
    expect(h.ctx.repos.documents.get(waiting)).toBeUndefined();
  });
});
