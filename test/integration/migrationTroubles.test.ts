/**
 * The move from Paperless-ngx when something goes wrong: a pause, a restart or a full disk in the
 * middle, documents that cannot be read, a Paperless-ngx that suddenly shows nothing.
 */
import fs from 'node:fs';
import { randomBytes, createHash } from 'node:crypto';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { BlobStore } from '../../src/server/archive/blobs.js';
import { MigrationService } from '../../src/server/migration/service.js';
import type { MigrationStatus } from '../../src/shared/migration.js';
import { createHarness, waitFor, type Harness, type HarnessOptions } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';

let h: Harness;
let cookie: string;
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.close();
});

const COUNT = 12;
const strategy = { kind: 'single' as const, libraryName: 'Archiv' };
const options = { archived: false, createUsers: false, concurrency: 1, analyze: false };
const post = (url: string, payload?: unknown) =>
  h.inject({ method: 'POST', url, headers: { cookie }, ...(payload ? { payload: payload as object } : {}) });
const status = async () =>
  (await h.inject({ method: 'GET', url: '/api/migration/status', headers: { cookie } })).json() as MigrationStatus;
const stopped = async () => {
  await waitFor(async () => !(await status()).running);
  return status();
};
const count = (sql: string) => (h.ctx.db.prepare(sql).get() as { c: number }).c;
const documents = () => count('SELECT COUNT(*) AS c FROM lib_documents WHERE deleted_at IS NULL');
const notes = () => count('SELECT COUNT(*) AS c FROM lib_document_notes');

async function seed(opts?: HarnessOptions) {
  h = await createHarness(opts);
  cookie = await h.login();
  h.paperless.user = { id: 1, username: 'paperless-admin', is_superuser: true };
  h.paperless.users = [{ id: 1, username: 'paperless-admin', is_superuser: true }];
  for (let i = 1; i <= COUNT; i++)
    h.paperless.addDocument({
      id: i,
      title: `Document ${i}`,
      content: `Text of document ${i}`,
      owner: null,
      created: '2024-01-01',
      notes: [{ id: i, note: `Note ${i}`, created: '2024-04-02T10:00:00Z', user: 1 }],
      file: { data: makePdf([[`Document ${i}`]]), contentType: 'application/pdf' },
    });
}
/** Called before each download of a file. */
function onDownload(fn: (id: number, nth: number) => void) {
  let nth = 0;
  h.paperless.intercept = (req) => {
    const m = /\/api\/documents\/(\d+)\/download\//.exec(req.path);
    if (m) fn(Number(m[1]), ++nth);
    return undefined;
  };
}

describe('the move from Paperless-ngx, interrupted', () => {
  it('has the notes of all documents after a pause', async () => {
    await seed();
    onDownload((_id, nth) => void (nth === 5 && post('/api/migration/pause')));
    await post('/api/migration/start', { strategy, options });
    expect((await stopped()).state).toBe('paused');
    expect(documents()).toBeLessThan(COUNT);
    await post('/api/migration/resume');
    expect((await stopped()).state).toBe('imported');
    expect(documents()).toBe(COUNT);
    expect(notes()).toBe(COUNT);
  });

  it('switches only when every document is there', async () => {
    await seed();
    onDownload((_id, nth) => void (nth === 3 && post('/api/migration/pause')));
    await post('/api/migration/start', { strategy, options });
    expect((await stopped()).state).toBe('paused');
    h.paperless.intercept = null;
    // Paused with most documents still missing: they are imported first.
    const res = await post('/api/migration/cutover', {});
    expect(res.statusCode, res.body).toBe(200);
    expect(documents()).toBe(COUNT);
  });

  it('asks before it leaves documents behind', async () => {
    await seed();
    h.paperless.intercept = (req) =>
      /\/api\/documents\/7\/download\//.test(req.path) ? { status: 500, body: { detail: 'broken' } } : undefined;
    await post('/api/migration/start', { strategy, options });
    expect((await stopped()).counts).toMatchObject({ imported: COUNT - 1, failed: 1 });
    const refused = await post('/api/migration/cutover', {});
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toMatch(/1 document/);
    expect((await status()).mode).toBe('paperless');
    const res = await post('/api/migration/cutover', { leaveFailed: true });
    expect(res.statusCode, res.body).toBe(200);
    expect((await status()).mode).toBe('builtin');
  });

  it('goes on after a restart in the middle', async () => {
    await seed();
    const first = new MigrationService(h.ctx);
    onDownload((_id, nth) => void (nth === 5 && first.close()));
    await first.start(strategy, options);
    await first.wait();
    expect(documents()).toBeLessThan(COUNT);
    const second = new MigrationService(h.ctx);
    second.continueInterrupted();
    await second.wait();
    expect(second.status()).toMatchObject({ state: 'imported', counts: { imported: COUNT, failed: 0 } });
    expect(notes()).toBe(COUNT);
    await second.close();
  });

  it('stays paused after a restart when someone paused it', async () => {
    await seed();
    const first = new MigrationService(h.ctx);
    onDownload((_id, nth) => void (nth === 5 && first.pause()));
    await first.start(strategy, options);
    await first.wait();
    const second = new MigrationService(h.ctx);
    second.continueInterrupted();
    await second.wait();
    expect(second.status()).toMatchObject({ state: 'paused', running: false });
    await second.close();
  });

  it('stops at a full disk instead of trying every document three times, and goes on later', async () => {
    await seed();
    let downloads = 0;
    onDownload(() => void downloads++);
    const spy = vi
      .spyOn(BlobStore.prototype, 'putBytes')
      .mockRejectedValue(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
    await post('/api/migration/start', { strategy, options });
    const s = await stopped();
    expect(s).toMatchObject({
      state: 'failed',
      counts: { imported: 0, failed: 0, pending: COUNT },
      problem: expect.stringMatching(/ENOSPC/),
    });
    expect(downloads).toBeLessThanOrEqual(2);
    spy.mockRestore();
    await post('/api/migration/resume');
    expect(await stopped()).toMatchObject({ state: 'imported', counts: { imported: COUNT, failed: 0 }, problem: null });
  });

  it('does not empty the archive when Paperless-ngx suddenly shows (almost) nothing', async () => {
    await seed();
    await post('/api/migration/start', { strategy, options });
    await stopped();
    const docs = new Map(h.paperless.docs);
    for (const id of docs.keys()) if (id > 1) h.paperless.docs.delete(id);
    const res = await post('/api/migration/sync');
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ deleted: 0, missing: COUNT - 1 });
    expect(documents()).toBe(COUNT);
    // A few deleted documents are deletions.
    for (const [id, d] of docs) if (id > 2) h.paperless.docs.set(id, d);
    expect((await post('/api/migration/sync')).json()).toMatchObject({ deleted: 1, missing: 0 });
    expect(documents()).toBe(COUNT - 1);
  });

  it('removes only its own files when it is discarded', async () => {
    await seed();
    await post('/api/migration/start', { strategy, options });
    await stopped();
    // A file no database row knows, e.g. of another database of the same folder (#1181).
    const root = path.join(h.ctx.dataDir, 'library', 'blobs');
    const data = randomBytes(100);
    const sha = createHash('sha256').update(data).digest('hex');
    const file = path.join(root, sha.slice(0, 2), sha.slice(2, 4), sha);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    expect((await post('/api/migration/discard')).statusCode).toBe(200);
    const left = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /[0-9a-f]{64}$/.test(f));
    expect(left.map((f) => path.basename(f))).toEqual([sha]);
  });

  it('imports with new ids and keeps every file, also while the archive cleans up', async () => {
    await seed({ archive: 'builtin' });
    const local = h.ctx.archive() as LocalBackend;
    const real = local.blobs.putBytes.bind(local.blobs);
    vi.spyOn(local.blobs, 'putBytes').mockImplementation(async (data) => {
      const blob = await real(data);
      await Promise.resolve().then(() => local.maintenance.collectBlobs());
      return blob;
    });
    await post('/api/migration/start', { strategy, options });
    expect((await stopped()).counts).toMatchObject({ imported: COUNT, failed: 0 });
    const shas = h.ctx.db.prepare('SELECT blob_sha256 AS s FROM lib_document_files').all() as { s: string }[];
    expect(shas).toHaveLength(COUNT);
    expect(shas.filter((r) => !local.blobs.has(r.s))).toEqual([]);
  });
});

describe('a switch by 4.13.1 before all documents were imported', () => {
  it.each(['resume', 'sync'])('brings in the others with "%s" and keeps what was changed since', async (how) => {
    await seed();
    await post('/api/migration/start', { strategy, options });
    await stopped();
    h.ctx.db.exec(`DELETE FROM lib_documents WHERE id > 4;
      UPDATE migration_items SET status = 'pending', attempts = 0, imported_modified = NULL WHERE ngx_id > 4`);
    const { kv } = h.ctx.repos;
    kv.set('migration.paperless', { ...kv.get<object>('migration.paperless'), state: 'cutover', cutoverAt: Date.now() });
    h.ctx.config.update({ archive: { mode: 'builtin' } });
    h.ctx.db.prepare("UPDATE lib_documents SET title = 'Changed here' WHERE id = 1").run();
    expect(documents()).toBe(4);

    expect((await post(`/api/migration/${how}`)).statusCode).toBe(200);
    expect(await stopped()).toMatchObject({ state: 'cutover', mode: 'builtin', counts: { pending: 0, imported: COUNT } });
    expect(documents()).toBe(COUNT);
    expect(notes()).toBe(COUNT);
    expect(count("SELECT COUNT(*) AS c FROM lib_documents WHERE title = 'Changed here'")).toBe(1);
  });
});
