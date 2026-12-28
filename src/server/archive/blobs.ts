/**
 * Blob store of the built-in archive: immutable files named by their SHA-256.
 *
 *   <root>/blobs/ab/cd/<sha256>   files (read-only)
 *   <root>/thumbs/<doc>-v<n>.webp thumbnails (derived, can be regenerated)
 *   <root>/tmp/                   files being written (same file system → atomic rename)
 *   <root>/unknown/<day>/<sha256> files no database row knows, kept for a while (#1181)
 *
 * Write protocol (docs/standalone/data-model.md §4): write to tmp while hashing → fsync → rename
 * into place (or drop the copy when the blob exists) → the caller records it in the database in one
 * transaction. Files without database rows are put aside by gc() and deleted 30 days later.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform, type Readable } from 'node:stream';
import { ArchiveError } from '../backend/types.js';
import { logger } from '../logger.js';

const log = logger.child({ module: 'archive' });

export interface StoredBlob {
  sha256: string;
  size: number;
  /** The file existed already (identical content). */
  existed: boolean;
}

const MARKER = '.paperless-ai-store';
/** How long files the database does not know are kept. */
const KEEP_UNKNOWN_DAYS = 30;
const BLOB_NAME = /^[0-9a-f]{64}$/;

/** The SHA-256 of a file, or null when it cannot be read. */
export async function sha256Of(file: string): Promise<string | null> {
  const hash = createHash('sha256');
  try {
    await pipeline(fs.createReadStream(file), hash);
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/**
 * Write an intact copy over a damaged file of the store. In place, not by renaming: the folder view
 * may hold a hardlink to this file and is repaired with it.
 */
export async function overwriteDamaged(from: string, target: string): Promise<void> {
  const mode = (await fsp.stat(target)).mode & 0o777;
  await fsp.chmod(target, 0o640);
  try {
    await fsp.copyFile(from, target);
  } finally {
    await fsp.chmod(target, mode).catch(() => undefined);
  }
}

export class BlobStore {
  readonly blobsDir: string;
  readonly thumbsDir: string;
  readonly tmpDir: string;
  readonly unknownDir: string;

  private holds = 0;
  /** Said once that most files are unknown (see gc). */
  private saidForeign = false;

  constructor(readonly root: string) {
    this.blobsDir = path.join(root, 'blobs');
    this.thumbsDir = path.join(root, 'thumbs');
    this.tmpDir = path.join(root, 'tmp');
    this.unknownDir = path.join(root, 'unknown');
    for (const d of [this.blobsDir, this.thumbsDir, this.tmpDir]) fs.mkdirSync(d, { recursive: true });
    // A marker with a store id protects against a wrong or empty mount being used as the store.
    const marker = path.join(root, MARKER);
    if (!fs.existsSync(marker)) fs.writeFileSync(marker, JSON.stringify({ id: randomUUID(), created: new Date().toISOString() }));
  }

  /** Store id from the marker file. */
  storeId(): string {
    try {
      return (JSON.parse(fs.readFileSync(path.join(this.root, MARKER), 'utf8')) as { id: string }).id;
    } catch {
      return 'unknown';
    }
  }

  pathOf(sha256: string): string {
    if (!BLOB_NAME.test(sha256)) throw new ArchiveError('Invalid blob id', 400);
    return path.join(this.blobsDir, sha256.slice(0, 2), sha256.slice(2, 4), sha256);
  }

  has(sha256: string): boolean {
    return fs.existsSync(this.pathOf(sha256));
  }

  /** Stream into the store; enforces `maxBytes` while writing. */
  async putStream(source: Readable, maxBytes = Number.POSITIVE_INFINITY): Promise<StoredBlob> {
    const tmp = path.join(this.tmpDir, `${Date.now()}-${randomUUID()}`);
    const hash = createHash('sha256');
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new ArchiveError(`The file is larger than the limit of ${Math.round(maxBytes / 1048576)} MB`, 413, 'too_large'));
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      const out = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o640 });
      await pipeline(source, counter, out);
      await this.fsyncFile(tmp);
      return await this.commit(tmp, hash.digest('hex'), size);
    } catch (err) {
      await fsp.rm(tmp, { force: true });
      throw err;
    }
  }

  async putBytes(data: Uint8Array): Promise<StoredBlob> {
    const { Readable } = await import('node:stream');
    return this.putStream(Readable.from([Buffer.from(data.buffer, data.byteOffset, data.byteLength)]));
  }

  /** Store a file from disk (hashing it on the way). The source file is not changed. */
  async putFile(file: string, maxBytes?: number): Promise<StoredBlob> {
    return this.putStream(fs.createReadStream(file), maxBytes);
  }

  private async commit(tmp: string, sha256: string, size: number): Promise<StoredBlob> {
    const target = this.pathOf(sha256);
    const existed = fs.existsSync(target);
    // A stored file that is damaged is replaced by the good one that arrives (#1180).
    if (existed && (await this.verify(sha256))) {
      await fsp.rm(tmp, { force: true });
      return { sha256, size, existed };
    }
    if (existed) {
      await overwriteDamaged(tmp, target);
      await fsp.rm(tmp, { force: true });
      log.info(`The damaged file ${sha256} was replaced by an intact copy`);
      return { sha256, size, existed };
    }
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.rename(tmp, target);
    await fsp.chmod(target, 0o440).catch(() => undefined);
    await this.fsyncDir(path.dirname(target));
    return { sha256, size, existed };
  }

  private async fsyncFile(file: string): Promise<void> {
    // With write access: on Windows fsync (FlushFileBuffers) fails with EPERM on a read-only handle.
    const fh = await fsp.open(file, 'r+');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  }

  private async fsyncDir(dir: string): Promise<void> {
    try {
      const fh = await fsp.open(dir, 'r');
      try {
        await fh.sync();
      } finally {
        await fh.close();
      }
    } catch {
      /* not supported on every platform/file system */
    }
  }

  async read(sha256: string): Promise<Buffer> {
    try {
      return await fsp.readFile(this.pathOf(sha256));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new ArchiveError('The file of this document is missing in the store', 500, 'blob_missing');
      throw err;
    }
  }

  /** Recompute the hash of a blob. */
  async verify(sha256: string): Promise<boolean> {
    return (await sha256Of(this.pathOf(sha256))) === sha256;
  }

  /**
   * A backup copies the files a snapshot of the database knows: while one holds the store, no file
   * is removed (the next cleanup does it).
   */
  hold(): () => void {
    this.holds++;
    let released = false;
    return () => {
      if (!released) this.holds--;
      released = true;
    };
  }

  get held(): boolean {
    return this.holds > 0;
  }

  async remove(sha256: string): Promise<void> {
    if (this.held) return;
    const file = this.pathOf(sha256);
    await fsp.chmod(file, 0o640).catch(() => undefined);
    await fsp.rm(file, { force: true });
  }

  // ---------------------------------------------------------------- thumbnails

  thumbPath(documentId: number, version: number): string {
    // Ids are integers – checked anyway, and the path must stay inside the thumbnail directory.
    if (!Number.isSafeInteger(documentId) || !Number.isSafeInteger(version) || documentId < 0 || version < 0) throw new Error('Invalid document id or version');
    const root = path.resolve(this.thumbsDir);
    const file = path.resolve(root, `${documentId}-v${version}.webp`);
    if (!file.startsWith(root + path.sep)) throw new Error('Invalid thumbnail path');
    return file;
  }

  async removeThumbs(documentId: number): Promise<void> {
    const prefix = `${documentId}-v`;
    for (const f of await fsp.readdir(this.thumbsDir).catch(() => [] as string[])) if (f.startsWith(prefix)) await fsp.rm(path.join(this.thumbsDir, f), { force: true });
  }

  // ---------------------------------------------------------------- garbage collection

  /** All blob ids on disk. */
  async *listBlobs(): AsyncGenerator<{ sha256: string; mtimeMs: number }> {
    for (const a of await fsp.readdir(this.blobsDir).catch(() => [] as string[])) {
      for (const b of await fsp.readdir(path.join(this.blobsDir, a)).catch(() => [] as string[])) {
        for (const name of await fsp.readdir(path.join(this.blobsDir, a, b)).catch(() => [] as string[])) {
          if (!BLOB_NAME.test(name)) continue;
          const st = await fsp.stat(path.join(this.blobsDir, a, b, name)).catch(() => null);
          if (st) yield { sha256: name, mtimeMs: st.mtimeMs };
        }
      }
    }
  }

  /**
   * Clean up files that no database row knows and that are older than `minAgeMs`, and stale temp files.
   * `known` answers whether a blob is recorded.
   *
   * Such a file may be a leftover (a crash between rename and commit), but also the document of
   * someone: added after the backup that was put back, or by another instance with the same folder
   * (#1181). So it is put aside for 30 days (`takeBack` returns it, `purgeUnknown` deletes it), and
   * when most files are unknown, all stay where they are: this database is not the one of this store.
   * `remove`: delete them at once (files of a discarded import).
   */
  async gc(
    known: (sha256: string) => boolean,
    minAgeMs = 3_600_000,
    opts: { remove?: boolean } = {},
  ): Promise<{ orphans: number; tmp: number }> {
    let orphans = 0;
    let tmp = 0;
    if (this.held) return { orphans, tmp };
    const now = Date.now();
    const unknown: string[] = [];
    let total = 0;
    for await (const b of this.listBlobs()) {
      total++;
      if (now - b.mtimeMs >= minAgeMs && !known(b.sha256)) unknown.push(b.sha256);
    }
    if (!opts.remove && unknown.length * 2 > total) {
      if (!this.saidForeign)
        log.warn(
          `${unknown.length} of ${total} file(s) in ${this.root} are not known to this database and stay there. Does another instance use the same folder, or was an old backup put back?`,
        );
      this.saidForeign = true;
    } else {
      for (const sha of unknown) {
        // Asked again right before: it may have been uploaded (and recorded) since the listing.
        if (this.held || known(sha)) continue;
        if (opts.remove) await this.remove(sha);
        else if (!(await this.putAside(sha, new Date(now)))) continue;
        orphans++;
      }
    }
    for (const name of await fsp.readdir(this.tmpDir).catch(() => [] as string[])) {
      const file = path.join(this.tmpDir, name);
      const st = await fsp.stat(file).catch(() => null);
      if (st && now - st.mtimeMs > 24 * 3_600_000) {
        await fsp.rm(file, { force: true });
        tmp++;
      }
    }
    if (orphans && !opts.remove)
      log.info(`${orphans} file(s) not known to the database put aside for ${KEEP_UNKNOWN_DAYS} days (${this.unknownDir})`);
    if ((orphans && opts.remove) || tmp)
      log.info(`Blob store cleaned up: ${opts.remove ? orphans : 0} orphaned file(s), ${tmp} stale temp file(s)`);
    return { orphans, tmp };
  }

  private async putAside(sha256: string, day: Date): Promise<boolean> {
    const p = (n: number) => String(n).padStart(2, '0');
    const dir = path.join(this.unknownDir, `${day.getFullYear()}-${p(day.getMonth() + 1)}-${p(day.getDate())}`);
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.rename(this.pathOf(sha256), path.join(dir, sha256));
      return true;
    } catch (err) {
      log.warn(`Could not put the unknown file ${sha256} aside, it stays: ${(err as Error).message}`);
      return false;
    }
  }

  /** The files put aside, by the day they were. */
  private unknownDays(): { dir: string; since: Date; files: string[] }[] {
    if (!fs.existsSync(this.unknownDir)) return [];
    return fs.readdirSync(this.unknownDir).flatMap((name) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(name);
      const dir = path.join(this.unknownDir, name);
      if (!m || !fs.statSync(dir).isDirectory()) return [];
      return [{ dir, since: new Date(+m[1], +m[2] - 1, +m[3]), files: fs.readdirSync(dir).filter((f) => BLOB_NAME.test(f)) }];
    });
  }

  /**
   * Files put aside that the database knows (again) go back into the store: the previous database was
   * put back after a restore, or the other instance of the same folder starts. Returns how many.
   */
  takeBack(known: (sha256: string) => boolean): number {
    let back = 0;
    for (const { dir, files } of this.unknownDays()) {
      for (const sha of files) {
        if (!known(sha)) continue;
        const target = this.pathOf(sha);
        if (fs.existsSync(target)) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(path.join(dir, sha), target);
        back++;
      }
    }
    if (back) log.info(`${back} file(s) put aside before are known to the database again and back in the store`);
    return back;
  }

  /** Delete what was put aside more than 30 days ago. */
  async purgeUnknown(now = Date.now()): Promise<number> {
    let purged = 0;
    for (const { dir, since, files } of this.unknownDays()) {
      if (now - since.getTime() < (KEEP_UNKNOWN_DAYS + 1) * 86_400_000) continue;
      await fsp.rm(dir, { recursive: true, force: true });
      purged += files.length;
    }
    if (purged) log.info(`${purged} file(s) not known to the database deleted after ${KEEP_UNKNOWN_DAYS} days`);
    return purged;
  }

  /** Bytes used by the blobs (approximate, walks the store). */
  async size(): Promise<number> {
    let total = 0;
    for await (const b of this.listBlobs()) {
      const st = await fsp.stat(this.pathOf(b.sha256)).catch(() => null);
      total += st?.size ?? 0;
    }
    return total;
  }
}
