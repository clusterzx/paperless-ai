/**
 * The archive when something goes wrong in the middle: a full disk, a stop between two steps, files
 * that are damaged or missing. Nothing may be lost without anyone noticing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { exportArchive } from '../../src/server/migration/export.js';
import { removeLeftoverUploads } from '../../src/server/util/leftovers.js';
import { createHarness, makeTempDir, waitFor, type Harness } from '../helpers/appHarness.js';
import { makeBarcodePdf } from '../helpers/barcodes.js';
import { makePdf } from '../helpers/pdf.js';

let h: Harness;
let cookie: string;
beforeEach(async () => {
  h = await createHarness({ archive: 'builtin' });
  cookie = await h.login();
  local().ensureDefaultLibrary();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.close();
});

const local = () => h.ctx.archive() as LocalBackend;
const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
const store = (text: string, filename = `${text}.pdf`, hints = {}) =>
  local().ingest(SYSTEM_SCOPE, { data: makePdf([[text]]), filename }, 'api', { skipAnalysis: true, ...hints });
const titles = () =>
  (h.ctx.db.prepare('SELECT title FROM lib_documents WHERE deleted_at IS NULL ORDER BY title').all() as { title: string }[]).map(
    (r) => r.title,
  );
const names = () =>
  (h.ctx.db.prepare('SELECT original_filename AS n FROM lib_documents ORDER BY id').all() as { n: string }[]).map((r) => r.n);
const blobOf = (id: number) =>
  (
    h.ctx.db.prepare("SELECT blob_sha256 AS s FROM lib_document_files WHERE document_id = ? AND kind = 'original'").get(id) as {
      s: string;
    }
  ).s;
const purge = async (id: number) => {
  await h.inject({ method: 'DELETE', url: `/api/documents/${id}`, headers: { cookie } });
  local().purgeRow(local().row(id, true)!, { actor: 'system', ref: 'test' });
};

describe('a scanned stack that is split', () => {
  const stack = () =>
    makeBarcodePdf([
      { text: 'Part one' },
      { barcode: 'PATCHT' },
      { text: 'Part two' },
      { barcode: 'PATCHT' },
      { text: 'Part three' },
    ]);
  beforeEach(() => void h.ctx.config.update({ archive: { builtin: { barcodes: { split: true } } } }));

  it('is complete after it was interrupted: the attempt stays open until the last part', async () => {
    const seen: { status: string; sha256: string }[] = [];
    h.ctx.events.on((e) => {
      if (e.type === 'document.added')
        seen.push(h.ctx.db.prepare('SELECT status, sha256 FROM lib_intake').get() as (typeof seen)[0]);
    });
    const res = await local().ingest(SYSTEM_SCOPE, { data: await stack(), filename: 'stack.pdf' }, 'api', { skipAnalysis: true });
    expect(res.documentIds).toHaveLength(3);
    const whole = (h.ctx.db.prepare('SELECT sha256 FROM lib_intake').get() as { sha256: string }).sha256;
    // A stop after any part leaves an open attempt with the whole file, not one that looks done.
    expect(seen).toEqual([0, 1, 2].map(() => ({ status: 'pending', sha256: whole })));
  }, 30_000);

  it('gives all its parts when a failed attempt is repeated', async () => {
    const real = local().refreshFts.bind(local());
    const spy = vi.spyOn(local(), 'refreshFts').mockImplementation((id) => {
      if (local().row(id)?.original_filename === 'stack_2.pdf') throw full();
      real(id);
    });
    const first = await local().ingest(SYSTEM_SCOPE, { data: await stack(), filename: 'stack.pdf' }, 'api', {
      skipAnalysis: true,
    });
    expect(first.status).toBe('failed');
    spy.mockRestore();
    const again = await local().ingestService.retry(SYSTEM_SCOPE, first.intakeId!);
    expect(again.status, again.reason).toBe('stored');
    expect(names()).toEqual(['stack_1.pdf', 'stack_2.pdf', 'stack_3.pdf']);
  }, 30_000);
});

describe('cleaning up files nobody uses', () => {
  it('keeps the file of a document stored again while it cleans up', async () => {
    const a = (await store('first')).documentId!;
    const b = (await store('second')).documentId!;
    const sha = blobOf(b);
    await purge(a);
    await purge(b);
    const maintenance = local().maintenance;
    // The clean-up has listed both files; before it gets to the second one, that is uploaded again.
    const real = fs.promises.chmod;
    let again: Promise<unknown> | null = null;
    vi.spyOn(fs.promises, 'chmod').mockImplementation(async (f, m) => {
      if (!again) {
        again = store('second');
        await again;
      }
      return real(f, m);
    });
    await maintenance.collectBlobs();
    await again;
    if (!again) await store('second');
    expect(titles()).toEqual(['second']);
    expect(local().blobs.has(sha)).toBe(true);
  });

  it('keeps the file of a document that is being stored right now', async () => {
    const id = (await store('second')).documentId!;
    const sha = blobOf(id);
    await purge(id);
    const real = h.ctx.metadata.bind(h.ctx);
    vi.spyOn(h.ctx, 'metadata').mockImplementationOnce((lib) => {
      const meta = real(lib);
      const snapshot = meta.snapshot.bind(meta);
      vi.spyOn(meta, 'snapshot').mockImplementationOnce(async (...args) => {
        await local().maintenance.collectBlobs();
        return snapshot(...args);
      });
      return meta;
    });
    expect((await store('second')).status).toBe('stored');
    expect(local().blobs.has(sha)).toBe(true);
  });
});

describe('the watch folder on a full disk', () => {
  it('leaves the files where they are, says why and takes them later', async () => {
    const dir = makeTempDir();
    h.ctx.config.update({ archive: { builtin: { consumeDir: dir, consumeAfter: 'delete' } } });
    fs.writeFileSync(path.join(dir, 'invoice.pdf'), makePdf([['Invoice']]));
    fs.writeFileSync(path.join(dir, 'letter.pdf'), makePdf([['Letter']]));
    const spy = vi.spyOn(local().blobs, 'putBytes').mockRejectedValue(full());
    await local().folders.poll();
    await local().folders.poll();
    expect(fs.readdirSync(dir).sort()).toEqual(['invoice.pdf', 'letter.pdf']);
    expect(local().folders.problemOf(dir)).toMatch(/ENOSPC/);
    spy.mockRestore();
    await local().folders.poll();
    await local().folders.poll();
    expect(names().sort()).toEqual(['invoice.pdf', 'letter.pdf']);
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(local().folders.problemOf(dir)).toBeNull();
  });
});

describe('a watch folder with files that cannot be read', () => {
  it('takes the other files, also behind many unreadable ones', async () => {
    const dir = makeTempDir();
    h.ctx.config.update({ archive: { builtin: { consumeDir: dir, consumeAfter: 'delete' } } });
    const bad = Array.from({ length: 60 }, (_, i) => `bad${String(i).padStart(2, '0')}.txt`);
    for (const f of bad) fs.writeFileSync(path.join(dir, f), `Note ${f}`);
    fs.writeFileSync(path.join(dir, 'good.txt'), 'A good note');
    const real = fs.promises.readFile;
    const spy = vi.spyOn(fs.promises, 'readFile').mockImplementation(((f: string, o: never) =>
      path.basename(String(f)).startsWith('bad')
        ? Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }))
        : real(f, o)) as typeof real);
    for (let i = 0; i < 5; i++) await local().folders.poll();
    expect(names()).toEqual(['good.txt']);
    expect(fs.readdirSync(dir).sort()).toEqual(bad);
    expect(local().folders.problemOf(dir)).toMatch(/bad00\.txt.*EIO/);
    // Readable again: they are taken as well.
    spy.mockRestore();
    for (let i = 0; i < 5; i++) await local().folders.poll();
    expect(names()).toHaveLength(61);
    expect(fs.readdirSync(dir)).toEqual([]);
  }, 30_000);
});

describe('a watch folder nothing can be removed from', () => {
  it('is read to the end, also with many files', async () => {
    const dir = makeTempDir();
    h.ctx.config.update({ archive: { builtin: { consumeDir: dir, consumeAfter: 'delete' } } });
    for (let i = 0; i < 70; i++) fs.writeFileSync(path.join(dir, `n${i}.txt`), `Note number ${i}`);
    const real = fs.promises.rm;
    vi.spyOn(fs.promises, 'rm').mockImplementation((f, o) =>
      String(f).startsWith(dir)
        ? Promise.reject(Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' }))
        : real(f, o),
    );
    for (let i = 0; i < 5; i++) await local().folders.poll();
    expect(new Set(names()).size).toBe(70);
    expect(names()).toHaveLength(70);
    expect(local().folders.problemOf(dir)).toMatch(/was stored but cannot be removed/);
  }, 30_000);
});

describe('uploads in the background', () => {
  it('goes on after a restart with the files that were waiting', async () => {
    const lib = local().ensureDefaultLibrary();
    const blob = await local().blobs.putBytes(makePdf([['Waiting']]));
    const user = h.ctx.repos.users.byUsername('admin')!;
    h.ctx.db
      .prepare(
        "INSERT INTO lib_intake (channel, filename, status, library_id, created_by, created_at, hints, sha256) VALUES ('upload', 'waiting.pdf', 'pending', ?, ?, ?, ?, ?)",
      )
      .run(lib, user.id, Date.now(), JSON.stringify({ skipAnalysis: true, title: 'Waiting', tags: ['Post'] }), blob.sha256);
    local().ingestService.recoverInterrupted();
    local().ingestService.resumeInterrupted();
    await waitFor(() => titles().length === 1);
    expect(titles()).toEqual(['Waiting']);
    expect(h.ctx.db.prepare('SELECT owner_id FROM lib_documents').get()).toEqual({ owner_id: user.id });
    expect((h.ctx.db.prepare('SELECT status FROM lib_intake').all() as { status: string }[]).map((r) => r.status)).toEqual([
      'stored',
    ]);
  });

  it('does not try a file again and again that stopped the server', async () => {
    const lib = local().ensureDefaultLibrary();
    const blob = await local().blobs.putBytes(makePdf([['Waiting']]));
    const add = () =>
      h.ctx.db
        .prepare(
          "INSERT INTO lib_intake (channel, filename, status, library_id, created_at, hints, sha256) VALUES ('upload', 'w.pdf', 'pending', ?, ?, '{}', ?)",
        )
        .run(lib, Date.now(), blob.sha256);
    add();
    // The server stops while the file is stored for the second time.
    vi.spyOn(local().ingestService as unknown as { store: () => Promise<never> }, 'store').mockReturnValue(
      new Promise(() => undefined),
    );
    local().ingestService.recoverInterrupted();
    local().ingestService.resumeInterrupted();
    await new Promise((r) => setTimeout(r, 50));
    expect(h.ctx.db.prepare('SELECT status FROM lib_intake').all()).toEqual([{ status: 'pending' }]);
    local().ingestService.recoverInterrupted();
    expect(h.ctx.db.prepare('SELECT status, error FROM lib_intake').all()).toEqual([
      { status: 'failed', error: expect.stringMatching(/Interrupted by a restart/) },
    ]);
    (local().ingestService as unknown as { running: Set<unknown> }).running.clear();
  });
});

describe('thumbnails', () => {
  const thumb = async (id: number) =>
    (await h.inject({ method: 'GET', url: `/api/documents/${id}/thumb`, headers: { cookie } })).rawPayload;

  it('are made again when a full disk left half of one', async () => {
    const id = (await store('Picture')).documentId!;
    const file = local().blobs.thumbPath(id, 1);
    await waitFor(() => fs.existsSync(file));
    const good = fs.readFileSync(file);
    for (const broken of [Buffer.alloc(0), good.subarray(0, good.length >> 1)]) {
      fs.writeFileSync(file, broken);
      expect((await thumb(id)).equals(good)).toBe(true);
      expect(fs.readFileSync(file).equals(good)).toBe(true);
    }
  });

  it('are shown also when they cannot be kept', async () => {
    const id = (await store('Picture')).documentId!;
    const file = local().blobs.thumbPath(id, 1);
    await waitFor(() => fs.existsSync(file));
    const good = fs.readFileSync(file);
    fs.rmSync(file);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw full();
    });
    expect((await thumb(id)).equals(good)).toBe(true);
    vi.restoreAllMocks();
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe('exports', () => {
  for (const format of ['plain', 'ngx'] as const) {
    it(`goes on past a missing and a damaged file and names them (${format})`, async () => {
      const ids: number[] = [];
      for (const t of ['alpha', 'beta', 'gamma']) ids.push((await store(t)).documentId!);
      fs.rmSync(local().blobs.pathOf(blobOf(ids[0])), { force: true });
      const damaged = local().blobs.pathOf(blobOf(ids[1]));
      fs.chmodSync(damaged, 0o600);
      fs.writeFileSync(damaged, 'damaged');
      const dir = path.join(makeTempDir(), 'out');
      const res = await exportArchive(h.ctx, local().blobs, { format, directory: dir, libraryIds: null });
      expect(res.problems).toEqual([
        { documentId: ids[0], title: 'alpha', problem: 'missing' },
        { documentId: ids[1], title: 'beta', problem: 'damaged' },
      ]);
      const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.pdf'));
      expect(files).toHaveLength(2);
      const listed = JSON.stringify(
        JSON.parse(fs.readFileSync(path.join(dir, format === 'ngx' ? 'manifest.json' : 'metadata.json'), 'utf8')),
      );
      expect(listed).toContain('gamma');
    });

    it(`takes the notes along (${format})`, async () => {
      const id = (await store('alpha')).documentId!;
      const res = await h.inject({
        method: 'POST',
        url: `/api/documents/${id}/notes`,
        headers: { cookie },
        payload: { text: 'Paid on 2 April' },
      });
      expect(res.statusCode, res.body).toBeLessThan(300);
      const dir = path.join(makeTempDir(), 'out');
      await exportArchive(h.ctx, local().blobs, { format, directory: dir, libraryIds: null });
      const list = JSON.parse(
        fs.readFileSync(path.join(dir, format === 'ngx' ? 'manifest.json' : 'metadata.json'), 'utf8'),
      ) as Record<string, unknown>[];
      if (format === 'plain')
        expect(list[0].notes).toEqual([{ text: 'Paid on 2 April', author: 'admin', created: expect.any(String) }]);
      else
        expect(list.find((r) => r.model === 'documents.note')).toEqual({
          model: 'documents.note',
          pk: expect.any(Number),
          fields: expect.objectContaining({
            note: 'Paid on 2 April',
            document: id,
            user: h.ctx.repos.users.byUsername('admin')!.id,
            created: expect.any(String),
          }),
        });
    });
  }

  it('says that it is not complete when the disk is full, also in its folder', async () => {
    for (const t of ['alpha', 'beta']) await store(t);
    const dir = path.join(makeTempDir(), 'out');
    const real = fs.promises.writeFile;
    vi.spyOn(fs.promises, 'writeFile').mockImplementation((f, ...rest) =>
      String(f).includes('beta') ? Promise.reject(full()) : real(f, ...rest),
    );
    await expect(exportArchive(h.ctx, local().blobs, { format: 'plain', directory: dir, libraryIds: null })).rejects.toThrow(
      /not complete.*ENOSPC/,
    );
    expect(fs.readdirSync(dir)).toContain('EXPORT-INCOMPLETE.txt');
    vi.restoreAllMocks();
    // The files can be cleaned up again afterwards.
    expect(local().blobs.held).toBe(false);
    const again = path.join(makeTempDir(), 'out');
    await exportArchive(h.ctx, local().blobs, { format: 'plain', directory: again, libraryIds: null });
    expect(fs.readdirSync(again).sort()).toEqual(['Archive', 'metadata.csv', 'metadata.json']);
  });

  it('writes only fields that Paperless-ngx 2.20 and 3 both have', async () => {
    const { documentId } = await store('one');
    local().importNotes(documentId!, [{ text: 'a note', created: 1, username: null }]);
    const dir = path.join(makeTempDir(), 'out');
    await exportArchive(h.ctx, local().blobs, { format: 'ngx', directory: dir, libraryIds: null });
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as { model: string; fields: object }[];
    const fields = (model: string) => Object.keys(manifest.find((r) => r.model === model)!.fields).sort();
    // The importer of Paperless-ngx 3 refuses the whole export for one field it does not know.
    expect(fields('documents.document')).toEqual(
      (
        'added archive_checksum archive_filename archive_serial_number checksum content correspondent created deleted_at ' +
        'document_type filename mime_type modified original_filename owner page_count restored_at storage_path tags title transaction_id'
      ).split(' '),
    );
    expect(fields('documents.note')).toEqual(['created', 'document', 'note', 'user']);
  });

  it('writes long titles in every script', async () => {
    const long = '請求書'.repeat(60);
    await store('alpha', 'a.pdf', { title: long, correspondent: long.slice(0, 120) });
    await store('beta', 'b.pdf', { title: long, correspondent: long.slice(0, 120) });
    const dir = path.join(makeTempDir(), 'out');
    const res = await exportArchive(h.ctx, local().blobs, { format: 'plain', directory: dir, libraryIds: null });
    expect(res.files).toBe(2);
    expect(fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.pdf'))).toHaveLength(2);
  });
});

describe('the trash', () => {
  const old = Date.now() + 31 * 86_400_000;
  const trash = async (...ids: number[]) => {
    for (const id of ids) await h.inject({ method: 'DELETE', url: `/api/documents/${id}`, headers: { cookie } });
  };

  it('is emptied although one document cannot be deleted', async () => {
    const ids: number[] = [];
    for (const t of ['one', 'two', 'three']) ids.push((await store(t)).documentId!);
    await trash(...ids);
    const real = local().purgeRow.bind(local());
    vi.spyOn(local(), 'purgeRow').mockImplementation((row, o) => {
      if (row.id === ids[0]) throw new Error('database disk image is malformed');
      real(row, o);
    });
    expect(await local().maintenance.purgeTrash(old)).toBe(2);
    expect(h.ctx.db.prepare('SELECT id FROM lib_documents').all()).toEqual([{ id: ids[0] }]);
  });

  it('removes the thumbnails without reading the folder of all of them', async () => {
    const { documentId: id } = await store('one');
    const other = (await store('two')).documentId!;
    const thumbs = local().blobs.thumbsDir;
    for (const f of [`${id}-v1.webp`, `${other}-v1.webp`]) fs.writeFileSync(path.join(thumbs, f), 'x');
    await trash(id!);
    const list = vi.spyOn(fs.promises, 'readdir');
    expect(await local().maintenance.purgeTrash(old)).toBe(1);
    expect(list).not.toHaveBeenCalled();
    expect(fs.readdirSync(thumbs)).toEqual([`${other}-v1.webp`]);
  });
});

describe('uploads cut off by a stop', () => {
  it('are removed after a day, nothing else', () => {
    const dir = makeTempDir();
    const file = (name: string, ageHours: number) => {
      const f = path.join(dir, name);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, 'x');
      const at = Date.now() / 1000 - ageHours * 3600;
      fs.utimesSync(f, at, at);
    };
    for (const name of ['tmp/upload-a', 'tmp/dav-b', 'restore/upload-123']) file(name, 30);
    file('tmp/upload-now', 1);
    file('tmp/mine.pdf', 30);
    file('restore/staged.json', 30);
    expect(removeLeftoverUploads(dir)).toBe(3);
    expect(fs.readdirSync(path.join(dir, 'tmp')).sort()).toEqual(['mine.pdf', 'upload-now']);
    expect(fs.readdirSync(path.join(dir, 'restore'))).toEqual(['staged.json']);
    expect(removeLeftoverUploads(path.join(dir, 'none'))).toBe(0);
  });
});
