/**
 * Scheduled and manual backups (#1076): one at a time, the newest `keep` files stay; a failure is
 * reported to the administrators (in the app, by e-mail when SMTP is set up) and to a webhook.
 *
 * With target "webdav" the backup is written into data/backups/tmp, uploaded and deleted there; the
 * newest `keep` stay on the server. When the upload fails (after retries) the file is kept in the
 * backup folder instead â€“ only the latest such copy â€“ and the backup counts as failed.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Cron } from 'croner';
import type { AppConfig } from '../config/schema.js';
import type { AppContext } from '../context.js';
import { logger } from '../logger.js';
import { describeError } from '../util/http.js';
import { sendMail, smtpConfigured, withRetries } from '../workflows/notify.js';
import type { BackupStatus } from '../../shared/api.js';
import { backupDir, createBackup, listBackups, pruneBackups, type BackupFileInfo, type BackupResult } from './backup.js';
import type { RemoteTarget } from './remote.js';
import { remoteTargetOf } from './targets.js';

const log = logger.child({ module: 'backup' });

export type BackupStatusInfo = BackupStatus;

export class BackupRunningError extends Error {}

/** Delays between upload attempts (shortened by tests). */
export const uploadRetryDelays = { value: [5_000, 30_000, 120_000] };

/** How long the list of a remote target is reused by the status. */
const REMOTE_LIST_TTL = 60_000;

/** Where a backup is written before it is uploaded. */
export const uploadDir = (dataDir: string) => path.join(dataDir, 'backups', 'tmp');

/** Move a file, also onto another disk. */
async function move(from: string, to: string): Promise<void> {
  try {
    await fsp.rename(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    await fsp.copyFile(from, to);
    await fsp.rm(from, { force: true });
  }
}

/** The schedule as a cron expression (server time). */
export function backupCron(b: AppConfig['backup']): string {
  const [h, m] = b.time.split(':').map(Number);
  return `${m} ${h} * * ${b.schedule === 'weekly' ? b.weekday : '*'}`;
}

export class BackupService {
  private cron: Cron | null = null;
  private running: Promise<BackupResult> | null = null;
  private progress: BackupStatus['progress'] = null;
  private stopped = true;
  private remoteList: { key: string; at: number; backups: BackupFileInfo[]; error: string | null } | null = null;
  private readonly onChange = (next: AppConfig, prev: AppConfig) => {
    if (JSON.stringify(next.backup) !== JSON.stringify(prev.backup)) this.schedule();
  };

  constructor(private readonly ctx: AppContext) {}

  start(): void {
    this.stopped = false;
    this.ctx.config.on('change', this.onChange);
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    this.ctx.config.off('change', this.onChange);
    this.cron?.stop();
    this.cron = null;
  }

  private schedule(): void {
    this.cron?.stop();
    this.cron = null;
    const b = this.ctx.cfg.backup;
    if (this.stopped || !b.enabled) return;
    this.cron = new Cron(backupCron(b), { protect: true }, () => {
      void this.run('schedule').catch(() => undefined);
    });
  }

  async status(): Promise<BackupStatusInfo> {
    const b = this.ctx.cfg.backup;
    const common = {
      enabled: b.enabled,
      target: b.target,
      running: Boolean(this.running),
      progress: this.progress,
      nextRunAt: this.cron?.nextRun()?.toISOString() ?? null,
      lastSuccess: this.ctx.repos.kv.get<BackupResult & { at: string }>('backup.last') ?? null,
      lastError: this.ctx.repos.kv.get<{ at: string; message: string }>('backup.error') ?? null,
    };
    if (b.target !== 'webdav') {
      const dir = backupDir(this.ctx);
      return { ...common, dir, backups: await listBackups(dir), listError: null };
    }
    const list = await this.remoteBackups();
    return { ...common, dir: list.label, backups: list.backups, listError: list.error };
  }

  /** The backups on the remote target, at most REMOTE_LIST_TTL old (`fresh`: ask the server now). */
  async remoteBackups(fresh = false): Promise<{ label: string; backups: BackupFileInfo[]; error: string | null }> {
    const b = this.ctx.cfg.backup;
    let target: RemoteTarget | null;
    try {
      target = remoteTargetOf(b);
    } catch (err) {
      return { label: b.webdav.url, backups: [], error: describeError(err) };
    }
    if (!target) return { label: '', backups: [], error: null };
    const key = JSON.stringify(b.webdav);
    const cached = this.remoteList;
    if (!fresh && cached?.key === key && Date.now() - cached.at < REMOTE_LIST_TTL) return { label: target.label, ...cached };
    let next: { backups: BackupFileInfo[]; error: string | null };
    try {
      next = { backups: await target.list(), error: null };
    } catch (err) {
      next = { backups: [], error: describeError(err) };
    }
    this.remoteList = { key, at: Date.now(), ...next };
    return { label: target.label, ...next };
  }

  /** Make a backup now; a second request while one runs is refused. */
  run(trigger: 'schedule' | 'manual' | 'cli'): Promise<BackupResult> {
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
    try {
      const remote = remoteTargetOf(b);
      const dir = remote ? uploadDir(this.ctx.dataDir) : backupDir(this.ctx);
      log.info(`Backup started (${trigger}) into ${remote ? remote.label : dir}`);
      // Left over by a crash: never uploaded, and never a backup of its own.
      if (remote) await fsp.rm(dir, { recursive: true, force: true });
      this.progress = { phase: 'backup', done: 0, total: 0 };
      // Names on the server are not in the local folder: a second backup within a second needs its own.
      const taken = new Set<string>();
      if (remote) {
        const last = this.ctx.repos.kv.get<{ file: string }>('backup.last');
        if (last) taken.add(last.file);
        const kept = this.ctx.repos.kv.get<{ file: string }>('backup.fallback');
        if (kept) taken.add(path.basename(kept.file));
        for (const f of await remote.list().catch(() => [])) taken.add(f.name);
      }
      const result = await createBackup(this.ctx, {
        dir,
        taken,
        password: b.password || undefined,
        includeIndex: b.includeIndex,
        onProgress: (done, total) => (this.progress = { phase: 'backup', done, total }),
      });
      let removed: string[];
      if (remote) {
        const started = Date.now();
        await this.upload(remote, path.join(dir, result.file), result.file);
        result.ms += Date.now() - started;
        removed = await this.pruneRemote(remote, b.keep);
      } else removed = await pruneBackups(dir, b.keep);
      this.ctx.repos.kv.set('backup.last', { ...result, at: new Date().toISOString() });
      this.ctx.repos.kv.delete('backup.error');
      log.info(
        `Backup ${result.file} ${remote ? `uploaded to ${remote.label}` : 'written'}: ${result.documents ?? 0} document(s), ${result.files} file(s), ${(result.bytes / 1024 / 1024).toFixed(1)} MB in ${(result.ms / 1000).toFixed(1)} s${removed.length ? `; ${removed.length} older backup(s) deleted` : ''}`,
      );
      return result;
    } catch (err) {
      const message = describeError(err);
      this.ctx.repos.kv.set('backup.error', { at: new Date().toISOString(), message });
      log.error(`Backup failed: ${message}`);
      await this.notifyFailure(message).catch((e: unknown) => log.warn(`Could not report the failed backup: ${describeError(e)}`));
      throw err;
    }
  }

  /** Upload with retries; the local file is deleted when it is on the server, kept in the backup folder when not. */
  private async upload(remote: RemoteTarget, file: string, name: string): Promise<void> {
    try {
      await withRetries(
        `Upload of ${name} to ${remote.label}`,
        () =>
          remote.upload(file, name, (done, total) => {
            this.progress = { phase: 'upload', done, total };
          }),
        uploadRetryDelays.value,
      );
    } catch (err) {
      let where: string;
      try {
        where = await this.keepLocally(file, name);
      } catch (keepErr) {
        await fsp.rm(file, { force: true });
        throw new Error(`The backup could not be uploaded to ${remote.label}: ${describeError(err)} (and not kept locally: ${describeError(keepErr)})`, {
          cause: keepErr,
        });
      }
      throw new Error(`The backup could not be uploaded to ${remote.label}: ${describeError(err)}. It was kept in ${where}`, { cause: err });
    } finally {
      this.remoteList = null;
    }
    await fsp.rm(file, { force: true });
    // An older copy kept after a failed upload is outdated now.
    const kept = this.ctx.repos.kv.get<{ file: string }>('backup.fallback');
    if (kept) {
      await fsp.rm(kept.file, { force: true }).catch(() => undefined);
      this.ctx.repos.kv.delete('backup.fallback');
    }
  }

  /** Keep a backup that could not be uploaded in the backup folder: only the latest such copy. */
  private async keepLocally(file: string, name: string): Promise<string> {
    const dir = backupDir(this.ctx);
    await fsp.mkdir(dir, { recursive: true });
    const dest = path.join(dir, name);
    const previous = this.ctx.repos.kv.get<{ file: string }>('backup.fallback');
    if (previous && previous.file !== dest && fs.existsSync(previous.file)) await fsp.rm(previous.file, { force: true });
    await move(file, dest);
    this.ctx.repos.kv.set('backup.fallback', { file: dest });
    return dest;
  }

  /** The newest `keep` stay on the server; half uploads older than a day go. A failure here is only logged. */
  private async pruneRemote(remote: RemoteTarget, keep: number): Promise<string[]> {
    const removed: string[] = [];
    try {
      for (const old of (await remote.list()).slice(keep)) {
        await remote.delete(old.name);
        removed.push(old.name);
      }
      await remote.cleanup(24 * 3_600_000);
    } catch (err) {
      log.warn(`Could not delete older backups on ${remote.label}: ${describeError(err)}`);
    } finally {
      this.remoteList = null;
    }
    return removed;
  }

  /** Tell the administrators: in the app, by e-mail (SMTP), and the webhook of the settings. */
  private async notifyFailure(message: string): Promise<void> {
    const title = 'Backup failed';
    const admins = this.ctx.repos.users.list().filter((u) => u.role === 'admin' && !u.disabled_at);
    for (const a of admins) this.ctx.repos.notifications.add(a.id, { title, body: message, link: '/settings?tab=backup' });
    const to = admins.map((a) => a.email).filter((e): e is string => Boolean(e));
    if (to.length && smtpConfigured(this.ctx)) await sendMail(this.ctx, to, `Paperless-AI: ${title}`, `The backup failed:\n\n${message}`);
    const url = this.ctx.cfg.backup.webhookUrl;
    if (url) {
      const body = JSON.stringify({ event: 'backup.failed', at: new Date().toISOString(), message });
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
