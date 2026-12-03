/**
 * Companion mode: uploads forwarded to Paperless-ngx are followed through its consumption task and
 * reported like the built-in archive does (/api/intake, intake events).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import type { PaperlessBackend } from '../../src/server/backend/paperless.js';
import type { IntakeEvent } from '../../src/server/events.js';
import type { UploadResult } from '../../src/shared/api.js';

interface IntakeItem {
  id: number;
  status: string;
  documentId: number | null;
  newDocumentId: number | null;
  error: string | null;
  filename: string | null;
}

let h: Harness;
let cookie: string;

beforeAll(async () => {
  h = await createHarness();
  cookie = await h.login();
});
afterAll(() => h.close());
beforeEach(() => {
  h.paperless.consume = () => 'consume';
  h.paperless.deleteDuplicates = false;
});

async function upload(filename: string, content: string, headers: Record<string, string> = {}, harness = h): Promise<UploadResult> {
  const boundary = '----forwarded';
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n${content}\r\n--${boundary}--\r\n`;
  const res = await harness.inject({ method: 'POST', url: '/api/documents/upload', headers: { cookie: harness === h ? cookie : await harness.login(), 'content-type': `multipart/form-data; boundary=${boundary}`, ...headers }, payload: body });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { results: UploadResult[] }).results[0];
}

/** One polling round of the task tracker, then the intake record. */
async function outcome(intakeId: number, harness = h): Promise<IntakeItem> {
  await (harness.ctx.archive() as PaperlessBackend).forwarded!.check();
  const res = await harness.inject({ method: 'GET', url: `/api/intake?ids=${intakeId}`, headers: { cookie: harness === h ? cookie : await harness.login() } });
  expect(res.statusCode, res.body).toBe(200);
  const [item] = res.json() as IntakeItem[];
  return item;
}

describe('forwarded uploads', () => {
  it('reports the document Paperless-ngx made of the upload', async () => {
    const r = await upload('letter.pdf', '%PDF-1.4 letter');
    expect(r).toMatchObject({ status: 'forwarded', taskId: expect.stringMatching(/^task-/) });
    expect(r.intakeId).toEqual(expect.any(Number));
    const item = await outcome(r.intakeId!);
    expect(item).toMatchObject({ status: 'stored', documentId: h.paperless.uploads.at(-1)!.documentId, filename: 'letter.pdf' });
  });

  it('reports a failed consumption with the reason', async () => {
    h.paperless.consume = () => ({ fail: 'broken.pdf: Error occurred while consuming document: not a PDF' });
    const r = await upload('broken.pdf', 'garbage');
    expect(await outcome(r.intakeId!)).toMatchObject({ status: 'failed', documentId: null, error: expect.stringContaining('not a PDF') });
  });

  it('reports a duplicate Paperless-ngx 3.x consumed anyway: the existing and the new document', async () => {
    const first = await upload('invoice.pdf', '%PDF-1.4 invoice 42');
    const original = (await outcome(first.intakeId!)).documentId!;
    const again = await upload('invoice-copy.pdf', '%PDF-1.4 invoice 42');
    const copy = h.paperless.uploads.at(-1)!.documentId;
    expect(copy).not.toBe(original);
    expect(await outcome(again.intakeId!)).toMatchObject({ status: 'duplicate', documentId: original, newDocumentId: copy });
  });

  it('keeps the original stored when its copy arrives before the original is checked', async () => {
    const first = await upload('memo.pdf', '%PDF-1.4 memo');
    const again = await upload('memo.pdf', '%PDF-1.4 memo');
    const [a, b] = [await outcome(first.intakeId!), await outcome(again.intakeId!)];
    expect(a).toMatchObject({ status: 'stored' });
    expect(b).toMatchObject({ status: 'duplicate', documentId: a.documentId });
  });

  it('reports a duplicate Paperless-ngx refused (CONSUMER_DELETE_DUPLICATES)', async () => {
    const first = await upload('contract.pdf', '%PDF-1.4 contract');
    const original = (await outcome(first.intakeId!)).documentId!;
    h.paperless.deleteDuplicates = true;
    const again = await upload('contract.pdf', '%PDF-1.4 contract');
    expect(await outcome(again.intakeId!)).toMatchObject({ status: 'duplicate', documentId: original, newDocumentId: null, error: expect.stringContaining('duplicate') });
  });

  it('stays pending until the task is done', async () => {
    h.paperless.consume = () => 'pending';
    const r = await upload('slow.pdf', '%PDF-1.4 slow');
    expect(await outcome(r.intakeId!)).toMatchObject({ status: 'pending', documentId: null });
    const doc = h.paperless.finishTask(r.taskId!, 'slow.pdf');
    expect(await outcome(r.intakeId!)).toMatchObject({ status: 'stored', documentId: doc.id });
  });

  it('sends an upload with the same Idempotency-Key once', async () => {
    h.paperless.consume = () => 'pending';
    const before = h.paperless.tasks.size;
    const a = await upload('once.pdf', '%PDF-1.4 once', { 'idempotency-key': 'k-1' });
    const b = await upload('once.pdf', '%PDF-1.4 once', { 'idempotency-key': 'k-1' });
    expect(b).toMatchObject({ status: 'forwarded', intakeId: a.intakeId, taskId: a.taskId });
    expect(h.paperless.tasks.size).toBe(before + 1);
    const doc = h.paperless.finishTask(a.taskId!, 'once.pdf');
    await outcome(a.intakeId!);
    expect(await upload('once.pdf', '%PDF-1.4 once', { 'idempotency-key': 'k-1' })).toMatchObject({ status: 'stored', documentId: doc.id, intakeId: a.intakeId });
    expect(h.paperless.tasks.size).toBe(before + 1);
  });

  it('emits intake events for the attempt and its outcome', async () => {
    const events: IntakeEvent[] = [];
    const off = h.ctx.events.onIntake((e) => events.push(e));
    try {
      const r = await upload('evented.pdf', '%PDF-1.4 evented');
      await outcome(r.intakeId!);
      expect(events.map((e) => [e.intakeId, e.status])).toEqual([
        [r.intakeId, 'pending'],
        [r.intakeId, 'stored'],
      ]);
      expect(events[1]).toMatchObject({ documentId: h.paperless.uploads.at(-1)!.documentId, filename: 'evented.pdf' });
    } finally {
      off();
    }
  });
});

describe('forwarded uploads with Paperless-ngx 2.x (API 9)', () => {
  let h2: Harness;
  beforeAll(async () => {
    h2 = await createHarness({ paperless: { minVersion: 9, maxVersion: 9 } });
  });
  afterAll(() => h2.close());

  it('reads the document from related_document', async () => {
    const r = await upload('old.pdf', '%PDF-1.4 old', {}, h2);
    expect(await outcome(r.intakeId!, h2)).toMatchObject({ status: 'stored', documentId: h2.paperless.uploads.at(-1)!.documentId });
  });

  it('reports a duplicate from the failed task', async () => {
    const first = await upload('dup.pdf', '%PDF-1.4 dup', {}, h2);
    const original = (await outcome(first.intakeId!, h2)).documentId!;
    const again = await upload('dup.pdf', '%PDF-1.4 dup', {}, h2);
    expect(await outcome(again.intakeId!, h2)).toMatchObject({ status: 'duplicate', documentId: original });
  });
});
