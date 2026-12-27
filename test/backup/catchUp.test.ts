/**
 * #1172: a scheduled backup missed while Paperless-AI was off (a computer that is not always on) is
 * made up for once, a few minutes after the start.
 */
import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BackupService, missedBackup } from '../../src/server/backup/service.js';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';

let h: Harness | undefined;
let service: BackupService | undefined;
afterEach(async () => {
  service?.stop();
  await service?.current?.catch(() => undefined);
  service = undefined;
  await h?.close();
  h = undefined;
});

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();
const backups = (dir: string) => fs.readdirSync(dir).filter((f) => f.startsWith('paperless-ai-backup-'));

/** An archive with a daily schedule, and what an earlier run of the server left in the database. */
async function archive(
  known: { last?: string; schedule?: { cron: string; since: string } },
  backup: Record<string, unknown> = {},
) {
  h = await createHarness({ archive: 'builtin' });
  const dir = makeTempDir('pai-catch-up-');
  h.ctx.config.update({ backup: { enabled: true, dir, schedule: 'daily', time: '03:00', ...backup } });
  const kv = h.ctx.repos.kv;
  kv.delete('backup.schedule');
  if (known.last) kv.set('backup.last', { at: known.last });
  if (known.schedule) kv.set('backup.schedule', known.schedule);
  return dir;
}
/** The server starts: the delay is short here. */
function start(delayMs = 30): BackupService {
  service = new BackupService(h!.ctx, delayMs);
  service.start();
  return service;
}
const settled = async () => {
  await new Promise((resolve) => setTimeout(resolve, 150));
  await service!.current?.catch(() => undefined);
};

describe('missed backups (#1172)', () => {
  it('finds the first time of the schedule that passed', () => {
    const at = (s: string) => new Date(s);
    // Weekly on Sunday at 03:00, the last backup on Sunday 6 December 2026.
    const last = at('2026-12-06T03:00:20');
    expect(missedBackup('0 3 * * 0', last, at('2026-12-12T12:00:00'))).toBeNull();
    expect(missedBackup('0 3 * * 0', last, at('2026-12-13T02:59:00'))).toBeNull();
    expect(missedBackup('0 3 * * 0', last, at('2026-12-13T09:00:00'))).toEqual(at('2026-12-13T03:00:00'));
    expect(missedBackup('0 3 * * 0', last, at('2027-01-05T09:00:00'))).toEqual(at('2026-12-13T03:00:00'));
  });

  it('makes one backup after the start, however many were missed, and none after the next start', async () => {
    const dir = await archive({ last: daysAgo(9), schedule: { cron: '0 3 * * *', since: daysAgo(30) } });
    const s = start();
    // Shown as the next one, before the one of the schedule.
    expect(new Date((await s.status()).nextRunAt!).getTime()).toBeLessThan(Date.now() + 1000);
    await settled();
    expect(backups(dir)).toHaveLength(1);
    const status = await s.status();
    expect(Date.now() - Date.parse(status.lastSuccess!.at)).toBeLessThan(5000);
    expect(new Date(status.nextRunAt!).getHours()).toBe(3);

    s.stop();
    start();
    await settled();
    expect(backups(dir)).toHaveLength(1);
  });

  it('counts from when the schedule was switched on while there is no backup yet', async () => {
    const dir = await archive({ schedule: { cron: '0 3 * * *', since: daysAgo(3) } });
    start();
    await settled();
    expect(backups(dir)).toHaveLength(1);
  });

  it('makes none when nothing was missed, a backup was made meanwhile, or the schedule is off', async () => {
    // Switched on just now, with an old backup made by hand.
    let dir = await archive({ last: daysAgo(20), schedule: { cron: '0 3 * * *', since: new Date().toISOString() } });
    start();
    await settled();
    expect(backups(dir)).toEqual([]);
    service!.stop();
    await h!.close();

    // Made by hand before the delay is over.
    dir = await archive({ last: daysAgo(9), schedule: { cron: '0 3 * * *', since: daysAgo(30) } });
    const s = start(120);
    await s.run('manual');
    await settled();
    expect(backups(dir)).toHaveLength(1);
    s.stop();
    await h!.close();

    // Switched off, before the start or during the delay.
    dir = await archive({ last: daysAgo(9), schedule: { cron: '0 3 * * *', since: daysAgo(30) } }, { enabled: false });
    start();
    await settled();
    expect(backups(dir)).toEqual([]);
    service!.stop();
    h!.ctx.config.update({ backup: { enabled: true } });
    h!.ctx.repos.kv.set('backup.schedule', { cron: '0 3 * * *', since: daysAgo(30) });
    const off = start(120);
    expect(new Date((await off.status()).nextRunAt!).getTime()).toBeLessThan(Date.now() + 1000);
    h!.ctx.config.update({ backup: { enabled: false } });
    await settled();
    expect(backups(dir)).toEqual([]);
    expect(h!.ctx.repos.kv.get('backup.schedule')).toBeUndefined();
  });

  it('starts counting anew when the schedule changes, but makes up for what the old one missed', async () => {
    const dir = await archive({ last: daysAgo(9), schedule: { cron: '30 4 * * *', since: daysAgo(30) } });
    start();
    expect(h!.ctx.repos.kv.get<{ cron: string }>('backup.schedule')!.cron).toBe('0 3 * * *');
    await settled();
    expect(backups(dir)).toHaveLength(1);
    // A change while it runs: due from now on, nothing is missed at the next start.
    h!.ctx.repos.kv.set('backup.last', { at: daysAgo(9) });
    h!.ctx.config.update({ backup: { time: '05:15' } });
    service!.stop();
    start();
    await settled();
    expect(backups(dir)).toHaveLength(1);
  });

  it('tries once per start and reports a failure like any other', async () => {
    const dir = await archive({ last: daysAgo(9), schedule: { cron: '0 3 * * *', since: daysAgo(30) } });
    const blocked = `${dir}/not-a-folder`;
    fs.writeFileSync(blocked, 'x');
    h!.ctx.config.update({ backup: { dir: `${blocked}/backups` } });
    const s = start();
    const run = vi.spyOn(s, 'run');
    await settled();
    await settled();
    expect(run).toHaveBeenCalledTimes(1);
    expect((await s.status()).lastError?.message).toBeTruthy();
  });
});
