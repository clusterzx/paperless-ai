/**
 * Errors that say nothing about the document at hand: the disk is full or cannot be written, the
 * database is locked, the server is stopping. The next document would fail the same way, and this
 * one works once the cause is gone - so it is kept and tried again instead of being put away as bad.
 */
const SYSTEM = new Set([
  'ENOSPC',
  'EDQUOT',
  'EROFS',
  'EIO',
  'EACCES',
  'EPERM',
  'EBUSY',
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  // A folder of the storage is gone: a network share or a disk that is not mounted.
  'ENOENT',
  'ENODEV',
  'ENXIO',
  'ESTALE',
  'ENOTCONN',
]);
const DATABASE = /^SQLITE_(FULL|BUSY|LOCKED|IOERR|READONLY|CANTOPEN|CORRUPT|NOTADB|NOMEM|PROTOCOL)/;

export function isTemporary(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { code, status, cause } = err as { code?: unknown; status?: unknown; cause?: unknown };
  // 503: the archive is shutting down, or the Office converter is not ready.
  if (status === 503) return true;
  if (typeof code === 'string' && (SYSTEM.has(code) || DATABASE.test(code))) return true;
  return cause !== undefined && cause !== err && isTemporary(cause);
}
