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
import { noteCorruptBlobs, noteDatabaseCheck } from '../archive/maintenance.js';
import { resetFts } from '../archive/schema.js';
import { ReadPool } from '../db/readers.js';
import type { KvRepo } from '../db/repos.js';
import { logger } from '../logger.js';
import { encryptStream } from './crypto.js';
import { TarWriter } from './tar.js';

const log = logger.child({ module: 'backup' });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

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
  /** Files that no longer matched their checksum: they are in the backup as they were (#1180). */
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
  damaged: number;
  /** Documents (ids, the first ones) whose files are missing or damaged. */
  affected: number[];
  encrypted: boolean;
  ms: number;
}

/**
 * Verify that a SQLite database file is readable and passes SQLite's quick_check (#1188).
 * Returns null when intact, or a concise description of the problem.
 */
export async function checkDatabase(file: string): Promise<string | null> {
  let db: Database.Database | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    const problem = await ReadPool.quickCheck(db);
    if (problem) return problem;
    const hasSchema = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    if (!hasSchema) return 'missing schema_migrations table';
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    try {
      db?.close();
    } catch {
      // Already failing or closed.
    }
  }
}

/**
 * Like checkDatabase, for a copy that may be changed: damage in nothing but the full text index is no
 * reason to refuse it, the documents are intact and the archive fills the emptied index at its start.
 */
export async function checkCopy(file: string): Promise<{ problem: string | null; indexEmptied: boolean }> {
  const problem = await checkDatabase(file);
  if (!problem) return { problem, indexEmptied: false };
  try {
    const db = new Database(file, { fileMustExist: true });
    try {
      resetFts(db);
    } finally {
      db.close();
    }
  } catch {
    return { problem, indexEmptied: false };
  }
  return (await checkDatabase(file)) ? { problem, indexEmptied: false } : { problem: null, indexEmptied: true };
}

/** Errors of the backup folder name it: "ENOSPC: no space left on device, write" alone helps nobody. */
function folderError(dir: string, err: unknown): Error {
  return new Error(`Cannot write to the backup folder ${dir}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
}

async function inFolder<T>(dir: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (err) {
    throw folderError(dir, err);
  }
}

/** Half-written backups of runs that ended without cleaning up (crash, power failure). */
async function removeParts(dir: string, olderThanMs: number): Promise<void> {
  for (const name of await fsp.readdir(dir).catch(() => [] as string[])) {
    if (!/^\.paperless-ai-backup-.*\.part$/.test(name)) continue;
    const st = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > olderThanMs) await fsp.rm(path.join(dir, name), { force: true }).catch(() => undefined);
  }
}

/** Copies of the database in the data folder that such runs left behind. */
async function removeWorkFolders(dataDir: string): Promise<void> {
  for (const name of await fsp.readdir(dataDir).catch(() => [] as string[])) {
    if (!/^\.backup-[A-Za-z0-9]{6}$/.test(name)) continue;
    const st = await fsp.stat(path.join(dataDir, name)).catch(() => null);
    if (st?.isDirectory() && Date.now() - st.mtimeMs > DAY)
      await fsp.rm(path.join(dataDir, name), { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The documents these files belong to (not those in the trash). */
export function documentsOf(db: Database.Database, shas: string[]): { id: number; title: string }[] {
  if (!shas.length) return [];
  const find = db.prepare(
    `SELECT DISTINCT d.id, d.title FROM lib_document_files f JOIN lib_documents d ON d.id = f.document_id
     WHERE f.blob_sha256 = ? AND d.deleted_at IS NULL`,
  );
  const found = new Map<number, string>();
  for (const sha of shas) for (const d of find.all(sha) as { id: number; title: string }[]) found.set(d.id, d.title);
  return [...found].map(([id, title]) => ({ id, title })).sort((a, b) => a.id - b.id);
}

/** "documents #3, #7 …" for messages: only the ids, the titles may be of a private library. */
export function documentList(ids: number[], max = 10): string {
  if (!ids.length) return '';
  return `document${ids.length > 1 ? 's' : ''} ${ids
    .slice(0, max)
    .map((id) => `#${id}`)
    .join(', ')}${ids.length > max ? ' …' : ''}`;
}

/** The folder of the backup files. */
export function backupDir(ctx: AppContext): string {
  return path.resolve(ctx.cfg.backup.dir || path.join(ctx.dataDir, 'backups', 'archive'));
}

function stamp(d: Date): string {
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

/**
 * The content of a stored file, and its SHA-256 at the end. What the disk cannot read any more (EIO)
 * is filled with zeros: the file is damaged then, but the backup of all others goes on.
 */
async function* readBlob(file: string, size: number, onDone: (sha256: string) => void): AsyncGenerator<Buffer> {
  const hash = createHash('sha256');
  let read = 0;
  try {
    for await (const chunk of fs.createReadStream(file) as AsyncIterable<Buffer>) {
      hash.update(chunk);
      read += chunk.length;
      yield chunk;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EIO') throw err;
    while (read < size) {
      const zeros = Buffer.alloc(Math.min(size - read, 1 << 20));
      hash.update(zeros);
      read += zeros.length;
      yield zeros;
    }
    onDone('');
    return;
  }
  onDone(hash.digest('hex'));
}

export async function fsyncFile(file: string): Promise<void> {
  const fh = await fsp.open(file, 'r+');
  try {
    await fh.sync();
  } finally {
    await fh.close();
  }
}

/**
 * A free name for a backup and its temporary file, opened. Another instance may use the same folder
 * and start in the same second (#1193): whoever has the temporary file has the name, the other one
 * takes the next second.
 */
async function reserveName(dir: string, ending: string): Promise<{ name: string; at: Date; part: string; file: fsp.FileHandle }> {
  for (;;) {
    const at = new Date();
    const name = `paperless-ai-backup-${stamp(at)}${ending}`;
    const part = path.join(dir, `.${name}.part`);
    const taken = () => fs.existsSync(path.join(dir, name));
    if (!taken()) {
      const file = await inFolder(dir, () =>
        fsp.open(part, 'wx', 0o600).catch((err: NodeJS.ErrnoException) => {
          if (err.code === 'EEXIST') return null;
          throw err;
        }),
      );
      // Asked again: the other one may have finished between the question and the opening.
      if (file && !taken()) return { name, at, part, file };
      if (file) {
        await file.close();
        await fsp.rm(part, { force: true });
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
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
  await inFolder(opts.dir, () => fsp.mkdir(opts.dir, { recursive: true }));
  // Before this backup: after it is too late when they are what fills the disk. A file still being
  // written (by the command line tool) is younger.
  await removeParts(opts.dir, HOUR);
  await removeWorkFolders(ctx.dataDir);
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
  let reserved: Awaited<ReturnType<typeof reserveName>> | null = null;
  try {
    // Opened here, not by a stream: a folder that cannot be written to is an error of this function,
    // not an event nobody listens to yet (it ended the whole server, #1187).
    reserved = await reserveName(opts.dir, `.tar${encrypted ? '.enc' : ''}`);
    const { name, at, part } = reserved;
    const target = path.join(opts.dir, name);
    // A consistent copy of the database, then the files it knows (the store keeps them meanwhile).
    const db = path.join(work, 'paperless-ai.db');
    await ctx.db.backup(db);
    const { problem, indexEmptied } = await checkCopy(db);
    noteDatabaseCheck(ctx.repos.kv, problem);
    if (problem) throw new Error(`The database is damaged (${problem})`);
    if (indexEmptied) {
      log.warn('The full text index of the archive is damaged: the backup is made without it, a restore builds it again');
      if (loaded instanceof LocalBackend) void loaded.repairFts();
    }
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

    const cipher = encrypted ? await encryptStream(opts.password!) : null;
    const tarStream = new PassThrough();
    const out = reserved.file.createWriteStream();
    let writeError: unknown = null;
    out.once('error', (err) => (writeError = err));
    const written = cipher ? pipeline(tarStream, cipher, out) : pipeline(tarStream, out);
    // Awaited at the end; when it fails before (full disk), the tar writer notices and reports it.
    written.catch(() => undefined);
    const tar = new TarWriter(tarStream);
    const checksums: Record<string, string> = {};
    const missing: string[] = [];
    const damaged: string[] = [];
    try {
      const format: BackupFormat = {
        format: BACKUP_FORMAT,
        app: 'paperless-ai',
        version: ctx.version,
        // As in the name: a restore compares it with the names of the other backups.
        createdAt: at.toISOString(),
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
        // Blobs are named by their checksum: checked here, and by the restore again.
        else
          await tar.addStream(
            `files/${sha.slice(0, 2)}/${sha.slice(2, 4)}/${sha}`,
            st.size,
            readBlob(file, st.size, (actual) => actual !== sha && damaged.push(sha)),
            st.mtimeMs,
          );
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
      const full = writeError;
      tarStream.destroy(err as Error);
      await written.catch(() => undefined);
      throw full ? folderError(opts.dir, full) : err;
    }
    // Complete and on disk before it gets its real name.
    await inFolder(opts.dir, async () => {
      await fsyncFile(part);
      await fsp.rename(part, target);
    });
    const dirHandle = await fsp.open(opts.dir, 'r').catch(() => null);
    await dirHandle?.sync().catch(() => undefined);
    await dirHandle?.close();
    if (missing.length) log.warn(`Backup ${name}: ${missing.length} file(s) of the archive are missing in the store`);
    if (damaged.length) log.warn(`Backup ${name}: ${damaged.length} file(s) of the archive are damaged`);
    // Shown under Settings → Archive & connection, and checked first by the hourly maintenance.
    noteCorruptBlobs(ctx.repos.kv, [...damaged, ...missing]);
    const bytes = (await fsp.stat(target)).size;
    return {
      file: name,
      bytes,
      documents,
      files: shas.length - missing.length,
      missing: missing.length,
      damaged: damaged.length,
      affected: documentsOf(ctx.db, [...damaged, ...missing])
        .slice(0, 20)
        .map((d) => d.id),
      encrypted,
      ms: Date.now() - started,
    };
  } catch (err) {
    // The error of the backup is the one to report, not that of the cleanup.
    if (reserved) {
      await reserved.file.close().catch(() => undefined);
      await fsp.rm(reserved.part, { force: true }).catch(() => undefined);
    }
    throw err;
  } finally {
    release?.();
    await fsp
      .rm(work, { recursive: true, force: true })
      .catch((err: unknown) => log.warn(`Could not remove ${work}: ${err instanceof Error ? err.message : String(err)}`));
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

/** After a restore, the backups with a newer state stay this long, like the files of newer documents (#1181). */
const KEEP_NEWER_MS = 30 * DAY;

/** Which backup this instance was restored from, and the backups it has made since then (#1193). */
interface RestoredFrom {
  /** When the restored backup was made. */
  backupAt: string;
  restoredAt: string;
  own: string[];
}

/** Remember what was restored: the folder may hold backups with a newer state. */
export function noteRestored(kv: KvRepo, backupAt: string): void {
  kv.set('backup.restored', { backupAt, restoredAt: new Date().toISOString(), own: [] } satisfies RestoredFrom);
}

/** A backup of this instance, made after the restore: it follows the numbers of the settings. */
export function noteOwnBackup(kv: KvRepo, name: string): void {
  const from = kv.get<RestoredFrom>('backup.restored');
  if (!from) return;
  if (Date.now() - Date.parse(from.restoredAt) > KEEP_NEWER_MS) kv.delete('backup.restored');
  else kv.set('backup.restored', { ...from, own: [...from.own, name] } satisfies RestoredFrom);
}

/** The backups that are newer than the restored one and not of this instance (names). */
export function backupsOfNewerState(kv: KvRepo, backups: BackupFileInfo[]): Set<string> {
  const from = kv.get<RestoredFrom>('backup.restored');
  if (!from || Date.now() - Date.parse(from.restoredAt) > KEEP_NEWER_MS) return new Set();
  const own = new Set(from.own);
  return new Set(backups.filter((b) => b.createdAt > from.backupAt && !own.has(b.name)).map((b) => b.name));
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
const PERIODS: [keyof Retention, (d: Date) => string][] = [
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
 * `flawed`: backups with damaged or missing files (#1180). While the newest is one, the last without stays.
 * `ofNewerState`: backups that are newer than the restored one (#1193). They all stay and take no
 * place of the others: a backup of the restored state is younger, but does not replace them.
 */
export function retention(
  backups: BackupFileInfo[],
  keep: Retention,
  flawed: ReadonlySet<string> = new Set(),
  ofNewerState: ReadonlySet<string> = new Set(),
): Map<string, BackupKeptFor[]> {
  const all = [...backups].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.name.localeCompare(a.name));
  const newestFirst = all.filter((b) => !ofNewerState.has(b.name));
  const kept = new Map<string, BackupKeptFor[]>();
  const add = (name: string, why: BackupKeptFor) => kept.set(name, [...(kept.get(name) ?? []), why]);
  if (newestFirst[0]) add(newestFirst[0].name, 'newest');
  for (const b of all) if (ofNewerState.has(b.name)) add(b.name, 'restored');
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
  const intact = newestFirst.find((b) => !flawed.has(b.name));
  if (intact && intact !== newestFirst[0]) add(intact.name, 'intact');
  return kept;
}

/** Delete the backups the retention does not keep; also half-written files of crashed runs. */
export async function pruneBackups(
  dir: string,
  keep: Retention,
  flawed?: ReadonlySet<string>,
  ofNewerState?: ReadonlySet<string>,
): Promise<string[]> {
  const removed: string[] = [];
  const backups = await listBackups(dir);
  const kept = retention(backups, keep, flawed, ofNewerState);
  for (const b of backups) {
    if (kept.has(b.name)) continue;
    await fsp.rm(path.join(dir, b.name), { force: true });
    removed.push(b.name);
  }
  await removeParts(dir, DAY);
  return removed;
}
