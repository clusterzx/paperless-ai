import { afterEach, describe, expect, it, vi } from 'vitest';
import { analysisJson, createHarness, type Harness, type HarnessOptions } from '../helpers/appHarness.js';
import type { ChatRequestInfo } from '../helpers/mockLlm.js';
import { OCR_ONLY_REASON } from '../../src/server/processing/engine.js';
import type { OcrListResponse } from '../../src/shared/api.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

async function harness(opts: HarnessOptions = {}): Promise<Harness> {
  h = await createHarness(opts);
  h.llm.reply((req: ChatRequestInfo) =>
    req.user.includes('Stadtwerke')
      ? analysisJson({ title: 'Stromrechnung November 2026', correspondent: 'Stadtwerke Musterstadt', tags: ['Rechnung'], document_type: 'Rechnung' })
      : analysisJson({ title: 'Something else', tags: ['Misc'] }),
  );
  return h;
}

/** The prompts the AI received. */
const prompts = (hh: Harness) => hh.llm.chatRequests().map((r) => JSON.stringify(r.body));

async function scan(hh: Harness): Promise<number> {
  const res = await hh.inject({ method: 'POST', url: '/api/processing/scan', headers: hh.apiKeyHeaders() });
  expect(res.statusCode).toBe(200);
  await hh.engine.drain(10_000);
  return res.json().queued as number;
}

const GOOD = 'Sehr geehrte Damen und Herren, anbei erhalten Sie die Abrechnung für den Monat Oktober. Mit freundlichen Grüßen';
const GARBAGE = "Rchng Nr . l2O4 ; ' ~ | ] Mlrmstr Kpp l . ii| ,, Btrg : 4l2 ,8O EUR ~ _ ' | ; ° ¬ l1 I | ' . -- ' ; :";
const OCR_TEXT = 'Rechnung Nr. 4711 der Stadtwerke Musterstadt über 106,72 EUR vom 03.11.2026';

describe('automatic OCR before the AI analysis', () => {
  it('reads documents without or with garbled text in "poor" mode and analyses the OCR text', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'poor' } } });
    hh.paperless.addDocument({ id: 1, title: 'good.pdf', content: GOOD });
    hh.paperless.addDocument({ id: 2, title: 'garbled.pdf', content: GARBAGE });
    hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });

    expect(await scan(hh)).toBe(3);
    // Only the two bad documents were downloaded and read.
    expect(hh.ocrEngine.calls).toHaveLength(2);
    expect(hh.paperless.calls('GET', /^\/api\/documents\/\d+\/download\/$/).map((c) => c.path)).toEqual(
      expect.arrayContaining(['/api/documents/2/download/', '/api/documents/3/download/']),
    );
    expect(hh.paperless.calls('GET', '/api/documents/1/download/')).toHaveLength(0);
    // The AI saw the OCR text, not the garbage.
    expect(prompts(hh).filter((u) => u.includes(OCR_TEXT))).toHaveLength(2);
    expect(prompts(hh).some((u) => u.includes('Mlrmstr'))).toBe(false);
    // Written back (default) and then renamed by the AI pipeline.
    expect(hh.paperless.docs.get(2)!.content).toBe(OCR_TEXT);
    expect(hh.paperless.docs.get(2)!.title).toBe('Stromrechnung November 2026');
    expect(hh.ctx.repos.documents.get(2)?.status).toBe('processed');
  });

  it('reads only documents without text in "missing" mode', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'missing' } } });
    hh.paperless.addDocument({ id: 2, title: 'garbled.pdf', content: GARBAGE });
    hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });
    await scan(hh);
    expect(hh.ocrEngine.calls).toHaveLength(1);
    expect(hh.paperless.docs.get(3)!.content).toBe(OCR_TEXT);
    expect(hh.paperless.docs.get(2)!.content).toBe(GARBAGE);
  });

  it('reads every document in "always" mode but never twice for the same version', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'always', writeBack: false } } });
    hh.paperless.addDocument({ id: 1, title: 'scan.pdf', content: GARBAGE });
    hh.paperless.addDocument({ id: 4, title: 'good.pdf', content: GOOD });
    await scan(hh);
    expect(hh.ocrEngine.calls).toHaveLength(2);
    // Re-analysing the same version uses the stored OCR text.
    hh.engine.enqueue(1, { source: 'manual', force: true });
    await hh.engine.drain(10_000);
    expect(hh.ocrEngine.calls).toHaveLength(2);
    expect(prompts(hh).at(-1)).toContain(OCR_TEXT);
  });

  it('keeps the Paperless text when the OCR text does not score better', async () => {
    // GOOD scores 82, the (shorter) OCR text 72 – e.g. a clean text layer vs. a mediocre OCR run.
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'always' } } });
    hh.paperless.addDocument({ id: 4, title: 'good.pdf', content: GOOD });
    await scan(hh);
    expect(hh.ocrEngine.calls).toHaveLength(1);
    expect(hh.paperless.docs.get(4)!.content).toBe(GOOD);
    expect(hh.paperless.patches(4).some((p) => 'content' in (p.body as object))).toBe(false);
    // The AI analysed the better (existing) text.
    expect(prompts(hh)[0]).toContain('Sehr geehrte Damen und Herren');
    expect(prompts(hh)[0]).not.toContain(OCR_TEXT);
    expect(hh.ctx.repos.ocr.result(4)).toMatchObject({ status: 'done', kept_original: 1, written_back: 0, score_before: 82, score_after: 72 });
    // Not read again on the next analysis of the same version.
    hh.engine.enqueue(4, { source: 'manual', force: true });
    await hh.engine.drain(10_000);
    expect(hh.ocrEngine.calls).toHaveLength(1);
    expect(prompts(hh).at(-1)).not.toContain(OCR_TEXT);
  });

  it('does nothing automatically in manual mode or when disabled', async () => {
    for (const ocr of [{ enabled: true, mode: 'manual' as const }, { enabled: false, mode: 'always' as const }]) {
      const hh = await harness({ config: { ocr } });
      hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });
      await scan(hh);
      expect(hh.ocrEngine.calls).toHaveLength(0);
      expect(hh.ctx.repos.documents.get(3)?.reason).toMatch(/No text content/);
      await hh.close();
      h = null;
    }
  });

  it('keeps the text local when write-back is off and uses it for the analysis', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'poor', writeBack: false } } });
    hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });
    await scan(hh);
    expect(hh.paperless.docs.get(3)!.content).toBe('');
    expect(hh.paperless.patches(3).some((p) => 'content' in (p.body as object))).toBe(false);
    expect(prompts(hh)[0]).toContain(OCR_TEXT);
    expect(hh.ctx.repos.ocr.localText(3, hh.ctx.repos.ocr.result(3)!.source_modified)).toBe(OCR_TEXT);
  });

  it('continues with the Paperless text when OCR fails and never writes back an empty result', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'poor' } } });
    hh.ocrEngine.error = new Error('model download failed');
    hh.paperless.addDocument({ id: 2, title: 'garbled.pdf', content: GARBAGE });
    await scan(hh);
    expect(hh.ctx.repos.ocr.result(2)?.status).toBe('failed');
    expect(hh.ctx.repos.ocr.result(2)?.error).toContain('model download failed');
    expect(hh.ctx.repos.documents.get(2)?.status).toBe('processed');

    // Without any text a failed OCR is an error that is retried, not "no text".
    hh.paperless.addDocument({ id: 6, title: 'empty.pdf', content: '' });
    await scan(hh);
    expect(hh.ctx.repos.documents.get(6)).toMatchObject({ status: 'failed', attempts: 1 });
    expect(hh.ctx.repos.documents.get(6)?.reason).toContain('OCR failed: model download failed');

    hh.ocrEngine.error = null;
    hh.ocrEngine.text = '  ';
    hh.paperless.addDocument({ id: 5, title: 'blank.pdf', content: '' });
    await scan(hh);
    expect(hh.paperless.patches(5).some((p) => 'content' in (p.body as object))).toBe(false);
    expect(hh.ctx.repos.documents.get(5)?.reason).toBe('No text found, not even with OCR');
  });

  it('picks up documents skipped for missing text once automatic OCR is enabled', async () => {
    const hh = await harness();
    hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });
    await scan(hh);
    expect(hh.ctx.repos.documents.get(3)?.status).toBe('skipped');
    hh.ctx.config.update({ ocr: { enabled: true, mode: 'missing' } });
    expect(await scan(hh)).toBe(1);
    expect(hh.ctx.repos.documents.get(3)?.status).toBe('processed');
    // Not queued again on the next scan.
    expect(await scan(hh)).toBe(0);
  });
});

describe('OCR page API', () => {
  it('lists the text quality of all documents with counts and filters', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'manual' } } });
    hh.paperless.addDocument({ id: 1, title: 'good.pdf', content: GOOD });
    hh.paperless.addDocument({ id: 2, title: 'garbled.pdf', content: GARBAGE });
    hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });
    await hh.ocr.assessArchive();
    const cookie = await hh.login();

    const all = await hh.inject({ method: 'GET', url: '/api/ocr/documents', headers: { cookie } });
    expect(all.statusCode).toBe(200);
    const body = all.json();
    expect(body.total).toBe(3);
    expect(body.items.map((i: { id: number }) => i.id)).toEqual([3, 2, 1]); // worst first
    expect(body.items[0].quality.level).toBe('missing');
    expect(body.items[1].quality.level).toBe('poor');
    expect(body.items[2].quality.level).toBe('good');
    expect(body.counts).toMatchObject({ all: 3, needs: 2, missing: 1, poor: 1, good: 1, done: 0 });

    const needs = await hh.inject({ method: 'GET', url: '/api/ocr/documents?filter=needs&search=garb', headers: { cookie } });
    expect(needs.json().items.map((i: { id: number }) => i.id)).toEqual([2]);
  });

  it('sorts and filters the list by quality, OCR result, confidence, model and metadata (#1124)', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'manual' } } });
    const steuer = hh.paperless.addTag('Steuer').id;
    const archiv = hh.paperless.addTag('Archiv').id;
    const finanzamt = hh.paperless.addCorrespondent('Finanzamt').id;
    const bescheid = hh.paperless.addDocumentType('Bescheid').id;
    hh.paperless.addDocument({ id: 1, title: 'Alpha', content: GOOD, created: '2024-05-01', page_count: 2, tags: [archiv] });
    hh.paperless.addDocument({ id: 2, title: 'Beta', content: GARBAGE, created: '1998-03-01', page_count: 9, correspondent: finanzamt, document_type: bescheid, tags: [steuer, archiv] });
    hh.paperless.addDocument({ id: 3, title: 'Gamma', content: '', created: '2010-01-01', page_count: 1, correspondent: finanzamt });
    // Partly garbled: quality score 27 (poor).
    hh.paperless.addDocument({ id: 4, title: 'Delta', content: 'Rechnung Nr 4711 Stadtwerke Betrag 412,80 EUR ~ | ; Mlrmstr Kpp', created: '2020-01-01', page_count: 4 });
    await hh.ocr.assessArchive();
    // Results as OCR runs leave them: replaced (big and small gain), original kept, failed.
    const result = (meanScore: number, scoreBefore: number, scoreAfter: number, keptOriginal: boolean, provider: string, model: string, durationMs: number) => ({
      text: OCR_TEXT, chars: 60, pages: 1, totalPages: 1, meanScore, provider, model, durationMs, sourceModified: null, scoreBefore, scoreAfter, keptOriginal,
    });
    hh.ctx.repos.ocr.saveResult(2, result(0.84, 20, 90, false, 'cuda', 'PP-OCRv6 small', 9000));
    hh.ctx.repos.ocr.saveResult(3, result(0.99, 0, 40, false, 'cpu', 'PP-OCRv5', 2000));
    hh.ctx.repos.ocr.saveResult(1, result(0.98, 82, 72, true, 'cuda', 'PP-OCRv6 small', 4000));
    hh.ctx.repos.ocr.saveFailure(4, 'Could not read the file', null);
    hh.ctx.repos.ocr.markPdf(2, 'version', 'task-1');
    const cookie = await hh.login();
    const get = async (query: string) => {
      const res = await hh.inject({ method: 'GET', url: `/api/ocr/documents?${query}`, headers: { cookie } });
      expect(res.statusCode, res.body).toBe(200);
      return res.json() as OcrListResponse;
    };
    const ids = async (query: string) => (await get(query)).items.map((i) => i.id);

    // Metadata of the documents come with the assessment.
    const all = await get('sort=id&order=asc');
    expect(all.items[1]).toMatchObject({ id: 2, correspondent: finanzamt, documentType: bescheid, tags: [steuer, archiv], ocr: { model: 'PP-OCRv6 small', provider: 'cuda' } });
    expect(all.filteredCounts).toBeNull();
    expect(all.facets).toEqual({
      correspondents: [{ id: finanzamt, count: 2 }],
      documentTypes: [{ id: bescheid, count: 1 }],
      tags: expect.arrayContaining([{ id: archiv, count: 2 }, { id: steuer, count: 1 }]),
      providers: ['cpu', 'cuda'],
      models: ['PP-OCRv5', 'PP-OCRv6 small'],
    });

    // Sorting: each key with its own first order; documents without the value come last.
    expect(await ids('sort=score')).toEqual([3, 2, 4, 1]);
    expect(await ids('sort=title')).toEqual([1, 2, 4, 3]);
    expect(await ids('sort=title&order=desc')).toEqual([3, 4, 2, 1]);
    expect(await ids('sort=created')).toEqual([2, 3, 4, 1]);
    expect(await ids('sort=pages')).toEqual([2, 4, 1, 3]);
    expect(await ids('sort=improvement')).toEqual([2, 3, 1, 4]);
    expect(await ids('sort=confidence')).toEqual([2, 1, 3, 4]);
    expect(await ids('sort=duration')).toEqual([2, 1, 3, 4]);
    expect(await ids('sort=duration&order=asc')).toEqual([3, 1, 2, 4]);

    // Filters: OCR result, confidence, score range, device, model, searchable PDF and metadata.
    expect(await ids('result=replaced&sort=id&order=asc')).toEqual([2, 3]);
    expect(await ids('result=kept')).toEqual([1]);
    expect(await ids('result=failed')).toEqual([4]);
    expect(await ids('confidenceBelow=90')).toEqual([2]);
    expect(await ids('scoreMin=1&scoreMax=50')).toEqual([4]);
    expect(await ids('scoreMax=30&sort=id&order=asc')).toEqual([2, 3, 4]);
    expect(await ids('provider=CUDA&sort=id&order=asc')).toEqual([1, 2]);
    expect(await ids('model=PP-OCRv5')).toEqual([3]);
    expect(await ids('pdf=yes')).toEqual([2]);
    expect(await ids('pdf=no&sort=id&order=asc')).toEqual([1, 3]);
    expect(await ids(`correspondent=${finanzamt}&sort=id&order=asc`)).toEqual([2, 3]);
    expect(await ids(`documentType=${bescheid}`)).toEqual([2]);
    expect(await ids(`tag=${steuer},999`)).toEqual([2]);
    expect(await ids(`tag=${archiv}&result=replaced`)).toEqual([2]);
    // The tab counts follow the filters, the plain counts stay.
    const filtered = await get(`filter=done&tag=${archiv}`);
    expect(filtered.counts).toMatchObject({ all: 4, done: 3 });
    expect(filtered.filteredCounts).toMatchObject({ all: 2, done: 2, failed: 0 });
    expect((await hh.inject({ method: 'GET', url: '/api/ocr/documents?tag=abc', headers: { cookie } })).statusCode).toBe(400);
    expect((await hh.inject({ method: 'GET', url: '/api/ocr/documents?sort=nope', headers: { cookie } })).statusCode).toBe(400);

    // "Run OCR" for everything the list shows with its filters, e.g. all kept originals again.
    const run = await hh.inject({ method: 'POST', url: '/api/ocr/run', headers: { cookie }, payload: { query: { filter: 'done', result: 'kept' }, analyze: false } });
    expect(run.json().queued).toBe(1);
    await hh.engine.drain(10_000);
    expect(hh.ocrEngine.calls).toHaveLength(1);
    // A new result stores the model that read it.
    expect(hh.ctx.repos.ocr.result(1)!.model).toMatch(/^PP-OCRv/);

    // A change made by Paperless-AI (bulk edit) shows up on the OCR page without a new assessment.
    await hh.inject({ method: 'POST', url: '/api/documents/bulk', headers: { cookie }, payload: { ids: [4], action: 'edit', edit: { addTags: ['Steuer'] } } });
    await hh.ocr.flushMetadata();
    expect(await ids(`tag=${steuer}&sort=id&order=asc`)).toEqual([2, 4]);
  });

  it('runs OCR on request, then the AI pipeline, and can revert the text', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'manual' } } });
    hh.paperless.addDocument({ id: 2, title: 'garbled.pdf', content: GARBAGE });
    await hh.ocr.assessArchive();
    const cookie = await hh.login();

    const run = await hh.inject({ method: 'POST', url: '/api/ocr/run', headers: { cookie }, payload: { filter: 'needs' } });
    expect(run.statusCode).toBe(200);
    expect(run.json().queued).toBe(1);
    await hh.engine.drain(10_000);

    expect(hh.paperless.docs.get(2)!.content).toBe(OCR_TEXT);
    expect(hh.paperless.docs.get(2)!.title).toBe('Stromrechnung November 2026');
    const list = (await hh.inject({ method: 'GET', url: '/api/ocr/documents?filter=done', headers: { cookie } })).json();
    expect(list.items[0]).toMatchObject({ id: 2, ocr: { status: 'done', writtenBack: true, provider: 'cpu' } });
    const activity = (await hh.inject({ method: 'GET', url: '/api/documents/2/activity', headers: { cookie } })).json() as {
      kind: string;
      actor: string | null;
    }[];
    expect(activity.find((a) => a.kind === 'ocr')).toMatchObject({ actor: 'PaddleOCR (CPU)' });
    expect(list.counts.needs).toBe(0);

    // Side by side: the text before the OCR, not the (identical) current Paperless text.
    const detail = (await hh.inject({ method: 'GET', url: '/api/ocr/documents/2', headers: { cookie } })).json();
    expect(detail).toMatchObject({ id: 2, originalText: GARBAGE, ocrText: OCR_TEXT, inPaperless: true, originalQuality: { level: 'poor' } });
    expect(detail.ocrQuality.score).toBeGreaterThan(detail.originalQuality.score);

    const revert = await hh.inject({ method: 'POST', url: '/api/ocr/documents/2/revert', headers: { cookie } });
    expect(revert.statusCode).toBe(200);
    expect(hh.paperless.docs.get(2)!.content).toBe(GARBAGE);
    const again = await hh.inject({ method: 'POST', url: '/api/ocr/documents/2/revert', headers: { cookie } });
    expect(again.statusCode).toBe(422);
  });

  it('reports a requested run as busy until its AI analysis has finished', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'manual' } } });
    hh.paperless.addDocument({ id: 2, title: 'garbled.pdf', content: GARBAGE });
    hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });
    await hh.ocr.assessArchive();
    // The model answers only when released: the first document waits in its AI analysis.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    hh.llm.reply(async () => {
      await gate;
      return analysisJson({ title: 'Done', tags: ['Misc'] });
    });
    const headers = hh.apiKeyHeaders();
    const get = async (url: string) => (await hh.inject({ method: 'GET', url, headers })).json();
    expect((await hh.inject({ method: 'POST', url: '/api/ocr/run', headers, payload: { ids: [2, 3] } })).json().queued).toBe(2);

    await vi.waitFor(() => expect(hh.ctx.repos.ocr.result(2)?.status).toBe('done'));
    // Nothing is being read at this moment – but both runs are still pending (the page keeps refreshing).
    const busy = await get('/api/ocr/status');
    expect(busy).toMatchObject({ active: null, queue: 2 });
    const list = await get('/api/ocr/documents?filter=all&sort=id&order=asc');
    expect(list.items.map((i: { job: unknown }) => i.job)).toEqual([{ state: 'running' }, { state: 'queued' }]);

    release();
    await hh.engine.drain(10_000);
    expect(await get('/api/ocr/status')).toMatchObject({ active: null, queue: 0 });
    expect((await get('/api/ocr/documents?filter=all')).items.every((i: { job: unknown }) => i.job === null)).toBe(true);
  });

  it('runs only the OCR with analyze false, without an AI analysis and not picked up by a later scan', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'manual' } } });
    hh.paperless.addDocument({ id: 2, title: 'garbled.pdf', content: GARBAGE });
    const headers = hh.apiKeyHeaders();

    const run = await hh.inject({ method: 'POST', url: '/api/ocr/run', headers, payload: { ids: [2], analyze: false } });
    expect(run.json().queued).toBe(1);
    await hh.engine.drain(10_000);

    expect(hh.paperless.docs.get(2)).toMatchObject({ content: OCR_TEXT, title: 'garbled.pdf' });
    expect(hh.llm.chatRequests()).toHaveLength(0);
    expect(hh.ctx.repos.documents.get(2)).toMatchObject({ status: 'skipped', reason: OCR_ONLY_REASON });
    expect(await scan(hh)).toBe(0);
    expect(hh.llm.chatRequests()).toHaveLength(0);

    // Asked for explicitly, the analysis still runs.
    expect((await hh.inject({ method: 'POST', url: '/api/processing/documents', headers, payload: { ids: [2] } })).json()).toEqual({ queued: 1 });
    await hh.engine.drain(10_000);
    expect(hh.paperless.docs.get(2)!.title).toBe('Stromrechnung November 2026');
  });

  it('saves a kept-back OCR text on request and analyses the document again', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'always' } } });
    hh.paperless.addDocument({ id: 4, title: 'good.pdf', content: GOOD });
    await scan(hh);
    const cookie = await hh.login();
    const get = async (url: string) => (await hh.inject({ method: 'GET', url, headers: { cookie } })).json();

    const before = await get('/api/ocr/documents/4');
    expect(before).toMatchObject({ originalText: GOOD, ocrText: OCR_TEXT, inPaperless: false, ocr: { keptOriginal: true, scoreBefore: 82, scoreAfter: 72 } });
    const list = await get('/api/ocr/documents?filter=done');
    expect(list.items[0].ocr).toMatchObject({ keptOriginal: true, writtenBack: false });

    const calls = prompts(hh).length;
    expect((await hh.inject({ method: 'POST', url: '/api/ocr/documents/4/apply', headers: { cookie } })).statusCode).toBe(200);
    await hh.engine.drain(10_000);
    expect(hh.paperless.docs.get(4)!.content).toBe(OCR_TEXT);
    expect(prompts(hh).length).toBe(calls + 1);
    expect(prompts(hh).at(-1)).toContain(OCR_TEXT);
    expect(hh.ocrEngine.calls).toHaveLength(1); // analysed again, not read again
    expect(await get('/api/ocr/documents/4')).toMatchObject({ originalText: GOOD, inPaperless: true, ocr: { keptOriginal: false } });
    // Applying twice is refused; undo restores the original text.
    expect((await hh.inject({ method: 'POST', url: '/api/ocr/documents/4/apply', headers: { cookie } })).statusCode).toBe(422);
    expect((await hh.inject({ method: 'POST', url: '/api/ocr/documents/4/revert', headers: { cookie } })).statusCode).toBe(200);
    expect(hh.paperless.docs.get(4)!.content).toBe(GOOD);
  });

  it('refuses to run while OCR is disabled', async () => {
    const hh = await harness();
    hh.paperless.addDocument({ id: 3, title: 'empty.pdf', content: '' });
    const res = await hh.inject({ method: 'POST', url: '/api/ocr/run', headers: hh.apiKeyHeaders(), payload: { ids: [3] } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/OCR is disabled/);
  });

  it('uses the archived PDF when the original is not a PDF or an image', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, mode: 'missing' } } });
    hh.paperless.addDocument({
      id: 7,
      title: 'letter.docx',
      content: '',
      file: { data: Buffer.from('PK\u0003\u0004 docx'), contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      archive: Buffer.from('%PDF-1.7 archived'),
    });
    await scan(hh);
    expect(Buffer.from(hh.ocrEngine.calls[0].bytes).toString('latin1')).toContain('%PDF-1.7 archived');
  });

  it('reports the status with queue and analysis progress', async () => {
    const hh = await harness({ config: { ocr: { enabled: true } } });
    const res = await hh.inject({ method: 'GET', url: '/api/ocr/status', headers: hh.apiKeyHeaders() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ enabled: true, available: true, mode: 'poor', writeBack: true, queue: 0, active: null });
    expect(res.json().model).toEqual({ version: 'v5', size: null, label: 'PP-OCRv5', note: null });
  });

  it('uses PP-OCRv6 in the chosen size, restarts the OCR for another model and falls back to v5 for other scripts', async () => {
    const hh = await harness({ config: { ocr: { enabled: true } } });
    const { OcrService } = await import('../../src/server/ocr/service.js');
    const options: Record<string, unknown>[] = [];
    let disposed = 0;
    const service = new OcrService(hh.ctx, (o) => {
      options.push(o as unknown as Record<string, unknown>);
      return { ...hh.ocrEngine, run: hh.ocrEngine.run.bind(hh.ocrEngine), dispose: async () => void disposed++, provider: null } as never;
    });
    const engine = () => (service as unknown as { getEngine(): unknown }).getEngine();
    engine();
    expect(options[0]).toMatchObject({ language: 'latin', detector: 'mobile' });
    expect(options[0].v6).toBeUndefined();

    hh.ctx.config.update({ ocr: { modelVersion: 'v6', modelSize: 'tiny' } });
    await vi.waitFor(() => expect(disposed).toBe(1));
    engine();
    expect(options[1]).toMatchObject({ v6: 'tiny', language: 'latin' });
    expect(service.status(0).model).toEqual({ version: 'v6', size: 'tiny', label: 'PP-OCRv6 tiny', note: null });

    // Cyrillic is not read by PP-OCRv6: v5 with a note, in the API too.
    hh.ctx.config.update({ ocr: { language: 'cyrillic' } });
    engine();
    expect(options[2].v6).toBeUndefined();
    expect(service.status(0).model).toMatchObject({ version: 'v5', note: expect.stringContaining('PP-OCRv6 does not read Cyrillic') });
    const res = await hh.inject({ method: 'GET', url: '/api/ocr/status', headers: hh.apiKeyHeaders() });
    expect(res.json().model.label).toBe('PP-OCRv5');
    await service.stop();
  });

  it('gives up the memory arena of ONNX Runtime for the large variants, which would hold gigabytes after a few pages', async () => {
    const hh = await harness({ config: { ocr: { enabled: true, quality: 'balanced' } } });
    const { OcrService } = await import('../../src/server/ocr/service.js');
    const options: Record<string, unknown>[] = [];
    const service = new OcrService(hh.ctx, (o) => {
      options.push(o as unknown as Record<string, unknown>);
      return { ...hh.ocrEngine, run: hh.ocrEngine.run.bind(hh.ocrEngine), dispose: async () => undefined, provider: null } as never;
    });
    const engine = () => (service as unknown as { getEngine(): unknown }).getEngine();
    const arena = (ocr: Record<string, unknown>) => {
      hh.ctx.config.update({ ocr });
      engine();
      return options.at(-1)!.memoryArena;
    };
    expect(arena({ quality: 'balanced', modelVersion: 'v5' })).toBe(true);
    expect(arena({ quality: 'accurate' })).toBe(false);
    expect(arena({ quality: 'balanced', modelVersion: 'v6', modelSize: 'small' })).toBe(true);
    expect(arena({ modelSize: 'medium' })).toBe(false);
    // Cyrillic falls back to PP-OCRv5: the small model again.
    expect(arena({ language: 'cyrillic' })).toBe(true);
    await service.stop();
  });
});
