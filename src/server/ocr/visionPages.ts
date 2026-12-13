/**
 * Pages a vision model has already read of a file that is not done yet (#1118). When a document
 * fails or waits halfway (rate limit, overloaded service, restart), the next attempt continues
 * after these pages instead of sending, and paying for, every page again.
 *
 * One small JSON file per document file and settings (the key), written after each page and removed
 * when the file is done. Files older than a week are removed: by then the document has a new
 * attempt, a new version or none at all.
 */
import fs from 'node:fs';
import path from 'node:path';
import { logger } from '../logger.js';

const log = logger.child({ module: 'ocr' });

export interface StoredPage {
  text: string;
  width: number;
  height: number;
  ms: number;
}

const MAX_AGE_MS = 7 * 24 * 3600_000;

export class VisionPageStore {
  constructor(
    readonly dir: string,
    private readonly maxAgeMs = MAX_AGE_MS,
  ) {}

  private file(key: string): string {
    if (!/^[a-f0-9]{16,128}$/.test(key)) throw new Error('Invalid key of stored pages');
    return path.join(this.dir, `${key}.json`);
  }

  /** The pages read so far (by page index), empty when there are none. */
  load(key: string): Map<number, StoredPage> {
    try {
      const data = JSON.parse(fs.readFileSync(this.file(key), 'utf8')) as { pages?: Record<string, StoredPage> };
      return new Map(Object.entries(data.pages ?? {}).map(([i, p]) => [Number(i), p]));
    } catch {
      return new Map();
    }
  }

  /** Keep one more page; written to a temporary file first, so a crash never leaves half a file. */
  save(key: string, index: number, page: StoredPage): void {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const pages = Object.fromEntries(this.load(key));
      pages[index] = page;
      const target = this.file(key);
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ pages }));
      fs.renameSync(tmp, target);
    } catch (err) {
      // Only a later attempt needs it: reading goes on without.
      log.warn(`Could not keep a page read by the vision model: ${(err as Error).message}`);
    }
  }

  /** The file is done: its pages are no longer needed. */
  clear(key: string): void {
    fs.rmSync(this.file(key), { force: true });
  }

  /** Remove what is older than a week (and left-over temporary files). */
  prune(now = Date.now()): void {
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const file = path.join(this.dir, name);
      try {
        if (now - fs.statSync(file).mtimeMs > this.maxAgeMs || (name.endsWith('.tmp') && now - fs.statSync(file).mtimeMs > 3600_000))
          fs.rmSync(file, { force: true });
      } catch {
        // gone meanwhile
      }
    }
  }
}
