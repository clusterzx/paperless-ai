/**
 * Where backups are kept other than a local folder (#1076 follow-up). The backup service only uses
 * this interface: every other kind of target (S3, SFTP, …) is one more implementation of it.
 */
import type { BackupFileInfo } from './backup.js';

export interface RemoteTarget {
  /** Where the backups go, for the status and messages (without credentials). */
  readonly label: string;
  /** The backup files there, newest first. */
  list(): Promise<BackupFileInfo[]>;
  /** Upload a complete local file under `name`; a half upload never carries that name. */
  upload(file: string, name: string, onProgress?: (done: number, total: number) => void): Promise<void>;
  /** Download `name` into the local file `dest`. */
  download(name: string, dest: string): Promise<void>;
  delete(name: string): Promise<void>;
  /** Half uploads of crashed runs older than `olderThanMs`: deleted, returns their names. */
  cleanup(olderThanMs: number): Promise<string[]>;
  /** Check that the folder can be read and written (creates it when missing). */
  test(): Promise<void>;
}

/** An error that retrying does not fix (wrong login, no permission, too large). */
export class PermanentRemoteError extends Error {
  readonly permanent = true;
}
