import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../logger.js';

const DAY = 86_400_000;

/**
 * Uploads whose request was cut off by a stop of the server (a power failure, a full memory): nobody
 * asks for them any more, and each is as large as a document or a whole backup.
 */
export function removeLeftoverUploads(dataDir: string, now = Date.now()): number {
  let removed = 0;
  for (const [folder, name] of [
    ['tmp', /^(upload|dav)-/],
    ['restore', /^upload-\d+$/],
  ] as const) {
    const dir = path.join(dataDir, folder);
    if (!fs.existsSync(dir)) continue; // never used
    const files = fs.readdirSync(dir).filter((f) => name.test(f));
    for (const f of files) {
      try {
        const st = fs.lstatSync(path.join(dir, f));
        if (!st.isFile() || now - st.mtimeMs < DAY) continue;
        fs.rmSync(path.join(dir, f));
        removed++;
      } catch {
        // gone meanwhile, or not ours to delete
      }
    }
  }
  if (removed) logger.info(`${removed} file(s) of interrupted uploads removed`);
  return removed;
}
