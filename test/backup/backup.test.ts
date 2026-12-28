/**
 * Backups (#1076): the tar format, the encryption, a backup of a running built-in archive and its
 * restore into a fresh data folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TarWriter, readTar } from '../../src/server/backup/tar.js';
import { BackupPasswordError, decryptStream, encryptStream } from '../../src/server/backup/crypto.js';
import { backupLocation, createBackup, listBackups, pruneBackups, retention } from '../../src/server/backup/backup.js';
import { applyPendingRestore, pendingRestore, stageRestore } from '../../src/server/backup/restore.js';
import { AppContext } from '../../src/server/context.js';
import { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';

async function collect(stream: AsyncIterable<Buffer | string>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of stream) parts.push(Buffer.from(c));
  return Buffer.concat(parts);
}

async function tarOf(files: [string, Buffer][]): Promise<Buffer> {
  const out = new PassThrough();
  const done = collect(out);
  const tar = new TarWriter(out);
  for (const [name, data] of files) await tar.addBuffer(name, data);
  await tar.finish();
  out.end();
  return done;
}

async function untar(data: Buffer): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await readTar(Readable.from([data]), async (e, content) => {
    out[e.name] = (await collect(content)).toString();
  });
  return out;
}

async function encrypt(data: Buffer, password: string): Promise<Buffer> {
  return collect(Readable.from([data]).pipe(await encryptStream(password)));
}

async function decrypt(data: Buffer, password: string): Promise<Buffer> {
  const out = new PassThrough();
  const [, plain] = await Promise.all([pipeline(Readable.from([data]), decryptStream(password), out), collect(out)]);
  return plain;
}

describe('tar', () => {
  it('writes files that it reads back, with empty and odd-sized ones', async () => {
    const big = Buffer.alloc(700_000, 7);
    const data = await tarOf([
      ['format.json', Buffer.from('{"a":1}')],
      ['empty', Buffer.alloc(0)],
      ['files/ab/cd/x', big],
    ]);
    expect(data.length % 512).toBe(0);
    const back = await untar(data);
    expect(Object.keys(back)).toEqual(['format.json', 'empty', 'files/ab/cd/x']);
    expect(back['format.json']).toBe('{"a":1}');
    expect(back.empty).toBe('');
    expect(back['files/ab/cd/x'].length).toBe(700_000);
  });

  it('notices a cut-off or changed file', async () => {
    const data = await tarOf([['a.txt', Buffer.from('hello')]]);
    await expect(untar(data.subarray(0, 600))).rejects.toThrow(/ends too early/);
    const changed = Buffer.from(data);
    changed[10] ^= 0xff;
    await expect(untar(changed)).rejects.toThrow(/checksum/);
  });
});

describe('encryption', () => {
  it('encrypts in parts and decrypts only with the right password', async () => {
    const plain = Buffer.alloc(3 * 1024 * 1024 + 17, 5);
    const sealed = await encrypt(plain, 'correct horse');
    expect(sealed.includes(plain.subarray(0, 64))).toBe(false);
    expect((await decrypt(sealed, 'correct horse')).equals(plain)).toBe(true);
    await expect(decrypt(sealed, 'wrong')).rejects.toBeInstanceOf(BackupPasswordError);
    // Cut off after a whole part, changed in the middle: both noticed.
    await expect(decrypt(sealed.subarray(0, sealed.length - 100), 'correct horse')).rejects.toThrow(/damaged|ends too early/);
    const changed = Buffer.from(sealed);
    changed[2 * 1024 * 1024] ^= 1;
    await expect(decrypt(changed, 'correct horse')).rejects.toThrow(/damaged/);
    // Nothing to encrypt is still a valid file.
    expect((await decrypt(await encrypt(Buffer.alloc(0), 'pw'), 'pw')).length).toBe(0);
  });
});

describe('backup and restore', () => {
  let h: Harness | null = null;
  const dirs: string[] = [];
  afterEach(async () => {
    await h?.close();
    h = null;
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const temp = () => {
    const d = makeTempDir();
    dirs.push(d);
    return d;
  };

  async function archiveWithDocuments() {
    h = await createHarness({ archive: 'builtin' });
    const local = h.ctx.archive() as LocalBackend;
    const ids: number[] = [];
    for (const title of ['Stromrechnung', 'Mietvertrag']) {
      const res = await local.ingest(SYSTEM_SCOPE, { data: makePdf([[`${title} 2024`]]), filename: `${title}.pdf` }, 'api', {
        title,
        skipAnalysis: true,
      });
      ids.push(res.documentId!);
    }
    h.ctx.config.update({ processing: { systemPrompt: 'Mein eigener Prompt' } });
    return { local, ids };
  }

  const shaOf = (id: number) =>
    (h!.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files WHERE document_id = ?').get(id) as { sha: string }).sha;

  /** Change a byte of a stored file, as a disk error would. */
  function damage(file: string): void {
    const bytes = fs.readFileSync(file);
    bytes[100] ^= 0xff;
    fs.chmodSync(file, 0o640);
    fs.writeFileSync(file, bytes);
  }

  for (const password of ['', 'Familie 2026!']) {
    it(`restores documents, files and settings into a fresh instance${password ? ' (encrypted)' : ''}`, async () => {
      const { local, ids } = await archiveWithDocuments();
      const dir = temp();
      const progress: number[] = [];
      const result = await createBackup(h!.ctx, { dir, password, onProgress: (d) => progress.push(d) });
      expect(result).toMatchObject({ documents: 2, files: 2, missing: 0, encrypted: Boolean(password) });
      expect(result.file).toMatch(password ? /\.tar\.enc$/ : /\.tar$/);
      expect(progress.at(-1)).toBe(2);
      // Complete under its real name, no half-written file left.
      expect(fs.readdirSync(dir)).toEqual([result.file]);
      const file = path.join(dir, result.file);
      if (password) expect(fs.readFileSync(file).subarray(0, 14).toString()).toBe('PAI-BACKUP-ENC');
      const original = await local.download(SYSTEM_SCOPE, ids[0], { original: true });

      const fresh = temp();
      if (password) {
        await expect(stageRestore({ dataDir: fresh, file, version: h!.ctx.version })).rejects.toThrow(/encrypted/);
        await expect(stageRestore({ dataDir: fresh, file, password: 'falsch', version: h!.ctx.version })).rejects.toBeInstanceOf(
          BackupPasswordError,
        );
        expect(pendingRestore(fresh)).toBeNull();
      }
      const staged = await stageRestore({ dataDir: fresh, file, password, version: h!.ctx.version });
      expect(staged.manifest).toMatchObject({ documents: 2, files: 2, missing: [] });
      expect(pendingRestore(fresh)).not.toBeNull();
      await applyPendingRestore(fresh, {});
      expect(pendingRestore(fresh)).toBeNull();

      const ctx = new AppContext({ dataDir: fresh, env: {} });
      try {
        expect(ctx.cfg.processing.systemPrompt).toBe('Mein eigener Prompt');
        expect(ctx.cfg.archive.mode).toBe('builtin');
        const restored = ctx.archive() as LocalBackend;
        const docs = await restored.queryDocuments(SYSTEM_SCOPE, { filter: {}, limit: 10 });
        expect(docs.results.map((d) => d.title).sort()).toEqual(['Mietvertrag', 'Stromrechnung']);
        const file1 = await restored.download(SYSTEM_SCOPE, ids[0], { original: true });
        expect(Buffer.from(file1.data).equals(Buffer.from(original.data))).toBe(true);
      } finally {
        ctx.close();
      }
    });
  }

  it('keeps the database and settings it replaces, and refuses a damaged or newer backup', async () => {
    await archiveWithDocuments();
    const dir = temp();
    const { file } = await createBackup(h!.ctx, { dir });
    const fresh = temp();
    fs.writeFileSync(path.join(fresh, 'config.json'), '{"setupCompleted": false}');
    // Newer than this instance: refused before anything is unpacked.
    await expect(stageRestore({ dataDir: fresh, file: path.join(dir, file), version: '4.0.0' })).rejects.toThrow(
      /update this instance/,
    );
    // A changed byte in the middle of the database.
    const damaged = path.join(dir, 'damaged.tar');
    const bytes = fs.readFileSync(path.join(dir, file));
    bytes[4096 + 600] ^= 0xff;
    fs.writeFileSync(damaged, bytes);
    await expect(stageRestore({ dataDir: fresh, file: damaged, version: h!.ctx.version })).rejects.toThrow(/damaged/);
    expect(pendingRestore(fresh)).toBeNull();

    await stageRestore({ dataDir: fresh, file: path.join(dir, file), version: h!.ctx.version });
    await applyPendingRestore(fresh, {});
    const replaced = fs.readdirSync(path.join(fresh, 'restore')).filter((n) => n.startsWith('replaced-'));
    expect(replaced).toHaveLength(1);
    expect(fs.readFileSync(path.join(fresh, 'restore', replaced[0], 'config.json'), 'utf8')).toContain('"setupCompleted": false');
  });

  it('notes files missing in the store instead of failing, and keeps the store intact meanwhile', async () => {
    const { local, ids } = await archiveWithDocuments();
    const doc = await local.getDocument(SYSTEM_SCOPE, ids[1]);
    const sha = h!.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files WHERE document_id = ?').get(doc.id) as {
      sha: string;
    };
    fs.chmodSync(local.blobs.pathOf(sha.sha), 0o640);
    fs.rmSync(local.blobs.pathOf(sha.sha));
    const result = await createBackup(h!.ctx, { dir: temp() });
    expect(result).toMatchObject({ files: 1, missing: 1 });

    // While a backup holds the store, nothing is removed from it.
    const release = local.blobs.hold();
    const other = h!.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files WHERE document_id = ?').get(ids[0]) as {
      sha: string;
    };
    await local.blobs.remove(other.sha);
    expect(local.blobs.has(other.sha)).toBe(true);
    release();
  });

  for (const password of ['', 'Familie 2026!']) {
    it(`notes a damaged file and restores everything else${password ? ' (encrypted)' : ''}`, async () => {
      const { local, ids } = await archiveWithDocuments();
      const [good, bad] = ids.map(shaOf);
      damage(local.blobs.pathOf(bad));
      const original = await local.download(SYSTEM_SCOPE, ids[0], { original: true });
      const dir = temp();
      const result = await createBackup(h!.ctx, { dir, password });
      expect(result).toMatchObject({ documents: 2, files: 2, missing: 0, damaged: [bad] });

      const fresh = temp();
      const staged = await stageRestore({ dataDir: fresh, file: path.join(dir, result.file), password, version: h!.ctx.version });
      expect(staged.manifest).toMatchObject({ files: 2, missing: [], damaged: [bad] });
      expect(staged.damaged).toEqual([{ sha256: bad, titles: ['Mietvertrag'] }]);
      // A store of its own: the settings of the backup name the one of the old instance.
      const env = { PAPERLESS_AI_STORAGE_DIR: path.join(fresh, 'library') };
      await applyPendingRestore(fresh, env);

      const ctx = new AppContext({ dataDir: fresh, env });
      try {
        const restored = ctx.archive() as LocalBackend;
        const docs = await restored.queryDocuments(SYSTEM_SCOPE, { filter: {}, limit: 10 });
        expect(docs.results.map((d) => d.title).sort()).toEqual(['Mietvertrag', 'Stromrechnung']);
        const file = await restored.download(SYSTEM_SCOPE, ids[0], { original: true });
        expect(Buffer.from(file.data).equals(Buffer.from(original.data))).toBe(true);
        // The damaged copy does not get into the new store.
        expect([restored.blobs.has(good), restored.blobs.has(bad)]).toEqual([true, false]);
      } finally {
        ctx.close();
      }
    });
  }

  it('restores a backup in which a file was damaged later, but not one in which a file is missing', async () => {
    const { ids } = await archiveWithDocuments();
    const bad = shaOf(ids[1]);
    const dir = temp();
    const { file } = await createBackup(h!.ctx, { dir });
    const entries: [string, Buffer][] = [];
    await readTar(fs.createReadStream(path.join(dir, file)), async (e, content) => {
      entries.push([e.name, await collect(content)]);
    });
    // As backups made before damaged files were noted: nothing about them in the description.
    const description = entries.find(([name]) => name === 'manifest.json')!;
    const { damaged: _, ...old } = JSON.parse(description[1].toString()) as Record<string, unknown>;
    description[1] = Buffer.from(JSON.stringify(old));
    const blob = entries.find(([name]) => name.endsWith(bad))!;
    blob[1][100] ^= 0xff;
    const changed = path.join(dir, 'changed.tar');
    fs.writeFileSync(changed, await tarOf(entries));
    const fresh = temp();
    const staged = await stageRestore({ dataDir: fresh, file: changed, version: h!.ctx.version });
    expect(staged.damaged).toEqual([{ sha256: bad, titles: ['Mietvertrag'] }]);

    fs.writeFileSync(changed, await tarOf(entries.filter((e) => e !== blob)));
    await expect(stageRestore({ dataDir: fresh, file: changed, version: h!.ctx.version })).rejects.toThrow(/incomplete/);
    expect(pendingRestore(fresh)).toBeNull();
  });

  it('fails the backup, instead of crashing the process, when the database copy cannot be read', async () => {
    await archiveWithDocuments();
    const real = fs.createReadStream;
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((file: fs.PathLike, ...rest: unknown[]) => {
      if (String(file).endsWith('paperless-ai.db')) {
        return new Readable({
          read() {
            this.destroy(Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' }));
          },
        });
      }
      return (real as (...a: unknown[]) => fs.ReadStream)(file, ...rest);
    }) as typeof fs.createReadStream);
    try {
      await expect(createBackup(h!.ctx, { dir: temp() })).rejects.toThrow(/EMFILE/);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the newest backups', async () => {
    const dir = temp();
    const names = ['20261201-030000', '20261202-030000', '20261203-030000', '20261204-030000'].map(
      (s) => `paperless-ai-backup-${s}.tar`,
    );
    for (const n of names) fs.writeFileSync(path.join(dir, n), 'x');
    fs.writeFileSync(path.join(dir, 'other.tar'), 'not ours');
    expect(await pruneBackups(dir, { daily: 2, weekly: 0, monthly: 0, yearly: 0 })).toEqual([names[1], names[0]]);
    expect((await listBackups(dir)).map((b) => b.name)).toEqual([names[3], names[2]]);
    expect(fs.existsSync(path.join(dir, 'other.tar'))).toBe(true);
  });
});

describe('keeping backups per day, week, month and year (#1121)', () => {
  /** A backup at a local time, as its name has it. */
  const at = (y: number, m: number, d: number, h = 3, min = 0) => {
    const p = (n: number) => String(n).padStart(2, '0');
    return {
      name: `paperless-ai-backup-${y}${p(m)}${p(d)}-${p(h)}${p(min)}00.tar`,
      bytes: 1,
      encrypted: false,
      createdAt: new Date(y, m - 1, d, h, min).toISOString(),
    };
  };
  const day = (name: string) => /backup-(\d{8})/.exec(name)![1];

  it('keeps the newest backup of each of the last days, weeks, months and years', () => {
    // A backup every night from October 2024 to Monday, 14 December 2026.
    const backups = [];
    for (let d = new Date(2024, 9, 1); d <= new Date(2026, 11, 14); d.setDate(d.getDate() + 1))
      backups.push(at(d.getFullYear(), d.getMonth() + 1, d.getDate()));
    const kept = retention(backups, { daily: 7, weekly: 4, monthly: 12, yearly: 2 });
    const of = (why: string) => [...kept].filter(([, w]) => w.includes(why as never)).map(([n]) => day(n));
    expect(of('daily')).toEqual(['20261214', '20261213', '20261212', '20261211', '20261210', '20261209', '20261208']);
    // ISO weeks start on Monday: the 14th is the only day of its week so far.
    expect(of('weekly')).toEqual(['20261214', '20261213', '20261206', '20261129']);
    expect(of('monthly')).toEqual([
      '20261214', '20261130', '20261031', '20260930', '20260831', '20260731',
      '20260630', '20260531', '20260430', '20260331', '20260228', '20260131',
    ]);
    expect(of('yearly')).toEqual(['20261214', '20251231']);
    expect(of('newest')).toEqual(['20261214']);
    // One file counts for several periods: 21 files instead of 7 + 4 + 12 + 2.
    expect(kept.size).toBe(21);
    expect(kept.get(at(2026, 12, 14).name)).toEqual(['newest', 'daily', 'weekly', 'monthly', 'yearly']);
  });

  it('skips periods without a backup instead of counting them', () => {
    // Nothing in weeks 47 and 48: the backup of week 46 stands in.
    const backups = [at(2026, 12, 14), at(2026, 12, 1), at(2026, 11, 10), at(2026, 11, 2)];
    const kept = retention(backups, { daily: 0, weekly: 3, monthly: 0, yearly: 0 });
    expect([...kept.keys()].map(day)).toEqual(['20261214', '20261201', '20261110']);
  });

  it('keeps the newest backup of a day, and always the newest of all', () => {
    const backups = [at(2026, 12, 14, 3), at(2026, 12, 14, 18, 30), at(2026, 12, 13, 3), at(2026, 12, 13, 9)];
    const daily = retention(backups, { daily: 2, weekly: 0, monthly: 0, yearly: 0 });
    expect([...daily.keys()]).toEqual([at(2026, 12, 14, 18, 30).name, at(2026, 12, 13, 9).name]);
    // Everything off: the newest still stays, e.g. the one made before an update.
    expect([...retention(backups, { daily: 0, weekly: 0, monthly: 0, yearly: 0 })]).toEqual([[at(2026, 12, 14, 18, 30).name, ['newest']]]);
    expect(retention([], { daily: 7, weekly: 4, monthly: 12, yearly: 2 }).size).toBe(0);
  });
});

describe('where the backup folder lies (#1115)', () => {
  const base = () => fs.realpathSync(makeTempDir());

  it('tells the data volume, a mount of its own and the file system of a container apart', () => {
    const root = base();
    const data = path.join(root, 'data');
    fs.mkdirSync(data);
    const defaultDir = path.join(data, 'backups', 'archive'); // not made yet
    // The data folder is a volume; the default folder lies in it.
    expect(backupLocation(defaultDir, data, ['/', data], true)).toBe('data');
    // A folder mounted into the data folder, or elsewhere.
    expect(backupLocation(defaultDir, data, ['/', data, path.join(data, 'backups')], true)).toBe('separate');
    expect(backupLocation('/backups', data, ['/', data, '/backups'], true)).toBe('separate');
    // Mounted from nowhere: in the container itself, lost when it is recreated.
    expect(backupLocation('/backups', data, ['/', data], true)).toBe('container');
    expect(backupLocation(defaultDir, data, ['/'], true)).toBe('container');
    // Outside Docker the root is a disk like any other.
    expect(backupLocation('/backups', data, ['/', data], false)).toBe('separate');
    expect(backupLocation(defaultDir, data, ['/'], false)).toBe('data');
    // A prefix of a name is not its folder.
    expect(backupLocation(`${data}-backups`, data, ['/', data], false)).toBe('separate');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('follows links to the folder they point to', () => {
    const root = base();
    const data = path.join(root, 'data');
    const share = path.join(root, 'share');
    fs.mkdirSync(data);
    fs.mkdirSync(share);
    fs.symlinkSync(share, path.join(data, 'backups'));
    expect(backupLocation(path.join(data, 'backups', 'archive'), data, ['/', data, share], true)).toBe('separate');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('compares the devices where the mounts are unknown', () => {
    const root = base();
    expect(backupLocation(path.join(root, 'b'), root, null, false)).toBe('data');
    fs.rmSync(root, { recursive: true, force: true });
  });
});
