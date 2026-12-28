/**
 * Housekeeping of the built-in archive (hourly): purge the trash after the retention of each
 * library, apply version retention, collect unreferenced blobs, verify a slice of the blobs,
 * keep SQLite's query planner statistics fresh and run a weekly integrity check.
 */
import type { LocalBackend } from './backend.js';
import { tellAdmins } from '../adminNotice.js';
import { ReadPool } from '../db/readers.js';
import type { KvRepo } from '../db/repos.js';
import { logger } from '../logger.js';
import { describeError } from '../util/http.js';
import { checkCounters, rebuildCounters } from './counters.js';
import { addWords, MISSING_WORDS, removeWords, UNUSED_WORDS } from './words.js';

const log = logger.child({ module: 'archive' });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Blobs verified per run (spreads a full verification over about a month of hourly runs). */
const VERIFY_PER_RUN = 50;

export interface MaintenanceReport {
  purged: number;
  versionsRemoved: number;
  blobsRemoved: number;
  orphanFiles: number;
  verified: number;
  corrupt: string[];
  quickCheck: string | null;
  /** Counter entries that differed from a recount (rebuilt then). */
  countersRepaired: number;
}

export class ArchiveMaintenance {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<MaintenanceReport> | null = null;

  constructor(
    private readonly backend: LocalBackend,
    scheduled = true,
  ) {
    // First run a few minutes after the start, then hourly. Timers never keep the process alive.
    if (!scheduled) return;
    this.timer = setTimeout(() => this.tick(), 5 * 60_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private tick(): void {
    void this.run().finally(() => {
      if (this.timer === null) return;
      this.timer = setTimeout(() => this.tick(), HOUR);
      this.timer.unref();
    });
  }

  private get db() {
    return this.backend.ctx.db;
  }

  run(): Promise<MaintenanceReport> {
    this.running ??= this.doRun().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doRun(): Promise<MaintenanceReport> {
    const report: MaintenanceReport = { purged: 0, versionsRemoved: 0, blobsRemoved: 0, orphanFiles: 0, verified: 0, corrupt: [], quickCheck: null, countersRepaired: 0 };
    // Each on its own: with a damaged table the first of them fails every time, and the check of the
    // database that would tell about it must still run (#1188).
    const step = async (name: string, action: () => unknown) => {
      try {
        await action();
      } catch (err) {
        log.error(`Archive maintenance failed (${name}): ${describeError(err)}`);
      }
    };
    await step('trash', async () => (report.purged = await this.purgeTrash()));
    // PDFs of e-mails that waited for the converter (installed meanwhile) or a restart.
    await step('page PDFs', () => this.backend.pagePdfs.resume());
    await step('versions', () => (report.versionsRemoved = this.applyVersionRetention()));
    await step('unused files', async () => (report.blobsRemoved = await this.collectBlobs()));
    await step('unknown files', async () => {
      // Files of attempts still waiting or failed recently (they can be retried) are kept as well.
      const waiting = new Set(
        (this.db.prepare("SELECT DISTINCT sha256 FROM lib_intake WHERE sha256 IS NOT NULL AND (status = 'pending' OR (status = 'failed' AND created_at > ?))").all(Date.now() - 30 * 86_400_000) as { sha256: string }[]).map((r) => r.sha256),
      );
      const known = (sha: string) => waiting.has(sha) || Boolean(this.db.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get(sha));
      this.backend.blobs.takeBack(known);
      report.orphanFiles = (await this.backend.blobs.gc(known)).orphans;
      await this.backend.blobs.purgeUnknown();
    });
    await step('file check', async () => {
      const verify = await this.verifySome();
      report.verified = verify.verified;
      report.corrupt = verify.corrupt;
    });
    await step('database upkeep', () => {
      this.db.pragma('optimize');
      this.db.pragma('incremental_vacuum(2000)');
    });
    await step('database check', () => this.checkDatabase(report));
    if (report.purged || report.versionsRemoved || report.blobsRemoved || report.corrupt.length) log.info({ report }, 'Archive maintenance finished');
    return report;
  }

  /** Once a week: is the database intact? Damage is reported to the administrators (#1188). */
  private async checkDatabase(report: MaintenanceReport): Promise<void> {
    const kv = this.backend.ctx.repos.kv;
    if (Date.now() - (kv.get<number>(QUICK_CHECK_AT_KEY) ?? 0) <= 7 * DAY) return;
    let problem = await ReadPool.quickCheck(this.db);
    // The full text index can be made again from the documents.
    if (problem && /\blib_fts/.test(problem) && (await this.backend.repairFts())) {
      log.warn(`The full text index was damaged and is built again (${problem})`);
      problem = await ReadPool.quickCheck(this.db);
    }
    report.quickCheck = problem ?? 'ok';
    if (problem) {
      log.error(`Database integrity check failed: ${problem}`);
      await tellAdmins(
        this.backend.ctx,
        'The database is damaged',
        `The weekly check found damage in the database (${problem}). Backups made from now on are refused, the older ones stay: restore the last intact one, and check the disk.`,
        '/settings?tab=archive',
      );
    }
    kv.set(QUICK_CHECK_AT_KEY, Date.now());
    kv.set(QUICK_CHECK_KEY, report.quickCheck);
    // The counters are kept by triggers; a recount catches anything that slipped past them.
    report.countersRepaired = checkCounters(this.db);
    if (report.countersRepaired) {
      log.warn(`${report.countersRepaired} document counters differed from a recount - rebuilt`);
      rebuildCounters(this.db);
    }
    await this.tidyWords();
  }

  /** The list of words of the search: those of deleted documents go, missing ones are added. */
  async tidyWords(): Promise<number> {
    const read = async (sql: string) => (await this.backend.reader.all<{ word: string }>(sql)).map((r) => r.word);
    const missing = await read(MISSING_WORDS);
    for (let i = 0; i < missing.length; i += 500) {
      addWords(this.db, missing.slice(i, i + 500).join(' '));
      await new Promise((r) => setImmediate(r));
    }
    const unused = await read(UNUSED_WORDS);
    let removed = 0;
    for (let i = 0; i < unused.length; i += 500) {
      removed += removeWords(this.db, unused.slice(i, i + 500));
      await new Promise((r) => setImmediate(r));
    }
    return removed;
  }

  /** Documents longer in the trash than their library keeps them. */
  async purgeTrash(now = Date.now()): Promise<number> {
    const defaultDays = this.backend.ctx.cfg.archive.builtin.trashDays;
    let purged = 0;
    for (const lib of this.backend.ctx.repos.libraries.list(true)) {
      const days = lib.settings.trashDays ?? defaultDays;
      const rows = this.db.prepare('SELECT * FROM lib_documents WHERE library_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?').all(lib.id, now - days * DAY) as Parameters<
        LocalBackend['purgeRow']
      >[0][];
      for (const row of rows) {
        // Restored while others were deleted.
        if (this.backend.row(row.id, true)?.deleted_at == null) continue;
        try {
          this.backend.purgeRow(row, { actor: 'system', ref: 'trash-retention' });
        } catch (err) {
          // The others are deleted all the same.
          log.error(`Document ${row.id} could not be deleted for good: ${describeError(err)}`);
          continue;
        }
        this.backend.ctx.events.emit({ type: 'document.purged', id: row.id, libraryId: row.library_id });
        // Thousands may be due at once: requests are answered in between.
        if (++purged % 25 === 0) await new Promise((r) => setImmediate(r));
      }
    }
    if (purged) log.info(`Emptied the trash: ${purged} document(s) deleted for good`);
    return purged;
  }

  /** Versions beyond the library's limits (never the current version or version 1). */
  applyVersionRetention(now = Date.now()): number {
    let removed = 0;
    for (const lib of this.backend.ctx.repos.libraries.list()) {
      const { maxVersions, maxVersionAgeDays } = lib.settings;
      if (!maxVersions && !maxVersionAgeDays) continue;
      const docs = this.db
        .prepare('SELECT d.id, d.current_version, d.library_id FROM lib_documents d WHERE d.library_id = ? AND (SELECT COUNT(DISTINCT version) FROM lib_document_files f WHERE f.document_id = d.id) > 1')
        .all(lib.id) as { id: number; current_version: number; library_id: number }[];
      for (const d of docs) {
        const versions = this.db.prepare('SELECT version, MIN(created_at) AS created_at FROM lib_document_files WHERE document_id = ? GROUP BY version ORDER BY version DESC').all(d.id) as {
          version: number;
          created_at: number;
        }[];
        const keep = new Set<number>([d.current_version, 1]);
        const drop = versions.filter((v, i) => !keep.has(v.version) && ((maxVersions && i >= maxVersions) || (maxVersionAgeDays && now - v.created_at > maxVersionAgeDays * DAY)));
        for (const v of drop) {
          this.backend.removeVersion(d, v.version, { actor: 'system', ref: 'version-retention' });
          removed++;
        }
      }
    }
    return removed;
  }

  /** Blob rows no file row references any more: delete the file, then the row. */
  async collectBlobs(): Promise<number> {
    // A backup is copying the files: they stay until the next run.
    if (this.backend.blobs.held) return 0;
    const rows = this.db.prepare('SELECT sha256 FROM blobs WHERE NOT EXISTS (SELECT 1 FROM lib_document_files f WHERE f.blob_sha256 = blobs.sha256)').all() as { sha256: string }[];
    // The same file may be uploaded again while this runs: a document has it, or it is being stored.
    const used = this.db.prepare("SELECT 1 FROM lib_document_files WHERE blob_sha256 = @sha UNION ALL SELECT 1 FROM lib_intake WHERE sha256 = @sha AND status = 'pending'");
    const forget = this.db.prepare('DELETE FROM blobs WHERE sha256 = ?');
    let removed = 0;
    for (const { sha256: sha } of rows) {
      if (this.backend.blobs.remove(sha, () => !used.get({ sha }))) {
        forget.run(sha);
        removed++;
      }
      if (removed % 50 === 49) await new Promise((r) => setImmediate(r));
    }
    return removed;
  }

  /** Recompute the checksums of the least recently verified blobs, and of those found damaged before. */
  async verifySome(limit = VERIFY_PER_RUN): Promise<{ verified: number; corrupt: string[] }> {
    const kv = this.backend.ctx.repos.kv;
    const exists = this.db.prepare('SELECT 1 FROM blobs WHERE sha256 = ?');
    const before = (kv.get<string[]>(CORRUPT_KEY) ?? []).filter((sha) => exists.get(sha));
    const again = before.slice(0, limit);
    const due = this.db.prepare('SELECT sha256 FROM blobs ORDER BY COALESCE(verified_at, 0), created_at LIMIT ?').all(limit + before.length) as { sha256: string }[];
    const fresh = due.map((r) => r.sha256).filter((sha) => !before.includes(sha)).slice(0, limit);
    const corrupt: string[] = [];
    for (const sha of [...again, ...fresh]) {
      if (await this.backend.blobs.verify(sha)) this.db.prepare('UPDATE blobs SET verified_at = ? WHERE sha256 = ?').run(Date.now(), sha);
      else corrupt.push(sha);
    }
    // Those not looked at in this run come first in the next one.
    const all = [...before.slice(limit), ...corrupt];
    if (all.length) kv.set(CORRUPT_KEY, all);
    else kv.delete(CORRUPT_KEY);
    // Told once, when they are found: a backup reports them as well, but not everyone makes backups here.
    const found = corrupt.filter((sha) => !before.includes(sha)).length;
    if (found)
      await tellAdmins(
        this.backend.ctx,
        'Files of the archive are damaged',
        `${found} file(s) of the archive are missing or damaged. Upload the original files again, or take them from a backup.`,
        '/settings?tab=archive',
      );
    if (corrupt.length)
      log.error(`${corrupt.length} file(s) of the archive are missing or damaged: ${corrupt.slice(0, 5).join(', ')}${corrupt.length > 5 ? ' …' : ''} – restore them from the backup`);
    return { verified: again.length + fresh.length - corrupt.length, corrupt };
  }
}

/** The files known to be missing or damaged (Settings → Archive & connection), until they are intact again. */
const CORRUPT_KEY = 'archive.corrupt_blobs';
const QUICK_CHECK_KEY = 'archive.quick_check';
const QUICK_CHECK_AT_KEY = 'archive.quick_check_at';

/** Files found missing or damaged elsewhere (a backup, a restore). */
export function noteCorruptBlobs(kv: KvRepo, shas: string[]): void {
  if (shas.length) kv.set(CORRUPT_KEY, [...new Set([...(kv.get<string[]>(CORRUPT_KEY) ?? []), ...shas])]);
}

/** Database integrity result found elsewhere (e.g. a backup) so Settings → Archive & connection shows it. */
export function noteDatabaseCheck(kv: KvRepo, problem: string | null): void {
  try {
    if (problem) {
      kv.set(QUICK_CHECK_AT_KEY, Date.now());
      kv.set(QUICK_CHECK_KEY, problem);
    } else {
      const prev = kv.get<string>(QUICK_CHECK_KEY);
      if (prev && prev !== 'ok') {
        kv.set(QUICK_CHECK_AT_KEY, Date.now());
        kv.set(QUICK_CHECK_KEY, 'ok');
      }
    }
  } catch {
    // The kv table itself may be part of the damage.
  }
}
