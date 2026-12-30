/**
 * Upload option "stack": several documents in one PDF are read but not analysed, wait in a list of
 * their own, and leave it when they are split, analysed as one document or put into the trash.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analysisJson, createHarness, makeTempDir, waitFor, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import { ANALYSIS_SKIPPED_REASON, STACK_REASON } from '../../src/server/processing/engine.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import type { DocumentDetail, StackInfo, UploadResult, WatchFolder } from '../../src/shared/api.js';

let h: Harness;
let cookie: string;

beforeEach(async () => {
  h = await createHarness({ archive: 'builtin' });
  cookie = await h.login();
});
afterEach(() => h.close());

const stackPdf = makePdf([['Rechnung Reifenhandel'], ['Kontoauszug der Bank'], ['Bescheid der Stadt']]);

async function upload(data: Buffer, fields: Record<string, string>): Promise<number> {
  const b = 'xBOUNDARYx';
  const head = Object.entries(fields)
    .map(([k, v]) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
    .join('');
  const payload = Buffer.concat([
    Buffer.from(`${head}--${b}\r\nContent-Disposition: form-data; name="file"; filename="stapel.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  const res = await h.inject({ method: 'POST', url: '/api/documents/upload', headers: { cookie, 'content-type': `multipart/form-data; boundary=${b}` }, payload });
  expect(res.statusCode, res.body).toBe(200);
  const [r] = (res.json() as { results: UploadResult[] }).results;
  expect(r.status).toBe('stored');
  return r.documentId!;
}
const stacks = async (c = cookie) => (await h.inject({ method: 'GET', url: '/api/documents/stacks', headers: { cookie: c } })).json() as StackInfo[];
const read = async (id: number) => (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
const reason = (id: number) => h.ctx.repos.documents.get(id)?.reason;
const send = (url: string, payload: object = {}) => h.inject({ method: 'POST', url, headers: { cookie }, payload });

describe('upload of a stack', () => {
  it('waits unanalysed, passes only its tags on and leaves the list when it is done', async () => {
    const id = await upload(stackPdf, { stack: 'true', tags: 'Scan' });
    await h.engine.drain();
    expect(h.llm.requests).toHaveLength(0);
    expect(reason(id)).toBe(STACK_REASON);
    expect(await stacks()).toMatchObject([{ id, pages: 3, reading: false }]);
    expect((await read(id)).stack).toBe(true);

    const split = await send(`/api/documents/${id}/split`, { parts: [[1], [2, 3]], titles: ['Reifen', 'Bank'], inherit: false });
    expect(split.statusCode, split.body).toBe(200);
    const parts = (split.json() as { documents: number[] }).documents;
    const tags = (await read(id)).tags;
    expect(tags).toHaveLength(1);
    for (const p of parts) expect(await read(p)).toMatchObject({ tags, stack: false });

    // Split only in part, it is still there; the original may stay once it is done.
    expect(await stacks()).toHaveLength(1);
    expect((await send(`/api/documents/${id}/split/done`)).statusCode).toBe(200);
    expect(await stacks()).toEqual([]);
    expect(reason(id)).toBe(ANALYSIS_SKIPPED_REASON);
  });

  it('is marked before it is read, so a restart meanwhile does not analyse it', async () => {
    h.engine.pause();
    const id = await upload(stackPdf, { stack: 'true' });
    expect(reason(id)).toBe(STACK_REASON);
    h.engine.resume();
    await h.engine.drain();
    // Read again (a new version, the OCR page): it stays a stack.
    h.engine.enqueue(id, { source: 'ocr', force: true, analyze: false });
    await h.engine.drain();
    expect(reason(id)).toBe(STACK_REASON);
    expect(h.llm.requests).toHaveLength(0);
  });

  it('analyses it as one document when asked to, and a single page like any upload', async () => {
    const id = await upload(stackPdf, { stack: 'true' });
    await h.engine.drain();
    h.llm.reply(analysisJson({ title: 'Doch ein Vertrag' }));
    await send(`/api/documents/${id}/split/done`);
    await send('/api/processing/documents', { ids: [id] });
    await waitFor(async () => (await read(id)).title === 'Doch ein Vertrag');
    expect(await stacks()).toEqual([]);

    h.llm.reply(analysisJson({ title: 'Einzelblatt' }));
    const single = await upload(makePdf([['Nur eine einzige Seite Text']]), { stack: 'true' });
    await waitFor(async () => (await read(single)).title === 'Einzelblatt');
  });

  it('takes stacks from the main watch folder and the folder of a library', async () => {
    const lib = (h.ctx.archive() as LocalBackend).ensureDefaultLibrary();
    const folders = (h.ctx.archive() as LocalBackend).folders;
    const main = makeTempDir('pai-stack-main-');
    const own = makeTempDir('pai-stack-own-');
    const plain = makeTempDir('pai-stack-plain-');
    h.ctx.config.update({ archive: { builtin: { consumeDir: main, consumeStack: true } } });
    expect((await send(`/api/libraries/${lib}/intake/folders`, { path: own, stack: true, tags: ['Scanner'] })).statusCode).toBe(200);
    expect((await send(`/api/libraries/${lib}/intake/folders`, { path: plain, skipAnalysis: true })).statusCode).toBe(200);
    const list = (await h.inject({ method: 'GET', url: `/api/libraries/${lib}/intake/folders`, headers: { cookie } })).json() as WatchFolder[];
    expect(list.map((f) => [f.path, f.stack])).toEqual(expect.arrayContaining([[own, true], [plain, false]]));

    fs.writeFileSync(path.join(main, 'haupt.pdf'), stackPdf);
    fs.writeFileSync(path.join(own, 'eigen.pdf'), makePdf([['Brief der Kasse'], ['Rechnung vom Dach']]));
    fs.writeFileSync(path.join(plain, 'normal.pdf'), makePdf([['Vertrag Seite eins'], ['Vertrag Seite zwei']]));
    await folders.poll();
    expect(await folders.poll()).toBe(3);
    await h.engine.drain();
    const waiting = await stacks();
    expect(waiting.map((s) => [s.title, s.pages]).sort()).toEqual([['eigen', 2], ['haupt', 3]]);
    expect((await read(waiting.find((s) => s.title === 'eigen')!.id)).tags).toHaveLength(1);
    expect(h.llm.requests).toHaveLength(0);
  });

  it('shows stacks only to those who may split them, and none from the trash', async () => {
    const id = await upload(stackPdf, { stack: 'true' });
    const viewerId = h.ctx.repos.users.create('vera', await hashPassword('vera password 1'), 'member');
    h.ctx.repos.libraries.setMember((h.ctx.archive() as LocalBackend).ensureDefaultLibrary(), 'user', viewerId, 'viewer');
    const viewer = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(viewerId)!)}`;
    expect(await stacks(viewer)).toEqual([]);
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/split/done`, headers: { cookie: viewer }, payload: {} })).statusCode).toBe(403);
    await h.inject({ method: 'DELETE', url: `/api/documents/${id}`, headers: { cookie } });
    expect(await stacks()).toEqual([]);
  });
});
