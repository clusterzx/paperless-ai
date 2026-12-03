/**
 * The remote target of the settings (none for target "folder"), and fetching a backup from one for
 * a restore.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config/schema.js';
import { PermanentRemoteError, type RemoteTarget } from './remote.js';
import { BACKUP_NAME } from './backup.js';
import { WebDavTarget, type WebDavOptions } from './webdav.js';

export function webdavTarget(opts: WebDavOptions): WebDavTarget {
  if (!opts.url.trim()) throw new PermanentRemoteError('Enter the address of the WebDAV folder');
  return new WebDavTarget(opts);
}

/** The remote target the backups go to, or null when they go to a folder. */
export function remoteTargetOf(b: AppConfig['backup']): RemoteTarget | null {
  return b.target === 'webdav' ? webdavTarget(b.webdav) : null;
}

/**
 * Download the backup `name` from `target` into data/restore/download for stageRestore. Refused
 * when the disk has not room for it twice (the file and what is unpacked from it).
 */
export async function downloadBackup(target: RemoteTarget, name: string, dataDir: string): Promise<string> {
  if (!BACKUP_NAME.test(name)) throw new PermanentRemoteError('Not the name of a backup file');
  const found = (await target.list()).find((b) => b.name === name);
  if (!found) throw new PermanentRemoteError(`${name} is not in ${target.label}`);
  const dir = path.join(dataDir, 'restore', 'download');
  await fsp.mkdir(dir, { recursive: true });
  const stat = await fsp.statfs(dir).catch(() => null);
  if (stat) {
    const free = stat.bavail * stat.bsize;
    if (free < found.bytes * 2)
      throw new PermanentRemoteError(
        `Not enough free space in ${dataDir}: the backup needs about ${Math.ceil((found.bytes * 2) / 1024 ** 2)} MB, ${Math.floor(free / 1024 ** 2)} MB are free`,
      );
  }
  const dest = path.join(dir, name);
  try {
    await target.download(name, dest);
  } catch (err) {
    await fsp.rm(dest, { force: true });
    throw err;
  }
  return dest;
}
