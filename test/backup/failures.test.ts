/**
 * Backups and restores when something goes wrong (#1187, #1188): a full or read-only folder, a
 * damaged search index, a restore that is interrupted at any step.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { checkDatabase, createBackup, listBackups } from '../../src/server/backup/backup.js';
import {
  applyPendingRestore,
  pendingRestore,
  reportRestore,
  RestoreFailedError,
  stageRestore,
} from '../../src/server/backup/restore.js';
import { BackupService } from '../../src/server/backup/service.js';
import { TarWriter } from '../../src/server/backup/tar.js';
import { AppContext } from '../../src/server/context.js';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';
import { corruptTableLeaf } from '../helpers/backup.js';

const harnesses: Harness[] = [];
const contexts: AppContext[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.PAPERLESS_AI_READERS;
  for (const c of contexts.splice(0)) c.close();
  for (const h of harnesses.splice(0)) await h.close();
});

async function archive(titles: string[]): Promise<Harness> {
  const h = await createHarness({ archive: 'builtin' });
  harnesses.push(h);
  h.ctx.repos.users.create('chef', 'x', 'admin');
  await add(h.ctx, titles);
  return h;
}

async function add(ctx: AppContext, titles: string[]): Promise<void> {
  for (const title of titles)
    await (ctx.archive() as LocalBackend).ingest(
      SYSTEM_SCOPE,
      { data: Buffer.from(`Text of ${title}`), filename: `${title}.txt` },
      'api',
      {
        title,
        skipAnalysis: true,
      },
    );
}

const titlesOf = (ctx: AppContext) =>
  (ctx.db.prepare('SELECT title FROM lib_documents ORDER BY title').all() as { title: string }[]).map((r) => r.title);
const names = (h: { ctx: AppContext }) =>
  h.ctx.repos.notifications.list(h.ctx.repos.users.list().find((u) => u.role === 'admin')!.id).map((n) => n.title);

/** The backup file is written to this place instead. */
function writeBackupTo(open: () => ReturnType<typeof fsp.open>) {
  const real = fsp.open.bind(fsp);
  return vi
    .spyOn(fsp, 'open')
    .mockImplementation(((file: string, ...rest: [string?, number?]) =>
      String(file).endsWith('.part') ? open() : real(file, ...rest)) as typeof fsp.open);
}

describe('a backup folder that cannot take the backup (#1187)', () => {
  for (const password of ['', 'secret password']) {
    const how = password ? 'with a password' : 'without a password';

    it(`reports a read-only folder and goes on, ${how}`, async () => {
      const h = await archive(['Invoice']);
      const dir = makeTempDir();
      h.ctx.config.update({ backup: { dir, password } });
      const service = new BackupService(h.ctx);
      const mock = writeBackupTo(() =>
        Promise.reject(Object.assign(new Error('EROFS: read-only file system, open'), { code: 'EROFS' })),
      );
      await expect(service.run('manual')).rejects.toThrow(`Cannot write to the backup folder ${dir}: EROFS`);
      const status = await service.status();
      expect(status.running).toBe(false);
      expect(status.lastError?.message).toContain('EROFS');
      expect(names(h)).toContain('Backup failed');
      // Nothing is stuck: the next one works.
      mock.mockRestore();
      expect((await service.run('manual')).documents).toBe(1);
      expect(fs.readdirSync(h.ctx.dataDir).filter((n) => n.startsWith('.backup-'))).toEqual([]);
    });

    // A few KB fail when the file is finished, megabytes while it is written.
    it.skipIf(!fs.existsSync('/dev/full')).each([
      ['a small archive', 1],
      ['a larger archive', 3_000_000],
    ])(`reports a full disk and goes on, ${how}, %s`, async (_name, bytes) => {
      const h = await archive(['Invoice']);
      const text = Array.from({ length: bytes / 10 + 1 }, (_, i) => (i * 7919).toString(36).padStart(9, '0')).join(' ');
      await (h.ctx.archive() as LocalBackend).ingest(SYSTEM_SCOPE, { data: Buffer.from(text), filename: 'big.txt' }, 'api', {
        title: 'Big',
        skipAnalysis: true,
      });
      const dir = makeTempDir();
      h.ctx.config.update({ backup: { dir, password } });
      const service = new BackupService(h.ctx);
      const real = fsp.open.bind(fsp);
      const mock = writeBackupTo(() => real('/dev/full', 'w'));
      await expect(service.run('manual')).rejects.toThrow(`Cannot write to the backup folder ${dir}: ENOSPC`);
      expect(names(h)).toContain('Backup failed');
      expect(fs.readdirSync(dir)).toEqual([]);
      mock.mockRestore();
      expect((await service.run('manual')).documents).toBe(2);
    });
  }

  it('does not wait for a destination that is gone', async () => {
    const closed = new PassThrough({ highWaterMark: 1 });
    closed.destroy();
    await expect(new TarWriter(closed).addBuffer('a', Buffer.from('x'))).rejects.toThrow('the destination was closed');
    const broken = new PassThrough({ highWaterMark: 1 });
    broken.on('error', () => undefined);
    const writing = new TarWriter(broken).addBuffer('a', Buffer.from('x'));
    broken.destroy(new Error('gone'));
    await expect(writing).rejects.toThrow('gone');
  });

  it('removes what crashed backups left behind before it needs the space', async () => {
    const h = await archive(['Invoice']);
    const dir = makeTempDir();
    const old = new Date(Date.now() - 2 * 24 * 3_600_000);
    const part = (n: string) => path.join(dir, `.paperless-ai-backup-${n}.tar.part`);
    const work = (n: string) => path.join(h.ctx.dataDir, `.backup-${n}`);
    for (const f of [part('20261201-030000'), part('20261202-030000')]) fs.writeFileSync(f, 'half');
    for (const d of [work('aaaaaa'), work('bbbbbb')]) fs.mkdirSync(d);
    fs.utimesSync(part('20261201-030000'), old, old);
    fs.utimesSync(work('aaaaaa'), old, old);
    // The disk is full: the old ones go although this backup fails.
    writeBackupTo(() => Promise.reject(new Error('ENOSPC')));
    await expect(createBackup(h.ctx, { dir })).rejects.toThrow('ENOSPC');
    expect(fs.readdirSync(dir)).toEqual([path.basename(part('20261202-030000'))]);
    expect(fs.readdirSync(h.ctx.dataDir).filter((n) => n.startsWith('.backup-'))).toEqual(['.backup-bbbbbb']);
  });
});

/** An instance on disk (not in memory) that can be damaged. */
async function onDisk(titles: string[]): Promise<{ data: string; env: NodeJS.ProcessEnv }> {
  const data = makeTempDir();
  const env = { PAPERLESS_AI_STORAGE_DIR: path.join(data, 'library') };
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ archive: { mode: 'builtin' } }));
  const ctx = new AppContext({ dataDir: data, env });
  ctx.repos.users.create('chef', 'x', 'admin');
  await add(ctx, titles);
  await (ctx.archive() as LocalBackend).close();
  ctx.db.pragma('wal_checkpoint(TRUNCATE)');
  ctx.close();
  return { data, env };
}

function open(data: string, env: NodeJS.ProcessEnv): AppContext {
  const ctx = new AppContext({ dataDir: data, env });
  contexts.push(ctx);
  return ctx;
}

describe('a damaged database (#1188)', () => {
  it('is found in a thread of its own', async () => {
    const { data } = await onDisk(['Invoice']);
    process.env.PAPERLESS_AI_READERS = '2';
    expect(await checkDatabase(path.join(data, 'paperless-ai.db'))).toBeNull();
    corruptTableLeaf(path.join(data, 'paperless-ai.db'), 'lib_document_files');
    expect(await checkDatabase(path.join(data, 'paperless-ai.db'))).toBeTruthy();
    fs.writeFileSync(path.join(data, 'other.db'), Buffer.alloc(8192, 0xaa));
    expect(await checkDatabase(path.join(data, 'other.db'))).toMatch(/not a database/);
  });

  it('does not stop backups and restores when only the search index is damaged', async () => {
    const { data, env } = await onDisk(['Invoice', 'Contract']);
    const db = new Database(path.join(data, 'paperless-ai.db'));
    db.unsafeMode(true);
    db.pragma('writable_schema = ON');
    db.prepare('UPDATE lib_fts_data SET block = zeroblob(length(block)) WHERE id = (SELECT MAX(id) FROM lib_fts_data)').run();
    db.close();
    expect(await checkDatabase(path.join(data, 'paperless-ai.db'))).toMatch(/fts/);

    const ctx = open(data, env);
    const dir = makeTempDir();
    const { file, documents } = await createBackup(ctx, { dir });
    expect(documents).toBe(2);
    const find = async (c: AppContext) =>
      (await (c.archive() as LocalBackend).queryDocuments(SYSTEM_SCOPE, { filter: { query: 'invoice' } })).results.map(
        (d) => d.title,
      );

    const fresh = makeTempDir();
    const env2 = { PAPERLESS_AI_STORAGE_DIR: path.join(fresh, 'library') };
    await stageRestore({ dataDir: fresh, file: path.join(dir, file), version: ctx.version, env: env2 });
    await applyPendingRestore(fresh, env2);
    const restored = open(fresh, env2);
    restored.archive();
    await vi.waitFor(async () => expect(await find(restored)).toEqual(['Invoice']));
  });

  it('is told to the administrators by the weekly check, even when other upkeep fails', async () => {
    const { data, env } = await onDisk(['Invoice']);
    corruptTableLeaf(path.join(data, 'paperless-ai.db'), 'lib_document_files');
    const ctx = open(data, env);
    const local = ctx.archive() as LocalBackend;
    vi.spyOn(local.maintenance, 'purgeTrash').mockImplementation(() => {
      throw new Error('database disk image is malformed');
    });
    const report = await local.maintenance.run();
    expect(report.quickCheck).not.toBe('ok');
    expect(names({ ctx })).toContain('The database is damaged');
    await local.close();
  });

  it('tells the administrators once about files found damaged', async () => {
    const h = await archive(['Invoice', 'Contract']);
    const local = h.ctx.archive() as LocalBackend;
    const { sha256 } = h.ctx.db.prepare('SELECT sha256 FROM blobs LIMIT 1').get() as { sha256: string };
    fs.chmodSync(local.blobs.pathOf(sha256), 0o640);
    fs.writeFileSync(local.blobs.pathOf(sha256), 'something else');
    await local.maintenance.run();
    await local.maintenance.run();
    expect(names(h).filter((t) => t === 'Files of the archive are damaged')).toHaveLength(1);
  });
});

describe('a restore that is interrupted', () => {
  const NEW = ['New 1', 'New 2', 'New 3'];
  const OLD = ['Old'];

  /** An instance with one document, and the backup of another with three waiting to be put in place. */
  async function waiting(backup: { dir: string; file: string }, version: string) {
    const { data, env } = await onDisk(OLD);
    await stageRestore({ dataDir: data, file: path.join(backup.dir, backup.file), version, env });
    return { data, env };
  }

  it('never ends up with an empty archive, whichever step fails', async () => {
    const h = await archive(NEW);
    const dir = makeTempDir();
    const backup = { dir, file: (await createBackup(h.ctx, { dir })).file };
    const outcomes = { given_up: 0, resumed: 0 };
    let step = 1;
    for (; step < 60; step++) {
      const { data, env } = await waiting(backup, h.ctx.version);
      let calls = 0;
      let failed = false;
      const spies = (['rename', 'rm', 'writeFile', 'mkdir'] as const).map((name) => {
        const real = (fsp[name] as (...a: unknown[]) => Promise<unknown>).bind(fsp);
        return vi.spyOn(fsp, name).mockImplementation(((...a: unknown[]) => {
          // Only the first start has the problem, and everything after it fails like in a killed process.
          if (++calls >= step) {
            failed = true;
            return Promise.reject(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
          }
          return real(...a);
        }) as never);
      });
      const first = await applyPendingRestore(data, env).then(
        () => 'done',
        (err: Error) => err,
      );
      for (const s of spies) s.mockRestore();
      if (!failed) break;
      expect(first, `step ${step}`).toBeInstanceOf(Error);
      await applyPendingRestore(data, env);
      expect(pendingRestore(data)).toBeNull();
      const ctx = new AppContext({ dataDir: data, env });
      const local = ctx.archive() as LocalBackend;
      expect(titlesOf(ctx), `step ${step}`).toEqual(NEW);
      for (const { id } of ctx.db.prepare('SELECT id FROM lib_documents').all() as { id: number }[])
        expect((await local.download(SYSTEM_SCOPE, id, { original: true })).data.toString(), `step ${step}`).toMatch(
          /^Text of New/,
        );
      outcomes.resumed++;
      await local.close();
      ctx.close();
    }
    expect(step).toBeGreaterThan(10);
    expect(step).toBeLessThan(60);
    expect(outcomes.resumed).toBeGreaterThan(5);
  }, 60_000);

  it('is given up when the files do not fit, and the instance stays as it was', async () => {
    const h = await archive(NEW);
    const dir = makeTempDir();
    const backup = { dir, file: (await createBackup(h.ctx, { dir })).file };
    const { data, env } = await waiting(backup, h.ctx.version);
    const real = fsp.rename.bind(fsp);
    let n = 0;
    // The store is on another volume, which is full after the first file.
    vi.spyOn(fsp, 'rename').mockImplementation((from, to) =>
      String(to).includes(`${path.sep}blobs${path.sep}`) && !String(from).endsWith('.restoring')
        ? Promise.reject(Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' }))
        : real(from, to),
    );
    const copy = fsp.copyFile.bind(fsp);
    vi.spyOn(fsp, 'copyFile').mockImplementation((from, to, ...rest) => {
      if (++n < 2) return copy(from, to, ...rest);
      fs.writeFileSync(String(to), 'half');
      return Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, copyfile'), { code: 'ENOSPC' }));
    });
    await expect(applyPendingRestore(data, env)).rejects.toThrow(RestoreFailedError);
    vi.restoreAllMocks();
    expect(pendingRestore(data)).toBeNull();
    expect(await applyPendingRestore(data, env)).toBeNull();
    const ctx = open(data, env);
    expect(titlesOf(ctx)).toEqual(OLD);
    // No half file under the name of a document.
    const left = fs
      .readdirSync(path.join(data, 'library', 'blobs'), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile());
    expect(left.every((e) => /^[0-9a-f]{64}$/.test(e.name) && fs.statSync(path.join(e.parentPath, e.name)).size > 4)).toBe(true);
  });
});

describe('a backup folder with backups of another state (#1193)', () => {
  it('keeps the backups that are newer than the restored one', async () => {
    const { data, env } = await onDisk(['Invoice']);
    const dir = makeTempDir();
    let ctx = open(data, { ...env, BACKUP_DIR: dir });
    const older = await createBackup(ctx, { dir });
    await add(ctx, ['Contract']);
    const newer = await createBackup(ctx, { dir });
    expect([older.documents, newer.documents]).toEqual([1, 2]);
    await (ctx.archive() as LocalBackend).close();
    ctx.close();

    await stageRestore({ dataDir: data, file: path.join(dir, older.file), version: ctx.version, env: {} });
    const staged = await applyPendingRestore(data, {});
    ctx = open(data, { ...env, BACKUP_DIR: dir });
    reportRestore(ctx, staged!);
    expect(titlesOf(ctx)).toEqual(['Invoice']);
    // The backup made up for after the start holds the old state, and is the newest of the day.
    const service = new BackupService(ctx);
    const later = await service.run('catch-up');
    expect(later.documents).toBe(1);
    const { backups } = await service.status();
    // The restored one is an older backup of the same day: it goes as before.
    expect(backups.map((b) => [b.name, b.keptFor])).toEqual([
      [later.file, ['newest', 'daily']],
      [newer.file, ['restored']],
    ]);
    // Backups made since then are kept as set, not all of them.
    const last = await service.run('manual');
    expect((await listBackups(dir)).map((b) => b.name)).toEqual([last.file, newer.file]);
    // A month later the settings count again for all of them.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 24 * 3_600_000);
    expect((await service.status()).backups.map((b) => b.keptFor)).toEqual([['newest', 'daily'], []]);
    vi.restoreAllMocks();
    await (ctx.archive() as LocalBackend).close();
  }, 30_000);

  it('gives two instances files of their own when both start in the same second', async () => {
    const [a, b] = [await archive(['Invoice']), await archive(['Contract', 'Letter'])];
    const dir = makeTempDir();
    const made = await Promise.all([a, b].map((h) => createBackup(h.ctx, { dir })));
    expect(new Set(made.map((m) => m.file)).size).toBe(2);
    expect(fs.readdirSync(dir).sort()).toEqual(made.map((m) => m.file).sort());
    for (const m of made) {
      const staged = await stageRestore({
        dataDir: makeTempDir(),
        file: path.join(dir, m.file),
        version: a.ctx.version,
        env: {},
      });
      expect(staged.manifest.documents).toBe(m.documents);
    }
  }, 30_000);
});
