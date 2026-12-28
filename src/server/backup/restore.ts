/**
 * Restoring a backup (#1076): the file is read and checked completely (format, version, the
 * checksum of every part) into data/restore/pending; only a complete backup with a correct database
 * is marked ready. Single files of the archive that are damaged do not stop it (#1180): they are
 * listed and put aside. It is put in place at the next start, before the database is opened: the database,
 * the settings and the search index of the instance move to data/restore/replaced-<time>, the
 * files of the archive are added to its store.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PassThrough } from 'node:stream';
import { ConfigStore } from '../config/store.js';
import { logger } from '../logger.js';
import { compareVersions } from '../util/version.js';
import Database from 'better-sqlite3';
import { overwriteDamaged, sha256Of } from '../archive/blobs.js';
import { noteCorruptBlobs } from '../archive/maintenance.js';
import { tellAdmins } from '../adminNotice.js';
import type { AppContext } from '../context.js';
import {
  BACKUP_FORMAT,
  checkCopy,
  documentList,
  documentsOf,
  fsyncFile,
  noteRestored,
  type BackupFormat,
  type BackupManifest,
} from './backup.js';
import { BackupPasswordError, decryptStream, ENCRYPTION_MAGIC } from './crypto.js';
import { readTar } from './tar.js';

const log = logger.child({ module: 'backup' });

const FILE_ENTRY = /^files\/([0-9a-f]{2})\/([0-9a-f]{2})\/([0-9a-f]{64})$/;
const PARTS = ['config.json', 'paperless-ai.db', 'index.db'] as const;

export interface StagedRestore {
  format: BackupFormat;
  manifest: BackupManifest;
  stagedAt: string;
  /** Files of the backup that do not match their checksum. */
  damaged: string[];
  /** Files this instance has, but damaged: replaced by the ones of the backup. */
  repair: string[];
  /** Documents whose files are damaged or missing in the backup. */
  affected: { id: number; title: string }[];
}

const stageDir = (dataDir: string) => path.join(dataDir, 'restore', 'pending');
const readyFile = (dataDir: string) => path.join(stageDir(dataDir), 'READY');

/** Whether the file is encrypted (it starts with the marker of crypto.ts). */
export async function isEncrypted(file: string): Promise<boolean> {
  const fh = await fsp.open(file, 'r');
  try {
    const head = Buffer.alloc(ENCRYPTION_MAGIC.length);
    await fh.read(head, 0, head.length, 0);
    return head.equals(ENCRYPTION_MAGIC);
  } finally {
    await fh.close();
  }
}

/** The folder of the archive's files under the settings in `configDir` (of this instance, or of the backup) and the environment. */
const storeRoot = (dataDir: string, env: NodeJS.ProcessEnv, configDir = dataDir) =>
  path.resolve(ConfigStore.load(configDir, env).current.archive.builtin.storageDir || path.join(dataDir, 'library'));

/** The documents of the unpacked database these files belong to. */
function affectedDocuments(file: string, shas: string[]): StagedRestore['affected'] {
  if (!shas.length) return [];
  try {
    const db = new Database(file, { readonly: true });
    try {
      return documentsOf(db, shas);
    } finally {
      db.close();
    }
  } catch (err) {
    log.warn(`Could not look up the documents of the damaged files: ${(err as Error).message}`);
    return [];
  }
}

/** Write a stream to a file and give its SHA-256. */
async function save(content: AsyncIterable<Buffer>, file: string): Promise<string> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const hash = createHash('sha256');
  const out = fs.createWriteStream(file, { mode: 0o600 });
  await pipeline(
    content,
    async function* (source) {
      for await (const chunk of source as AsyncIterable<Buffer>) {
        hash.update(chunk);
        yield chunk;
      }
    },
    out,
  );
  return hash.digest('hex');
}

async function text(content: AsyncIterable<Buffer>, max = 10 * 1024 * 1024): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of content) {
    size += c.length;
    if (size > max) throw new Error('The backup file is damaged (a description is too large)');
    parts.push(c);
  }
  return Buffer.concat(parts).toString('utf8');
}

/**
 * Check a backup file completely and unpack it for the next start. Throws for a wrong password,
 * a damaged database, an incomplete file, or one made by a newer version.
 */
export async function stageRestore(opts: {
  dataDir: string;
  file: string;
  password?: string;
  version: string;
  env?: NodeJS.ProcessEnv;
}): Promise<StagedRestore> {
  const dir = stageDir(opts.dataDir);
  // The files this instance has already (none in a fresh installation).
  const store = fs.existsSync(path.join(opts.dataDir, 'config.json')) ? storeRoot(opts.dataDir, opts.env ?? process.env) : null;
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  try {
    const encrypted = await isEncrypted(opts.file);
    if (encrypted && !opts.password) throw new BackupPasswordError('This backup is encrypted: enter its password');
    const plain = new PassThrough({ highWaterMark: 1 << 20 });
    // A decryption error (wrong password, damage) ends the tar stream and is the error to report.
    let readError: unknown = null;
    const reading = (
      encrypted
        ? pipeline(fs.createReadStream(opts.file), decryptStream(opts.password!), plain)
        : pipeline(fs.createReadStream(opts.file), plain)
    ).catch((err: unknown) => {
      readError ??= err;
      plain.destroy(err as Error);
    });
    let format: BackupFormat | null = null;
    let manifest: BackupManifest | null = null;
    const checksums: Record<string, string> = {};
    let files = 0;
    const damaged: string[] = [];
    const repair: string[] = [];
    const onEntry = async (entry: { name: string }, content: AsyncIterable<Buffer>) => {
      if (!format) {
        if (entry.name !== 'format.json') throw new Error('This is not a backup of Paperless-AI');
        const f = JSON.parse(await text(content)) as BackupFormat;
        if (f.app !== 'paperless-ai') throw new Error('This is not a backup of Paperless-AI');
        if (!Number.isInteger(f.format) || f.format > BACKUP_FORMAT || compareVersions(f.version, opts.version) > 0)
          throw new Error(
            `This backup was made with Paperless-AI ${f.version}: update this instance first (it runs ${opts.version})`,
          );
        format = f;
        return;
      }
      if ((PARTS as readonly string[]).includes(entry.name)) {
        checksums[entry.name] = await save(content, path.join(dir, entry.name));
        return;
      }
      const m = FILE_ENTRY.exec(entry.name);
      if (m) {
        if (m[3].slice(0, 2) !== m[1] || m[3].slice(2, 4) !== m[2])
          throw new Error('The backup file is damaged (a wrong file name)');
        const file = path.join(dir, 'files', m[1], m[2], m[3]);
        files++;
        if ((await save(content, file)) !== m[3]) {
          // Not into the store, where it would pass for the document; kept to look at.
          await fsp.mkdir(path.join(dir, 'damaged'), { recursive: true });
          await fsp.rename(file, path.join(dir, 'damaged', m[3]));
          damaged.push(m[3]);
          return;
        }
        const own = store && path.join(store, 'blobs', m[1], m[2], m[3]);
        if (own && fs.existsSync(own) && (await sha256Of(own)) !== m[3]) repair.push(m[3]);
        return;
      }
      if (entry.name === 'manifest.json') manifest = JSON.parse(await text(content)) as BackupManifest;
    };
    try {
      await readTar(plain, onEntry);
    } catch (err) {
      const cause = readError;
      plain.destroy();
      await reading;
      throw cause ?? err;
    }
    await reading;
    if (readError) throw readError;
    const fmt = format as BackupFormat | null;
    const man = manifest as BackupManifest | null;
    if (!fmt || !man) throw new Error('The backup file is incomplete (no description of its content)');
    for (const part of ['config.json', 'paperless-ai.db', ...(man.includesIndex ? ['index.db'] : [])]) {
      if (!checksums[part]) throw new Error(`The backup file is incomplete (${part} is missing)`);
      if (man.checksums[part] !== checksums[part])
        throw new Error(`The backup file is damaged (${part} does not match its checksum)`);
    }
    if (files !== man.files) throw new Error('The backup file is incomplete (files of the archive are missing)');
    const { problem, indexEmptied } = await checkCopy(path.join(dir, 'paperless-ai.db'));
    if (problem) throw new Error(`The backup file is damaged (paperless-ai.db: ${problem})`);
    if (indexEmptied) log.warn('The full text index in this backup is damaged: it is built again after the restore');
    const affected = affectedDocuments(path.join(dir, 'paperless-ai.db'), [...damaged, ...man.missing]);
    if (damaged.length)
      log.warn(
        `${damaged.length} file(s) of this backup are damaged and are left out: ${damaged.slice(0, 5).join(', ')}${damaged.length > 5 ? ' …' : ''}`,
      );
    const staged: StagedRestore = { format: fmt, manifest: man, stagedAt: new Date().toISOString(), damaged, repair, affected };
    await fsp.writeFile(readyFile(opts.dataDir), JSON.stringify(staged, null, 2));
    return staged;
  } catch (err) {
    await fsp.rm(dir, { recursive: true, force: true });
    throw err;
  }
}

/** The backup waiting to be put in place at the next start, if any. */
export function pendingRestore(dataDir: string): StagedRestore | null {
  try {
    return JSON.parse(fs.readFileSync(readyFile(dataDir), 'utf8')) as StagedRestore;
  } catch {
    return null;
  }
}

/** Move a file, also to another file system. */
async function move(from: string, to: string): Promise<void> {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  try {
    await fsp.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    // Another volume: never half a file under the real name, whatever interrupts the copy.
    const tmp = `${to}.restoring`;
    try {
      await fsp.copyFile(from, tmp);
      await fsyncFile(tmp);
      await fsp.rename(tmp, to);
    } catch (e) {
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
    await fsp.rm(from, { force: true });
  }
}

/** Put in place where the old files go, and whether they are all there: a start that was interrupted goes on with it. */
interface Swap {
  replaced: string;
  outDone: boolean;
}

const OWN_FILES = [
  'paperless-ai.db',
  'paperless-ai.db-wal',
  'paperless-ai.db-shm',
  'index.db',
  'index.db-wal',
  'index.db-shm',
  'config.json',
  'config.json.bak',
];

/** The restore could not be done, and nothing of this instance was changed. */
export class RestoreFailedError extends Error {}

/**
 * Put a checked backup in place (at the start, before the database is opened). The database,
 * settings and search index of this instance are kept in data/restore/replaced-<time>.
 *
 * First the files of the archive, which can take long and can fill the disk: when that fails, the
 * restore is given up (RestoreFailedError) and this instance goes on as it was. Only then the
 * databases are exchanged, noting how far it got. Whenever the process ends, the next start goes on
 * from there; it must never move the restored database away again.
 */
export async function applyPendingRestore(dataDir: string, env: NodeJS.ProcessEnv = process.env): Promise<StagedRestore | null> {
  const staged = pendingRestore(dataDir);
  if (!staged) return null;
  const dir = stageDir(dataDir);
  const time = new Date().toISOString().replace(/[:.]/g, '-');
  const swapFile = path.join(dir, 'SWAP');
  const noteSwap = async (s: Swap) => {
    await fsp.writeFile(`${swapFile}.tmp`, JSON.stringify(s));
    await fsyncFile(`${swapFile}.tmp`);
    await fsp.rename(`${swapFile}.tmp`, swapFile);
  };
  let swap: Swap | null = fs.existsSync(swapFile) ? (JSON.parse(await fsp.readFile(swapFile, 'utf8')) as Swap) : null;
  // In place already without a note: interrupted while an earlier version put it there.
  const inPlace = !swap && !fs.existsSync(path.join(dir, 'paperless-ai.db'));
  let files = 0;
  if (!swap) {
    try {
      files = await placeFiles(dir, storeRoot(dataDir, env, inPlace ? dataDir : dir), new Set(staged.repair));
      if (staged.damaged?.length) {
        const aside = path.join(dataDir, 'restore', `damaged-${time}`);
        for (const sha of await fsp.readdir(path.join(dir, 'damaged')).catch(() => [] as string[]))
          await move(path.join(dir, 'damaged', sha), path.join(aside, sha));
        log.warn(`${staged.damaged.length} file(s) of the backup were damaged and are not in the archive. They are in ${aside}`);
      }
    } catch (err) {
      if (inPlace) throw err;
      await discardPendingRestore(dataDir);
      throw new RestoreFailedError(`The files of the backup could not be put into the archive: ${(err as Error).message}`, {
        cause: err,
      });
    }
  }
  if (!inPlace) {
    if (!swap) await noteSwap((swap = { replaced: path.join(dataDir, 'restore', `replaced-${time}`), outDone: false }));
    if (!swap.outDone) {
      for (const name of OWN_FILES) {
        const file = path.join(dataDir, name);
        if (fs.existsSync(file)) await move(file, path.join(swap.replaced, name));
      }
      await noteSwap((swap = { ...swap, outDone: true }));
    }
    for (const part of PARTS) {
      const file = path.join(dir, part);
      if (fs.existsSync(file)) await move(file, path.join(dataDir, part));
    }
  }
  // First the mark that a restore is waiting: without the rest it would be started again.
  await fsp.rm(readyFile(dataDir), { force: true });
  await fsp.rm(dir, { recursive: true, force: true });
  log.info(
    `Restored the backup of ${staged.format.createdAt} (Paperless-AI ${staged.format.version}): ${staged.manifest.documents ?? 0} document(s), ${files} file(s).${swap ? ` The previous database and settings are in ${swap.replaced}` : ''}`,
  );
  return staged;
}

/** The unpacked files into the store at `root`; those already there stay (also from an interrupted start). */
async function placeFiles(dir: string, root: string, repair: Set<string>): Promise<number> {
  let files = 0;
  const filesDir = path.join(dir, 'files');
  if (!fs.existsSync(filesDir)) return files;
  for (const a of await fsp.readdir(filesDir)) {
    for (const b of await fsp.readdir(path.join(filesDir, a))) {
      for (const sha of await fsp.readdir(path.join(filesDir, a, b))) {
        const target = path.join(root, 'blobs', a, b, sha);
        if (fs.existsSync(target)) {
          if (!repair.has(sha)) continue;
          await overwriteDamaged(path.join(filesDir, a, b, sha), target);
          files++;
          continue;
        }
        await move(path.join(filesDir, a, b, sha), target);
        await fsp.chmod(target, 0o440).catch(() => undefined);
        files++;
      }
    }
  }
  return files;
}

/** After the start with the restored database: tell the administrators which documents lack their files. */
export function reportRestore(ctx: AppContext, staged: StagedRestore): void {
  noteRestored(ctx.repos.kv, staged.format.createdAt);
  const shas = [...(staged.damaged ?? []), ...staged.manifest.missing];
  if (!shas.length) return;
  noteCorruptBlobs(ctx.repos.kv, shas);
  const ids = documentList((staged.affected ?? []).map((d) => d.id));
  void tellAdmins(
    ctx,
    'Backup restored, some files are missing',
    `${shas.length} file(s) were damaged or missing in the backup${ids ? ` (${ids})` : ''}. Upload the original files again, or take them from another backup.`,
    '/settings?tab=archive',
  );
}

/** Remove what a failed or abandoned restore left behind. */
export async function discardPendingRestore(dataDir: string): Promise<void> {
  await fsp.rm(stageDir(dataDir), { recursive: true, force: true });
}
