/**
 * Scheduled and manual backups (#1076): one at a time, the newest `keep` files stay; a failure is
 * reported to the administrators (in the app, by e-mail when SMTP is set up) and to a webhook, and so
 * are damaged files of the archive that a backup finds (#1180). A
 * scheduled backup missed while Paperless-AI was off is made up for after the start (#1172).
 */
import { Cron } from 'croner';
import type { AppConfig } from '../config/schema.js';
import type { AppContext } from '../context.js';
import { logger } from '../logger.js';
import { describeError } from '../util/http.js';
import { sendMail, smtpConfigured, withRetries } from '../workflows/notify.js';
import type { BackupStatus } from '../../shared/api.js';
import { backupDir, backupLocation, createBackup, documentList, listBackups, pruneBackups, retention, type BackupResult, type Retention } from './backup.js';

/** The retention of the settings (#1121): `keep` is the number of days. */
export function retentionOf(b: AppConfig['backup']): Retention {
  return { daily: b.keep, weekly: b.keepWeekly, monthly: b.keepMonthly, yearly: b.keepYearly };
}

const log = logger.child({ module: 'backup' });

export type BackupStatusInfo = BackupStatus;

export class BackupRunningError extends Error {}

/** The schedule as a cron expression (server time). */
export function backupCron(b: AppConfig['backup']): string {
  const [h, m] = b.time.split(':').map(Number);
  return `${m} ${h} * * ${b.schedule === 'weekly' ? b.weekday : '*'}`;
}

/** A missed backup starts this long after the start of the server, when the rest has settled. */
const CATCH_UP_DELAY_MS = 5 * 60_000;

/** The first time of the schedule after `since` that has passed already, or null. */
export function missedBackup(cron: string, since: Date, now = new Date()): Date | null {
  const due = new Cron(cron, { paused: true }).nextRun(since);
  return due && due < now ? due : null;
}

/** Which schedule is in use, and since when: what was due before is not missed. */
interface KnownSchedule {
  cron: string;
  since: string;
}

export class BackupService {
  private cron: Cron | null = null;
  private catchUp: { timer: NodeJS.Timeout; at: Date } | null = null;
  private running: Promise<BackupResult> | null = null;
  private progress: { done: number; total: number } | null = null;
  private stopped = true;
  private readonly onChange = (next: AppConfig, prev: AppConfig) => {
    if (JSON.stringify(next.backup) !== JSON.stringify(prev.backup)) this.schedule();
  };

  constructor(
    private readonly ctx: AppContext,
    private readonly catchUpDelayMs = CATCH_UP_DELAY_MS,
  ) {}

  start(): void {
    this.stopped = false;
    this.ctx.config.on('change', this.onChange);
    // Before schedule(): it notes the schedule of now, the missed one may be of the settings before.
    const missed = this.missed();
    this.schedule();
    if (missed) this.scheduleCatchUp(missed);
  }

  stop(): void {
    this.stopped = true;
    this.ctx.config.off('change', this.onChange);
    this.cron?.stop();
    this.cron = null;
    this.cancelCatchUp();
  }

  private schedule(): void {
    this.cron?.stop();
    this.cron = null;
    if (this.stopped) return;
    const b = this.ctx.cfg.backup;
    const kv = this.ctx.repos.kv;
    if (!b.enabled) {
      this.cancelCatchUp();
      kv.delete('backup.schedule');
      return;
    }
    const cron = backupCron(b);
    if (kv.get<KnownSchedule>('backup.schedule')?.cron !== cron)
      kv.set('backup.schedule', { cron, since: new Date().toISOString() } satisfies KnownSchedule);
    this.cron = new Cron(cron, { protect: true }, () => {
      void this.run('schedule').catch(() => undefined);
    });
  }

  private get lastSuccess(): Date | null {
    const at = this.ctx.repos.kv.get<{ at: string }>('backup.last')?.at;
    return at ? new Date(at) : null;
  }

  /** The scheduled backup that was due since the last successful one (or since the schedule is in use). */
  private missed(): Date | null {
    const b = this.ctx.cfg.backup;
    if (!b.enabled) return null;
    // Not known yet on the first start with this version: then only a last backup tells.
    const known = this.ctx.repos.kv.get<KnownSchedule>('backup.schedule');
    const since = [this.lastSuccess, known ? new Date(known.since) : null].filter((d) => d !== null);
    if (!since.length) return null;
    return missedBackup(known?.cron ?? backupCron(b), new Date(Math.max(...since.map(Number))));
  }

  /** One backup a few minutes after the start, however many were missed; the schedule goes on as usual. */
  private scheduleCatchUp(missed: Date): void {
    const started = new Date();
    const at = new Date(started.getTime() + this.catchUpDelayMs);
    log.info(`The backup of ${missed.toISOString()} was missed: it is made at ${at.toISOString()}`);
    const timer = setTimeout(() => {
      this.catchUp = null;
      // Made meanwhile, by hand or by the schedule: nothing to make up for.
      if (this.running || (this.lastSuccess && this.lastSuccess >= started)) return;
      void this.run('catch-up').catch(() => undefined);
    }, this.catchUpDelayMs);
    timer.unref();
    this.catchUp = { timer, at };
  }

  private cancelCatchUp(): void {
    if (this.catchUp) clearTimeout(this.catchUp.timer);
    this.catchUp = null;
  }

  async status(): Promise<BackupStatusInfo> {
    const dir = backupDir(this.ctx);
    return {
      enabled: this.ctx.cfg.backup.enabled,
      dir,
      location: backupLocation(dir, this.ctx.dataDir),
      running: Boolean(this.running),
      progress: this.progress,
      nextRunAt: this.nextRun()?.toISOString() ?? null,
      lastSuccess: this.ctx.repos.kv.get<BackupResult & { at: string }>('backup.last') ?? null,
      lastError: this.ctx.repos.kv.get<{ at: string; message: string }>('backup.error') ?? null,
      // With the reasons they stay for under the settings as they are now (#1121).
      backups: await (async () => {
        const files = await listBackups(dir);
        const kept = retention(files, retentionOf(this.ctx.cfg.backup), this.flawed);
        return files.map((f) => ({ ...f, keptFor: kept.get(f.name) ?? [] }));
      })(),
    };
  }

  /** Backups with damaged or missing files (names). */
  private get flawed(): Set<string> {
    return new Set(this.ctx.repos.kv.get<string[]>('backup.flawed') ?? []);
  }

  /** The next backup: of the schedule, or the one made up for if that is sooner. */
  private nextRun(): Date | null {
    const next = this.cron?.nextRun() ?? null;
    return this.catchUp && (!next || this.catchUp.at < next) ? this.catchUp.at : next;
  }

  /** Make a backup now; a second request while one runs is refused. */
  run(trigger: 'schedule' | 'catch-up' | 'manual' | 'cli'): Promise<BackupResult> {
    if (this.running) return Promise.reject(new BackupRunningError('A backup is already running'));
    this.running = this.doRun(trigger).finally(() => {
      this.running = null;
      this.progress = null;
    });
    return this.running;
  }

  /** The running backup, if any (to wait for it). */
  get current(): Promise<BackupResult> | null {
    return this.running;
  }

  private async doRun(trigger: string): Promise<BackupResult> {
    const b = this.ctx.cfg.backup;
    const dir = backupDir(this.ctx);
    log.info(`Backup started (${trigger}) into ${dir}`);
    try {
      this.progress = { done: 0, total: 0 };
      const result = await createBackup(this.ctx, {
        dir,
        password: b.password || undefined,
        includeIndex: b.includeIndex,
        onProgress: (done, total) => (this.progress = { done, total }),
      });
      this.ctx.repos.kv.set('backup.last', { ...result, at: new Date().toISOString() });
      this.ctx.repos.kv.delete('backup.error');
      // The last backup without damaged or missing files stays while the newer ones have some (#1180).
      const problems = result.damaged + result.missing;
      const names = new Set((await listBackups(dir)).map((f) => f.name));
      this.ctx.repos.kv.set('backup.flawed', [...this.flawed, ...(problems ? [result.file] : [])].filter((n) => names.has(n)));
      const removed = await pruneBackups(dir, retentionOf(b), this.flawed);
      log.info(
        `Backup ${result.file} written: ${result.documents ?? 0} document(s), ${result.files} file(s), ${(result.bytes / 1024 / 1024).toFixed(1)} MB in ${(result.ms / 1000).toFixed(1)} s${removed.length ? `; ${removed.length} older backup(s) deleted` : ''}`,
      );
      if (problems) {
        const ids = documentList(result.affected);
        const message = `${problems} file(s) of the archive are damaged or missing${ids ? ` (${ids})` : ''}. The backup ${result.file} holds everything else; the last backup without such files, if there is one, is kept. Upload the original files again, or take them from an older backup.`;
        await this.notify('Backup with damaged files', message, 'backup.damaged').catch((e: unknown) =>
          log.warn(`Could not report the damaged files: ${describeError(e)}`),
        );
      }
      return result;
    } catch (err) {
      const message = describeError(err);
      log.error(`Backup failed: ${message}`);
      try {
        this.ctx.repos.kv.set('backup.error', { at: new Date().toISOString(), message });
      } catch (e) {
        log.warn(`Could not record the backup error: ${describeError(e)}`);
      }
      await this.notify('Backup failed', message, 'backup.failed').catch((e: unknown) => log.warn(`Could not report the failed backup: ${describeError(e)}`));
      throw err;
    }
  }

  /** Tell the administrators: in the app, by e-mail (SMTP), and the webhook of the settings. */
  private async notify(title: string, message: string, event: 'backup.failed' | 'backup.damaged'): Promise<void> {
    let admins: ReturnType<AppContext['repos']['users']['list']> = [];
    try {
      admins = this.ctx.repos.users.list().filter((u) => u.role === 'admin' && !u.disabled_at);
    } catch (err) {
      log.warn(`Could not list administrators to report "${title}": ${describeError(err)}`);
    }
    for (const a of admins) {
      try {
        this.ctx.repos.notifications.add(a.id, { title, body: message, link: '/settings?tab=backup' });
      } catch (err) {
        log.warn(`Could not store notification for user #${a.id}: ${describeError(err)}`);
      }
    }
    const to = admins.map((a) => a.email).filter((e): e is string => Boolean(e));
    if (to.length && smtpConfigured(this.ctx)) {
      try {
        await sendMail(this.ctx, to, `Paperless-AI: ${title}`, `${title}:\n\n${message}`);
      } catch (err) {
        log.warn(`Could not e-mail administrators about "${title}": ${describeError(err)}`);
      }
    }
    const url = this.ctx.cfg.backup.webhookUrl;
    if (url) {
      const body = JSON.stringify({ event, at: new Date().toISOString(), message });
      await withRetries(`Backup webhook ${new URL(url).host}`, async () => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'Paperless-AI' },
          body,
          signal: AbortSignal.timeout(15_000),
          redirect: 'error',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      });
    }
  }
}
