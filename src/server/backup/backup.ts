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
import { PassThrough, Transform, pipeline as pipeStreams, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import type { AppContext } from '../context.js';
import type { BackupKeptFor } from '../../shared/api.js';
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
  /** Files in the backup whose content does not match their checksum (not noted by older versions). */
  damaged?: string[];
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
  /** Checksums of the files that were already damaged in the store. */
  damaged: string[];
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
  // pipeline, not pipe: a read error (EMFILE, EIO) must reach the tar writer, not escape as an uncaught 'error'.
  const source: Readable = pipeStreams(fs.createReadStream(file), hashing((sha) => (checksums[name] = sha)), () => undefined);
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
  opts: { dir: string; password?: string; includeIndex?: boolean; onProgress?: (done: number, total: number) => void },
): Promise<BackupResult> {
  const started = Date.now();
  const encrypted = Boolean(opts.password);
  await fsp.mkdir(opts.dir, { recursive: true });
  let name = `paperless-ai-backup-${stamp()}.tar${encrypted ? '.enc' : ''}`;
  // Two backups within one second: the second waits for its own name.
  while (fs.existsSync(path.join(opts.dir, name))) {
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
    const damaged: string[] = [];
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
        else {
          // Blobs are named by their checksum: a damaged one is noted here and left out by the restore.
          let actual = '';
          const source: Readable = pipeStreams(
            fs.createReadStream(file),
            hashing((h) => (actual = h)),
            () => undefined,
          );
          await tar.addStream(`files/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`, st.size, source, st.mtimeMs);
          if (actual !== sha) damaged.push(sha);
        }
        opts.onProgress?.(++done, shas.length);
      }
      const manifest: BackupManifest = {
        documents,
        files: shas.length - missing.length,
        missing,
        damaged,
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
    if (damaged.length) log.warn(`Backup ${name}: ${damaged.length} file(s) of the archive are damaged in the store`);
    const bytes = (await fsp.stat(target)).size;
    return {
      file: name,
      bytes,
      documents,
      files: shas.length - missing.length,
      missing: missing.length,
      damaged,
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

/** The backup files in `dir`, newest first. */
export async function listBackups(dir: string): Promise<BackupFileInfo[]> {
  const names = await fsp.readdir(dir).catch(() => [] as string[]);
  const out: BackupFileInfo[] = [];
  for (const name of names) {
    const m = BACKUP_NAME.exec(name);
    if (!m) continue;
    const st = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (!st?.isFile()) continue;
    const [d, t] = [m[1], m[2]];
    const created = new Date(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +t.slice(0, 2), +t.slice(2, 4), +t.slice(4, 6));
    out.push({ name, bytes: st.size, createdAt: created.toISOString(), encrypted: Boolean(m[3]) });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/**
 * Where the backup folder lies, as seen from the server (#1115):
 * - `data`: on the same mount as the data folder (the default is inside it); when that volume or
 *   disk is lost, the backups go with it.
 * - `container`: in the own file system of a Docker or Podman container, mounted from nowhere; gone when
 *   the container is recreated.
 * - `separate`: on another mount (a folder mounted for the backups, a share, another disk).
 * The mounts come from /proc/self/mountinfo (Linux); without it, from the devices of the folders.
 */
export function backupLocation(
  dir: string,
  dataDir: string,
  mounts: string[] | null = readMounts(),
  inDocker = fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv'),
): 'separate' | 'data' | 'container' {
  if (mounts) {
    const mountOf = (p: string) => {
      const abs = existingRealPath(p);
      return mounts.filter((m) => m === '/' || abs === m || abs.startsWith(`${m}/`)).sort((a, b) => b.length - a.length)[0] ?? '/';
    };
    const backup = mountOf(dir);
    if (backup === '/' && inDocker) return 'container';
    return backup === mountOf(dataDir) ? 'data' : 'separate';
  }
  // The device of the folder, or of its nearest existing parent while it is not made yet.
  const devOf = (p: string) => {
    for (let cur = path.resolve(p); ; cur = path.dirname(cur)) {
      try {
        return fs.statSync(cur).dev;
      } catch {
        if (path.dirname(cur) === cur) return null;
      }
    }
  };
  const backup = devOf(dir);
  return backup !== null && backup === devOf(dataDir) ? 'data' : 'separate';
}

/** Mount points of this process, or null where /proc/self/mountinfo does not exist. */
function readMounts(): string[] | null {
  try {
    return fs
      .readFileSync('/proc/self/mountinfo', 'utf8')
      .split('\n')
      .map((line) => line.split(' ')[4])
      .filter((m): m is string => Boolean(m))
      .map((m) => m.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))));
  } catch {
    return null;
  }
}

/** The real path of a folder that may not exist yet: its nearest existing parent, resolved, plus the rest. */
function existingRealPath(p: string): string {
  let cur = path.resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

/** How many backups to keep per period (#1121); 0 switches a period off. */
export interface Retention {
  daily: number;
  weekly: number;
  monthly: number;
  yearly: number;
}

/** ISO 8601 week of a local date, e.g. "2026-W51" (a week starts on Monday; week 1 holds the year's first Thursday). */
function isoWeek(d: Date): string {
  const day = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const week = Math.ceil(((day.getTime() - Date.UTC(day.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${week}`;
}

/** The period a backup belongs to, by its local time (as in its name). */
const PERIODS: [Exclude<BackupKeptFor, 'newest'>, (d: Date) => string][] = [
  ['daily', (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`],
  ['weekly', isoWeek],
  ['monthly', (d) => `${d.getFullYear()}-${d.getMonth()}`],
  ['yearly', (d) => String(d.getFullYear())],
];

/**
 * Which backups stay, and why (#1121), as restic and Borg keep snapshots: for each period, the newest
 * backup of each of the last n periods that have one. A period without a backup (the computer was
 * off on that day or in that week) is skipped, not counted, so the next older backup stands in for
 * it. One file can count for several periods; the newest backup always stays. The rest is deleted.
 */
export function retention(backups: BackupFileInfo[], keep: Retention): Map<string, BackupKeptFor[]> {
  const newestFirst = [...backups].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  const kept = new Map<string, BackupKeptFor[]>();
  const add = (name: string, why: BackupKeptFor) => kept.set(name, [...(kept.get(name) ?? []), why]);
  if (newestFirst[0]) add(newestFirst[0].name, 'newest');
  for (const [why, periodOf] of PERIODS) {
    const n = keep[why];
    let last: string | null = null;
    let count = 0;
    for (const b of newestFirst) {
      if (count >= n) break;
      const period = periodOf(new Date(b.createdAt));
      if (period === last) continue;
      last = period;
      add(b.name, why);
      count++;
    }
  }
  return kept;
}

/** Delete the backups the retention does not keep; also half-written files of crashed runs. */
export async function pruneBackups(dir: string, keep: Retention): Promise<string[]> {
  const removed: string[] = [];
  const backups = await listBackups(dir);
  const kept = retention(backups, keep);
  for (const b of backups) {
    if (kept.has(b.name)) continue;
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
