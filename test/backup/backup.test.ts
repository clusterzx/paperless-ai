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
import { backupLocation, checkDatabase, createBackup, listBackups, pruneBackups, retention } from '../../src/server/backup/backup.js';
import { main as cliMain } from '../../src/server/cli.js';
import { applyPendingRestore, pendingRestore, reportRestore, stageRestore } from '../../src/server/backup/restore.js';
import { AppContext } from '../../src/server/context.js';
import { BackupService } from '../../src/server/backup/service.js';
import { LocalBackend } from '../../src/server/archive/backend.js';
import { BlobStore } from '../../src/server/archive/blobs.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';
import { corruptTableLeaf, repackBackupWithDamagedDb, startWebhookCapture } from '../helpers/backup.js';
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

  /** A folder of its own for the files: the settings in the backup name the one of the old instance. */
  const ownStore = (dataDir: string) => ({ PAPERLESS_AI_STORAGE_DIR: path.join(dataDir, 'library') });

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
      await applyPendingRestore(fresh, ownStore(fresh));
      expect(pendingRestore(fresh)).toBeNull();

      const ctx = new AppContext({ dataDir: fresh, env: ownStore(fresh) });
      try {
        expect(ctx.cfg.processing.systemPrompt).toBe('Mein eigener Prompt');
        expect(ctx.cfg.archive.mode).toBe('builtin');
        const restored = ctx.archive() as LocalBackend;
        expect(restored.blobs.root).toBe(path.join(fresh, 'library'));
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

  const notes = (ctx: AppContext, userId: number) =>
    ctx.db.prepare('SELECT title, body FROM notifications WHERE user_id = ? ORDER BY id DESC').all(userId) as { title: string; body: string }[];

  /** Change two bytes of the stored file of a document, as a disk error would. */
  function damage(local: LocalBackend, id: number): { sha: string; file: string } {
    const { sha } = local.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files WHERE document_id = ?').get(id) as { sha: string };
    const file = local.blobs.pathOf(sha);
    const data = fs.readFileSync(file);
    data[50] ^= 0xff;
    data[51] ^= 0xff;
    fs.chmodSync(file, 0o640);
    fs.writeFileSync(file, data);
    fs.chmodSync(file, 0o440);
    return { sha, file };
  }

  it('finds a damaged file, and restores all others from such a backup (#1180)', async () => {
    const { local, ids } = await archiveWithDocuments();
    const original = Buffer.from((await local.download(SYSTEM_SCOPE, ids[1], { original: true })).data);
    const { sha } = damage(local, ids[1]);
    const dir = temp();
    const result = await createBackup(h!.ctx, { dir });
    expect(result).toMatchObject({ documents: 2, files: 2, missing: 0, damaged: 1, affected: [ids[1]] });
    expect(h!.ctx.repos.kv.get('archive.corrupt_blobs')).toEqual([sha]);

    const fresh = temp();
    const staged = await stageRestore({ dataDir: fresh, file: path.join(dir, result.file), version: h!.ctx.version });
    expect(staged).toMatchObject({ damaged: [sha], affected: [{ id: ids[1], title: 'Mietvertrag' }] });
    await applyPendingRestore(fresh, ownStore(fresh));
    const ctx = new AppContext({ dataDir: fresh, env: ownStore(fresh) });
    try {
      const restored = ctx.archive() as LocalBackend;
      expect((await restored.queryDocuments(SYSTEM_SCOPE, { filter: {}, limit: 10 })).results).toHaveLength(2);
      expect((await restored.download(SYSTEM_SCOPE, ids[0], { original: true })).data.byteLength).toBeGreaterThan(0);
      // The damaged copy does not pass for the document, but is there to look at.
      expect(restored.blobs.has(sha)).toBe(false);
      const aside = fs.readdirSync(path.join(fresh, 'restore')).find((n) => n.startsWith('damaged-'))!;
      expect(fs.readdirSync(path.join(fresh, 'restore', aside))).toEqual([sha]);

      const admin = ctx.repos.users.create('admin', 'x', 'admin');
      reportRestore(ctx, staged);
      const [note] = notes(ctx, admin);
      expect(note.body).toContain(`document #${ids[1]}`);
      expect(note.body).not.toContain('Mietvertrag');
      expect(ctx.repos.kv.get('archive.corrupt_blobs')).toEqual([sha]);

      // Uploading the original again gives the document its file back.
      await restored.ingest(SYSTEM_SCOPE, { data: original, filename: 'Mietvertrag.pdf' }, 'api', { skipAnalysis: true }).catch(() => undefined);
      expect(await restored.blobs.verify(sha)).toBe(true);
      expect((await restored.queryDocuments(SYSTEM_SCOPE, { filter: {}, limit: 10 })).results).toHaveLength(2);
      expect((await restored.maintenance.verifySome()).corrupt).toEqual([]);
      expect(ctx.repos.kv.get('archive.corrupt_blobs')).toBeUndefined();
    } finally {
      ctx.close();
    }
  });

  it('restores the rest of a backup whose file was damaged later, but not one with a damaged database', async () => {
    await archiveWithDocuments();
    const dir = temp();
    const result = await createBackup(h!.ctx, { dir });
    expect(result).toMatchObject({ damaged: 0, affected: [] });
    const file = path.join(dir, result.file);
    const bytes = fs.readFileSync(file);
    // The content of a file of the archive starts 512 bytes after its name.
    bytes[bytes.indexOf('files/') + 512 + 60] ^= 0xff;
    fs.writeFileSync(file, bytes);
    const staged = await stageRestore({ dataDir: temp(), file, version: h!.ctx.version });
    expect(staged.damaged).toHaveLength(1);
    expect(staged.affected).toHaveLength(1);
    bytes[bytes.indexOf('paperless-ai.db') + 512 + 5000] ^= 0xff;
    fs.writeFileSync(file, bytes);
    await expect(stageRestore({ dataDir: temp(), file, version: h!.ctx.version })).rejects.toThrow(/paperless-ai.db does not match/);
  });

  it('goes on when the disk cannot read a file, and fails for other read errors', async () => {
    const { local, ids } = await archiveWithDocuments();
    const { sha } = h!.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files WHERE document_id = ?').get(ids[0]) as { sha: string };
    const real = fs.createReadStream;
    let code = 'EIO';
    const spy = vi.spyOn(fs, 'createReadStream').mockImplementation(((file: fs.PathLike, ...rest: unknown[]) => {
      if (String(file) === local.blobs.pathOf(sha)) {
        let sent = false;
        return new Readable({
          read() {
            if (sent) this.destroy(Object.assign(new Error(`${code}: read`), { code }));
            else this.push(Buffer.alloc(10, 1));
            sent = true;
          },
        });
      }
      return (real as (...a: unknown[]) => fs.ReadStream)(file, ...rest);
    }) as typeof fs.createReadStream);
    try {
      const dir = temp();
      const result = await createBackup(h!.ctx, { dir });
      expect(result).toMatchObject({ files: 2, damaged: 1, affected: [ids[0]] });
      const staged = await stageRestore({ dataDir: temp(), file: path.join(dir, result.file), version: h!.ctx.version });
      expect(staged.damaged).toEqual([sha]);
      code = 'EMFILE';
      await expect(createBackup(h!.ctx, { dir: temp() })).rejects.toThrow(/EMFILE/);
    } finally {
      spy.mockRestore();
    }
  });

  it('repairs a damaged file of this instance from the backup, also in the folder view', async () => {
    const { local, ids } = await archiveWithDocuments();
    const dir = temp();
    const { file } = await createBackup(h!.ctx, { dir });
    const { sha, file: stored } = damage(local, ids[0]);
    const link = path.join(temp(), 'link.pdf');
    fs.linkSync(stored, link);
    const mode = fs.statSync(stored).mode;
    const version = h!.ctx.version;
    const staged = await stageRestore({ dataDir: h!.ctx.dataDir, file: path.join(dir, file), version, env: {} });
    expect(staged).toMatchObject({ damaged: [], repair: [sha] });
    h!.ctx.close();
    await applyPendingRestore(h!.ctx.dataDir, {});
    expect(await local.blobs.verify(sha)).toBe(true);
    expect(fs.readFileSync(link).equals(fs.readFileSync(stored))).toBe(true);
    expect(fs.statSync(stored).mode).toBe(mode);
  });

  it('tells the administrators about damaged files, and keeps the last backup without them', async () => {
    const { local, ids } = await archiveWithDocuments();
    const ctx = h!.ctx;
    const dir = temp();
    ctx.config.update({ backup: { dir, keep: 1 } });
    const admin = ctx.repos.users.create('chef', 'x', 'admin');
    const user = ctx.repos.users.create('kind', 'x', 'member');
    const service = new BackupService(ctx);
    const good = await service.run('manual');
    expect(notes(ctx, admin)).toHaveLength(0);
    const contents = Buffer.from((await local.download(SYSTEM_SCOPE, ids[0], { original: true })).data);
    const { file } = damage(local, ids[0]);
    await service.run('manual');
    const last = await service.run('manual');
    const status = await service.status();
    expect(status.lastSuccess).toMatchObject({ damaged: 1, affected: [ids[0]] });
    expect(status.lastError).toBeNull();
    expect(status.backups.map((b) => [b.name, b.keptFor])).toEqual([
      [last.file, ['newest', 'daily']],
      [good.file, ['intact']],
    ]);
    const told = notes(ctx, admin);
    expect(told).toHaveLength(2);
    expect(told[0].title).toBe('Backup with damaged files');
    expect(told[0].body).toContain(`document #${ids[0]}`);
    expect(notes(ctx, user)).toHaveLength(0);

    // Repaired: the next backup is intact again, and the old one may go.
    fs.chmodSync(file, 0o640);
    fs.writeFileSync(file, contents);
    const repaired = await service.run('manual');
    expect(repaired.damaged).toBe(0);
    expect((await service.status()).backups.map((b) => b.name)).toEqual([repaired.file]);
  }, 20_000);

  it('keeps the files of newer documents after going back to an older backup (#1181)', async () => {
    const data = temp();
    fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ archive: { mode: 'builtin' } }));
    const open = () => {
      const ctx = new AppContext({ dataDir: data, env: {} });
      return { ctx, local: ctx.archive() as LocalBackend };
    };
    const add = async (local: LocalBackend, title: string) => {
      const { documentId } = await local.ingest(SYSTEM_SCOPE, { data: makePdf([[title]]), filename: `${title}.pdf` }, 'api', { title, skipAnalysis: true });
      const { sha } = local.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files WHERE document_id = ?').get(documentId) as { sha: string };
      const old = new Date(Date.now() - 2 * 3_600_000);
      fs.utimesSync(local.blobs.pathOf(sha), old, old);
      return sha;
    };
    const stop = async ({ ctx, local }: ReturnType<typeof open>) => {
      await local.close();
      ctx.close();
    };
    let now = open();
    const { version } = now.ctx;
    await add(now.local, 'A');
    const dir = temp();
    const { file } = await createBackup(now.ctx, { dir });
    const b = await add(now.local, 'B');
    await stop(now);

    await stageRestore({ dataDir: data, file: path.join(dir, file), version, env: {} });
    await applyPendingRestore(data, {});
    now = open();
    expect((await now.local.maintenance.run()).orphanFiles).toBe(1);
    // Not in the archive any more, but put aside; a month later it is deleted.
    expect(now.local.blobs.has(b)).toBe(false);
    const days = () => fs.readdirSync(now.local.blobs.unknownDir);
    expect(fs.readdirSync(path.join(now.local.blobs.unknownDir, days()[0]))).toEqual([b]);
    expect(await now.local.blobs.purgeUnknown(Date.now() + 29 * 86_400_000)).toBe(0);
    await stop(now);

    // It was the wrong backup: the previous database is put back, and document B is complete again.
    const restore = path.join(data, 'restore');
    const replaced = path.join(restore, fs.readdirSync(restore).find((n) => n.startsWith('replaced-'))!);
    for (const name of fs.readdirSync(data)) if (/^paperless-ai\.db/.test(name)) fs.rmSync(path.join(data, name));
    for (const name of fs.readdirSync(replaced)) if (/^paperless-ai\.db/.test(name)) fs.copyFileSync(path.join(replaced, name), path.join(data, name));
    now = open();
    expect(await now.local.blobs.verify(b)).toBe(true);
    expect((await now.local.maintenance.run()).orphanFiles).toBe(0);
    await stop(now);
  });

  it('leaves the files alone when another instance uses the same folder, and deletes unknown ones after 30 days', async () => {
    const { local, ids } = await archiveWithDocuments();
    const shas = ids.map((id) => (h!.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files WHERE document_id = ?').get(id) as { sha: string }).sha);
    // A second, empty instance on the same folder.
    expect((await new BlobStore(local.blobs.root).gc(() => false, 0)).orphans).toBe(0);
    expect(shas.every((s) => local.blobs.has(s))).toBe(true);
    // One unknown file among known ones.
    expect((await local.blobs.gc((s) => s !== shas[0], 0)).orphans).toBe(1);
    expect(local.blobs.has(shas[0])).toBe(false);
    expect(await local.blobs.purgeUnknown(Date.now() + 32 * 86_400_000)).toBe(1);
    expect(fs.readdirSync(local.blobs.unknownDir)).toEqual([]);
    expect(local.blobs.takeBack(() => true)).toBe(0);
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

  it('fails the backup when the database is damaged, tells the administrators and keeps the last intact backup (#1188)', async () => {
    const data = temp();
    const dir = temp();
    const webhook = await startWebhookCapture();
    let ctx: AppContext | null = null;
    try {
      fs.writeFileSync(
        path.join(data, 'config.json'),
        JSON.stringify({ archive: { mode: 'builtin' }, backup: { dir, keep: 1, webhookUrl: webhook.url } }),
      );
      ctx = new AppContext({ dataDir: data, env: {} });
      const local = ctx.archive() as LocalBackend;
      for (const title of ['Stromrechnung', 'Mietvertrag']) {
        await local.ingest(SYSTEM_SCOPE, { data: makePdf([[`${title} 2024`]]), filename: `${title}.pdf` }, 'api', {
          title,
          skipAnalysis: true,
        });
      }
      const admin = ctx.repos.users.create('chef', 'x', 'admin');
      const user = ctx.repos.users.create('kind', 'x', 'member');
      const good = await new BackupService(ctx).run('manual');
      expect(fs.readdirSync(dir)).toEqual([good.file]);
      await local.close();
      ctx.close();
      ctx = null;

      corruptTableLeaf(path.join(data, 'paperless-ai.db'), 'lib_document_files');

      ctx = new AppContext({ dataDir: data, env: {} });
      const service = new BackupService(ctx);
      await expect(service.run('manual')).rejects.toThrow(/database is damaged/i);
      await expect(service.run('manual')).rejects.toThrow(/database is damaged/i);

      // No damaged backup written, and the last intact backup stays untouched.
      expect(fs.readdirSync(dir)).toEqual([good.file]);
      const status = await service.status();
      expect(status.lastSuccess?.file).toBe(good.file);
      expect(status.lastError?.message).toMatch(/database is damaged/i);
      expect(status.backups.map((b) => b.name)).toEqual([good.file]);

      // Administrators were notified (app + webhook), non-admins were not, and quick_check reflects the damage.
      const told = notes(ctx, admin);
      expect(told).toHaveLength(2);
      expect(told[0].title).toBe('Backup failed');
      expect(told[0].body).toMatch(/database is damaged/i);
      expect(notes(ctx, user)).toHaveLength(0);
      expect(webhook.events).toHaveLength(2);
      expect(webhook.events[0]).toMatchObject({ event: 'backup.failed', message: expect.stringMatching(/database is damaged/i) });
      const quickCheck = ctx.repos.kv.get<string>('archive.quick_check');
      expect(quickCheck).toBeTruthy();
      expect(quickCheck).not.toBe('ok');
    } finally {
      ctx?.close();
      webhook.close();
    }
  });

  it('refuses to restore a backup whose database is damaged even when its checksum matches (#1188)', async () => {
    const data = temp();
    const dir = temp();
    fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ archive: { mode: 'builtin' } }));
    const ctx = new AppContext({ dataDir: data, env: {} });
    const local = ctx.archive() as LocalBackend;
    await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Invoice 2024']]), filename: 'invoice.pdf' }, 'api', {
      title: 'Invoice',
      skipAnalysis: true,
    });
    const version = ctx.version;
    const { file } = await createBackup(ctx, { dir });
    await local.close();
    ctx.close();

    const brokenCore = path.join(dir, 'damaged-paperless-ai.db.tar');
    await repackBackupWithDamagedDb(path.join(dir, file), brokenCore, 'lib_document_files');

    const fresh = temp();
    fs.writeFileSync(path.join(fresh, 'config.json'), '{"setupCompleted": false}');
    await expect(stageRestore({ dataDir: fresh, file: brokenCore, version })).rejects.toThrow(
      /paperless-ai\.db.*damaged|damaged.*paperless-ai\.db/i,
    );
    expect(pendingRestore(fresh)).toBeNull();
    expect(fs.readFileSync(path.join(fresh, 'config.json'), 'utf8')).toBe('{"setupCompleted": false}');

    // CLI restore also refuses the damaged backup with a non-zero exit code.
    const errSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(await cliMain(['restore', brokenCore, '--data', fresh])).toBe(1);
    } finally {
      errSpy.mockRestore();
    }
    expect(pendingRestore(fresh)).toBeNull();
  });

  it('checks the database in paperless mode and still notifies webhooks when tables are unreadable (#1188)', async () => {
    // Empty and non-SQLite files fail checkDatabase directly.
    const scratch = temp();
    const emptyFile = path.join(scratch, 'empty.db');
    fs.writeFileSync(emptyFile, '');
    expect(await checkDatabase(emptyFile)).toMatch(/schema_migrations/);
    const garbageFile = path.join(scratch, 'garbage.db');
    fs.writeFileSync(garbageFile, Buffer.alloc(4096, 0xaa));
    expect(await checkDatabase(garbageFile)).toBeTruthy();

    const data = temp();
    const dir = temp();
    const webhook = await startWebhookCapture();
    let ctx: AppContext | null = null;
    try {
      fs.writeFileSync(
        path.join(data, 'config.json'),
        JSON.stringify({ archive: { mode: 'paperless' }, backup: { dir, keep: 1, webhookUrl: webhook.url } }),
      );
      ctx = new AppContext({ dataDir: data, env: {} });
      ctx.repos.users.create('admin', 'x', 'admin');
      ctx.repos.users.create('alice', 'x', 'member');
      const good = await createBackup(ctx, { dir });
      expect(fs.readdirSync(dir)).toEqual([good.file]);
      ctx.close();
      ctx = null;

      // Damaged users table in paperless mode: createBackup fails, CLI returns 1, and webhook still fires
      // even if reading users or writing notifications fails on the damaged database.
      corruptTableLeaf(path.join(data, 'paperless-ai.db'), 'users');
      ctx = new AppContext({ dataDir: data, env: {} });
      await expect(new BackupService(ctx).run('manual')).rejects.toThrow(/database is damaged/i);
      expect(webhook.events).toHaveLength(1);
      expect(webhook.events[0]).toMatchObject({ event: 'backup.failed', message: expect.stringMatching(/database is damaged/i) });
      expect(fs.readdirSync(dir)).toEqual([good.file]);
      ctx.close();
      ctx = null;

      const errSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      try {
        expect(await cliMain(['backup', '--data', data])).toBe(1);
      } finally {
        errSpy.mockRestore();
      }
    } finally {
      ctx?.close();
      webhook.close();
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

  it('keeps the last backup without damaged files while newer ones have some (#1180)', () => {
    const backups = [14, 13, 12, 11].map((d) => at(2026, 12, d));
    const keep = { daily: 2, weekly: 0, monthly: 0, yearly: 0 };
    const kept = (flawed: number[]) => [...retention(backups, keep, new Set(flawed.map((i) => backups[i].name))).keys()].map(day);
    expect(kept([0, 1])).toEqual(['20261214', '20261213', '20261212']);
    expect(retention(backups, keep, new Set([backups[0].name])).get(backups[1].name)).toEqual(['daily', 'intact']);
    // The newest has none, or all have some: nothing more stays.
    expect(kept([1, 2])).toEqual(['20261214', '20261213']);
    expect(kept([0, 1, 2, 3])).toEqual(['20261214', '20261213']);
  });

  it('keeps all backups newer than the restored one, and the others as set (#1193)', () => {
    // Made every day at noon until the 14th; the one of the 11th was restored on the 14th at one.
    const backups = [at(2026, 12, 14, 13), ...[14, 13, 12, 11, 10, 9].map((d) => at(2026, 12, d, 12))];
    const newer = new Set(backups.slice(1, 4).map((b) => b.name));
    const kept = retention(backups, { daily: 2, weekly: 0, monthly: 0, yearly: 0 }, new Set(), newer);
    expect(backups.map((b) => kept.get(b.name))).toEqual([['newest', 'daily'], ['restored'], ['restored'], ['restored'], ['daily'], undefined, undefined]);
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
