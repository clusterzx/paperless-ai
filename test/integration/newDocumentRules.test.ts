/**
 * New documents of the built-in archive follow the rules of the automatic processing (#1213): they
 * are stored and read, but go to the AI only when it is on, a trigger tag is set (if asked for) and
 * no exclude tag is. Whoever asks for a document gets it analysed all the same.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { analysisJson, createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';
import type { ChatRequestInfo } from '../helpers/mockLlm.js';
import { makePdf, makeScanPdf } from '../helpers/pdf.js';
import type { AppConfig, DeepPartial } from '../../src/server/config/schema.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { emptyOverrides } from '../../src/shared/promptRules.js';
import type { WorkflowDefinition } from '../../src/shared/workflows.js';

let h: Harness;
afterEach(() => h.close());

const local = () => h.ctx.archive() as LocalBackend;
const requests = () => h.llm.chatRequests().length;
const state = (id: number) => h.ctx.repos.documents.get(id);
const settle = async () => {
  await h.workflows.drain();
  await h.engine.drain();
  await h.workflows.drain();
};

async function start(processing: DeepPartial<AppConfig['processing']>, config: DeepPartial<AppConfig> = {}): Promise<void> {
  h = await createHarness({ archive: 'builtin', config: { ...config, processing } });
  h.llm.reply(() => analysisJson({ title: 'AI title' }));
}

const letter = (n: string) => makePdf([[`Letter ${n} of the city`, 'about the parking permit for 2026']]);
async function add(
  n: string,
  hints: { tags?: string[]; skipAnalysis?: boolean; prompt?: string } = {},
  data = letter(n),
): Promise<number> {
  const res = await local().ingest(SYSTEM_SCOPE, { data, filename: `${n}.pdf` }, 'upload', hints);
  expect(res.status, res.reason).toBe('stored');
  return res.documentId!;
}
const setTags = async (id: number, tags: string[]) => {
  const res = await h.inject({ method: 'PATCH', url: `/api/documents/${id}`, headers: h.apiKeyHeaders(), payload: { tags } });
  expect(res.statusCode, res.body).toBe(200);
};
async function addVersion(id: number, n: string): Promise<void> {
  const boundary = 'versionboundary';
  const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${n}.pdf"\r\nContent-Type: application/pdf\r\n\r\n`;
  const res = await h.inject({
    method: 'POST',
    url: `/api/documents/${id}/versions`,
    headers: { ...h.apiKeyHeaders(), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(head), letter(n), Buffer.from(`\r\n--${boundary}--\r\n`)]),
  });
  expect(res.statusCode, res.body).toBe(200);
}
const workflow = async (actions: WorkflowDefinition['actions']) => {
  const payload: WorkflowDefinition = {
    name: 'New documents',
    enabled: true,
    libraryId: null,
    trigger: { type: 'document.added' },
    conditions: { op: 'all', items: [] },
    actions,
    stopAfterMatch: false,
    allowedLibraries: [],
  };
  const res = await h.inject({ method: 'POST', url: '/api/workflows', headers: { cookie: await h.login() }, payload });
  expect(res.statusCode, res.body).toBe(200);
};

describe('automatic processing switched off', () => {
  it('stores and reads a new document without the AI, and the next scan finds it', async () => {
    await start({ automatic: false });
    const id = await add('a');
    // A scan without a text layer is read by the built-in OCR: the search finds it.
    const scan = await add('scan', {}, makeScanPdf());
    await settle();
    expect(requests()).toBe(0);
    expect(h.ocrEngine.calls).toHaveLength(1);
    expect((await local().getDocument(SYSTEM_SCOPE, scan)).content).toContain('Rechnung Nr. 4711');
    // No state: it counts as not processed yet, like a document of Paperless-ngx.
    expect([state(id), state(scan)]).toEqual([undefined, undefined]);

    expect(await h.engine.scan()).toBe(2);
    await settle();
    expect(requests()).toBe(2);
    expect(state(id)?.status).toBe('processed');
    expect(h.ocrEngine.calls).toHaveLength(1);
  });

  it('also holds for the watch folder and for a prompt sent with the upload', async () => {
    await start({ automatic: false });
    const dir = makeTempDir();
    h.ctx.config.update({ archive: { builtin: { consumeDir: dir, consumeAfter: 'delete' } } });
    fs.writeFileSync(path.join(dir, 'note.txt'), 'A note about the parking permit');
    for (let i = 0; i < 3; i++) await local().folders.poll();
    await add('b', { prompt: 'Read this letter.' });
    await settle();
    expect((h.ctx.db.prepare('SELECT COUNT(*) AS c FROM lib_documents').get() as { c: number }).c).toBe(2);
    expect(requests()).toBe(0);
  });

  describe('with a vision model for OCR, which is an AI as well', () => {
    const VISION = 'vision-model';
    const models = () => h.llm.chatRequests().map((r) => (r.body as { model: string }).model);
    async function vision(automatic: boolean, onPage: () => void = () => undefined): Promise<void> {
      await start({ automatic });
      h.ctx.config.update({ ocr: { engine: 'vision', vision: { provider: 'openai', url: h.llm.openaiUrl, model: VISION } } });
      h.llm.reply((req: ChatRequestInfo) => {
        if (req.body.model !== VISION) return analysisJson({ title: 'AI title' });
        onPage();
        return 'Letter of the city about the parking permit for 2026, read by the model';
      });
    }

    it('does not send the pages of a new document either, until someone asks', async () => {
      await vision(false);
      const id = await add('scan', {}, makeScanPdf());
      await settle();
      expect(models()).toEqual([]);
      h.engine.enqueue(id, { source: 'manual', force: true });
      await settle();
      expect(models()).toEqual([VISION, 'test-model']);
      expect(state(id)?.status).toBe('processed');
    });

    it('stops documents that are read and wait for the analysis when it is switched off', async () => {
      await vision(true, () => h.ctx.config.update({ processing: { automatic: false } }));
      const id = await add('scan', {}, makeScanPdf());
      await settle();
      expect(models()).toEqual([VISION]);
      expect(state(id)).toBeUndefined();
    });
  });

  it('analyses a document someone asks for while it waits', async () => {
    await start({ automatic: false });
    h.engine.pause();
    const asked = await add('c');
    const scanned = await add('d');
    h.engine.enqueue(asked, { source: 'manual', force: true });
    h.engine.resume();
    await settle();
    expect(requests()).toBe(1);
    expect([state(asked)?.status, state(scanned)?.status]).toEqual(['processed', undefined]);

    // "Scan now" while a new document still waits counts for it as well.
    h.engine.pause();
    const late = await add('e');
    await h.engine.scan();
    h.engine.resume();
    await settle();
    expect([state(scanned)?.status, state(late)?.status]).toEqual(['processed', 'processed']);
  });

  it('only reads a waiting document when only its text is asked for', async () => {
    await start({ automatic: false });
    h.engine.pause();
    const id = await add('q');
    h.engine.enqueue(id, { source: 'ocr', force: true, ocr: true, analyze: false });
    h.engine.resume();
    await settle();
    expect(h.ocrEngine.calls).toHaveLength(1);
    expect(requests()).toBe(0);
  });

  it('follows the workflows: "analyse" does, "read with OCR" only reads', async () => {
    await start({ automatic: false });
    await workflow([{ type: 'run_ocr' }]);
    const read = await add('f');
    await settle();
    expect(h.ocrEngine.calls).toHaveLength(1);
    expect(requests()).toBe(0);
    expect(state(read)).toBeUndefined();

    await workflow([{ type: 'analyze', prompt: null, overrides: emptyOverrides() }]);
    const analysed = await add('g');
    await settle();
    expect(requests()).toBe(1);
    expect(state(analysed)?.status).toBe('processed');
  });

  it('keeps new versions from the AI, and the analysis there is', async () => {
    await start({ automatic: true });
    const lib = local().ensureDefaultLibrary();
    const settings = h.ctx.repos.libraries.get(lib)!.settings;
    h.ctx.repos.libraries.update(lib, { settings: { ...settings, reanalyzeOnNewVersion: true } });
    const id = await add('h');
    await settle();
    expect(requests()).toBe(1);
    h.ctx.config.update({ processing: { automatic: false } });
    const waiting = await add('i');
    await settle();
    for (const doc of [id, waiting]) await addVersion(doc, `new ${doc}`);
    await settle();
    expect(requests()).toBe(1);
    expect(state(id)?.status).toBe('processed');
    expect(state(waiting)).toBeUndefined();

    // On again: the new version is analysed, and the scan finds the document that waited.
    h.ctx.config.update({ processing: { automatic: true } });
    await addVersion(id, 'newest');
    await settle();
    expect(requests()).toBe(2);
    expect(await h.engine.scan()).toBe(1);
    await settle();
    expect(state(waiting)?.status).toBe('processed');
  });

  it('leaves a document that is not to be analysed out of later scans', async () => {
    await start({ automatic: false });
    const id = await add('j', { skipAnalysis: true });
    await settle();
    expect(state(id)?.status).toBe('skipped');
    expect(await h.engine.scan()).toBe(0);
  });
});

describe('only documents with specific tags', () => {
  it('sends a new document with one of the tags, others once they get it', async () => {
    await start({ automatic: true, onlyTagged: true, tags: ['ai-yes', 'letters'] });
    const without = await add('k');
    const withTag = await add('l', { tags: ['AI-yes'] });
    await settle();
    expect(requests()).toBe(1);
    expect(state(withTag)?.status).toBe('processed');
    expect(state(without)).toBeUndefined();

    expect(await h.engine.scan()).toBe(0);
    await setTags(without, ['letters']);
    expect(await h.engine.scan()).toBe(1);
    await settle();
    expect(state(without)?.status).toBe('processed');
  });

  it('takes the tag a workflow sets on the new document', async () => {
    await start({ automatic: true, onlyTagged: true, tags: ['ai-yes'] });
    await workflow([{ type: 'add_tags', names: ['ai-yes'] }]);
    const id = await add('m');
    await settle();
    expect(state(id)?.status).toBe('processed');
  });
});

describe('exclude tags', () => {
  it('keeps a new document with the tag from the AI, also when the tag is new', async () => {
    await start({ automatic: true, excludeTags: ['no-ai'] });
    // The list of tags is kept for a minute: "no-ai" comes with the upload and is not in it yet.
    await h.ctx.metadata(local().ensureDefaultLibrary()).snapshot(true);
    const id = await add('n', { tags: ['no-ai'] });
    const other = await add('o', { tags: ['letters'] });
    await settle();
    expect(requests()).toBe(1);
    expect(state(other)?.status).toBe('processed');
    expect(state(id)).toMatchObject({ status: 'skipped', reason: 'Has the exclude tag "no-ai"' });
    expect(await h.engine.scan()).toBe(0);

    // No longer an exclude tag: the next scan takes it, although the document did not change.
    h.ctx.config.update({ processing: { excludeTags: ['private'] } });
    expect(await h.engine.scan()).toBe(1);
    await settle();
    expect(state(id)?.status).toBe('processed');
  });

  it('wins over the trigger tag and over a scan, not over someone who asks', async () => {
    await start({ automatic: true, onlyTagged: true, tags: ['ai-yes'], excludeTags: ['no-ai'] });
    h.engine.pause();
    const id = await add('p', { tags: ['ai-yes', 'no-ai'] });
    h.engine.enqueue(id, { source: 'scan' });
    h.engine.resume();
    await settle();
    expect(requests()).toBe(0);
    const res = await h.inject({
      method: 'POST',
      url: '/api/processing/documents',
      headers: h.apiKeyHeaders(),
      payload: { ids: [id] },
    });
    expect(res.json()).toEqual({ queued: 1 });
    await settle();
    expect(state(id)?.status).toBe('processed');
  });
});
