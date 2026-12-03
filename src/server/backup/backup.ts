/**
 * Backups of the whole instance (#1076, docs/guide/backup.md): one file with the settings, the
 * database and the files of the built-in archive, made while Paperless-AI runs.
 *
 *   format.json          what the file is (written first: checked before anything is unpacked)
 *   config.json          the settings as stored (not the environment variables)
 *   paperless-ai.db      a consistent copy of the database (SQLite online backup)
 *   index.db             the search index of "Ask your archive" (optional)
 *   files/ab/cd/<sha256> the files of the built-in archive the copy of the database knows
 *   manifest.json        counts and checksums (written last)
 *
 * With a password the tar stream is encrypted (crypto.ts). The file is written under a temporary
 * name and renamed when complete, so that a sync client never uploads half a backup.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PassThrough, Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import type { AppContext } from '../context.js';
import { LocalBackend } from '../archive/backend.js';
import { BlobStore } from '../archive/blobs.js';
import { logger } from '../logger.js';
import { encryptStream } from './crypto.js';
import { TarWriter } from './tar.js';

const log = logger.child({ module: 'backup' });

export const BACKUP_FORMAT = 1;
/** Names of backup files: paperless-ai-backup-20261202-030000.tar(.enc). */
export const BACKUP_NAME = /^paperless-ai-backup-(\d{8})-(\d{6})\.tar(\.enc)?$/;

export interface BackupFormat {
  format: number;
  app: 'paperless-ai';
  version: string;
  createdAt: string;
  mode: 'builtin' | 'paperless';
}

export interface BackupManifest {
  documents: number | null;
  files: number;
  /** Files the database knows that were not in the store (a damaged archive). */
  missing: string[];
  includesIndex: boolean;
  /** SHA-256 of config.json, paperless-ai.db and index.db. */
  checksums: Record<string, string>;
  /** Settings that came from environment variables (names only): set them again on a new instance. */
  environment: string[];
}

export interface BackupResult {
  file: string;
  bytes: number;
  documents: number | null;
  files: number;
  missing: number;
  encrypted: boolean;
  ms: number;
}

/** The folder of the backup files. */
export function backupDir(ctx: AppContext): string {
  return path.resolve(ctx.cfg.backup.dir || path.join(ctx.dataDir, 'backups', 'archive'));
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** A stream through which the bytes pass while their SHA-256 is computed. */
function hashing(onDone: (sha256: string) => void): Transform {
  const hash = createHash('sha256');
  return new Transform({
    transform(chunk: Buffer, _e, done) {
      hash.update(chunk);
      done(null, chunk);
    },
    flush(done) {
      onDone(hash.digest('hex'));
      done();
    },
  });
}

/** Add a file to the backup and note its checksum. */
async function addFile(tar: TarWriter, name: string, file: string, checksums: Record<string, string>): Promise<void> {
  const st = await fsp.stat(file);
  const source: Readable = fs.createReadStream(file).pipe(hashing((sha) => (checksums[name] = sha)));
  await tar.addStream(name, st.size, source, st.mtimeMs);
}

async function fsyncFile(file: string): Promise<void> {
  const fh = await fsp.open(file, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/**
 * Write a backup into `dir`. `password`: encrypt it. Progress: files written of all files.
 */
export async function createBackup(
  ctx: AppContext,
  opts: {
    dir: string;
    password?: string;
    includeIndex?: boolean;
    onProgress?: (done: number, total: number) => void;
    /** Names already used elsewhere (on a remote target): a new backup never gets one of them. */
    taken?: ReadonlySet<string>;
  },
): Promise<BackupResult> {
  const started = Date.now();
  const encrypted = Boolean(opts.password);
  await fsp.mkdir(opts.dir, { recursive: true });
  let name = `paperless-ai-backup-${stamp()}.tar${encrypted ? '.enc' : ''}`;
  // Two backups within one second: the second waits for its own name.
  while (fs.existsSync(path.join(opts.dir, name)) || opts.taken?.has(name)) {
    await new Promise((r) => setTimeout(r, 1000));
    name = `paperless-ai-backup-${stamp()}.tar${encrypted ? '.enc' : ''}`;
  }
  const target = path.join(opts.dir, name);
  const part = path.join(opts.dir, `.${name}.part`);
  const work = await fsp.mkdtemp(path.join(ctx.dataDir, '.backup-'));
  // The store of the running archive, so that its cleanup waits; a command line tool reads the folder
  // (a file the server removes meanwhile is noted as missing).
  const loaded = ctx.loadedArchive;
  const store =
    ctx.cfg.archive.mode !== 'builtin'
      ? null
      : loaded instanceof LocalBackend
        ? loaded.blobs
        : new BlobStore(ctx.cfg.archive.builtin.storageDir || path.join(ctx.dataDir, 'library'));
  const release = store?.hold();
  try {
    // A consistent copy of the database, then the files it knows (the store keeps them meanwhile).
    const db = path.join(work, 'paperless-ai.db');
    await ctx.db.backup(db);
    const index = opts.includeIndex ? path.join(work, 'index.db') : null;
    if (index) await ctx.indexDb.backup(index);
    let shas: string[] = [];
    let documents: number | null = null;
    if (store) {
      const copy = new Database(db, { readonly: true });
      try {
        shas = (
          copy
            .prepare(
              "SELECT sha256 FROM blobs UNION SELECT sha256 FROM lib_intake WHERE status = 'pending' AND sha256 IS NOT NULL ORDER BY 1",
            )
            .all() as { sha256: string }[]
        ).map((r) => r.sha256);
        documents = (copy.prepare('SELECT COUNT(*) AS n FROM lib_documents WHERE deleted_at IS NULL').get() as { n: number }).n;
      } finally {
        copy.close();
      }
    }

    const tarStream = new PassThrough();
    const out = fs.createWriteStream(part, { mode: 0o600 });
    const written = encrypted ? pipeline(tarStream, await encryptStream(opts.password!), out) : pipeline(tarStream, out);
    const tar = new TarWriter(tarStream);
    const checksums: Record<string, string> = {};
    const missing: string[] = [];
    try {
      const format: BackupFormat = {
        format: BACKUP_FORMAT,
        app: 'paperless-ai',
        version: ctx.version,
        createdAt: new Date().toISOString(),
        mode: ctx.cfg.archive.mode,
      };
      await tar.addBuffer('format.json', Buffer.from(JSON.stringify(format, null, 2)));
      const config = Buffer.from(ctx.config.storedJson());
      checksums['config.json'] = createHash('sha256').update(config).digest('hex');
      await tar.addBuffer('config.json', config);
      await addFile(tar, 'paperless-ai.db', db, checksums);
      if (index) await addFile(tar, 'index.db', index, checksums);
      let done = 0;
      for (const sha of shas) {
        const file = store!.pathOf(sha);
        const st = await fsp.stat(file).catch(() => null);
        if (!st) missing.push(sha);
        // Blobs are named by their checksum: the restore checks each one.
        else
          await tar.addStream(
            `files/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
            st.size,
            fs.createReadStream(file),
            st.mtimeMs,
          );
        opts.onProgress?.(++done, shas.length);
      }
      const manifest: BackupManifest = {
        documents,
        files: shas.length - missing.length,
        missing,
        includesIndex: Boolean(index),
        checksums,
        environment: [...new Set(Object.values(ctx.config.lockedPaths))].sort(),
      };
      await tar.addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
      await tar.finish();
      tarStream.end();
      await written;
    } catch (err) {
      tarStream.destroy(err as Error);
      await written.catch(() => undefined);
      throw err;
    }
    // Complete and on disk before it gets its real name.
    await fsyncFile(part);
    await fsp.rename(part, target);
    const dirHandle = await fsp.open(opts.dir, 'r').catch(() => null);
    await dirHandle?.sync().catch(() => undefined);
    await dirHandle?.close();
    if (missing.length) log.warn(`Backup ${name}: ${missing.length} file(s) of the archive are missing in the store`);
    const bytes = (await fsp.stat(target)).size;
    return {
      file: name,
      bytes,
      documents,
      files: shas.length - missing.length,
      missing: missing.length,
      encrypted,
      ms: Date.now() - started,
    };
  } catch (err) {
    await fsp.rm(part, { force: true });
    throw err;
  } finally {
    release?.();
    await fsp.rm(work, { recursive: true, force: true });
  }
}

export interface BackupFileInfo {
  name: string;
  bytes: number;
  createdAt: string;
  encrypted: boolean;
}

/** A file named like a backup (its time comes from the name), or null. */
export function backupFileInfo(name: string, bytes: number): BackupFileInfo | null {
  const m = BACKUP_NAME.exec(name);
  if (!m) return null;
  const [d, t] = [m[1], m[2]];
  const created = new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6));
  return { name, bytes, createdAt: created.toISOString(), encrypted: Boolean(m[3]) };
}

/** The backup files in `dir`, newest first. */
export async function listBackups(dir: string): Promise<BackupFileInfo[]> {
  const names = await fsp.readdir(dir).catch(() => [] as string[]);
  const out: BackupFileInfo[] = [];
  for (const name of names) {
    if (!BACKUP_NAME.test(name)) continue;
    const st = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (!st?.isFile()) continue;
    out.push(backupFileInfo(name, st.size)!);
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/** Delete the oldest backups so that `keep` remain; also half-written files of crashed runs. */
export async function pruneBackups(dir: string, keep: number): Promise<string[]> {
  const removed: string[] = [];
  for (const b of (await listBackups(dir)).slice(keep)) {
    await fsp.rm(path.join(dir, b.name), { force: true });
    removed.push(b.name);
  }
  for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
    if (!/^\.paperless-ai-backup-.*\.part$/.test(name)) continue;
    const st = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 24 * 3_600_000) await fsp.rm(path.join(dir, name), { force: true });
  }
  return removed;
}
