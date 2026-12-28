/**
 * Backups over the API (#1076): administrators only, "Back up now", one at a time, a failure
 * reported to the administrators and the webhook, the schedule, and the restore of a fresh
 * installation from the setup.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { BackupStatus, RestoreResult, SetupBackups } from '../../src/shared/api.js';
import { createHarness, makeTempDir, waitFor, withSetupCode, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { pendingRestore } from '../../src/server/backup/restore.js';

const harnesses: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const temp = () => {
  const d = makeTempDir();
  dirs.push(d);
  return d;
};

async function archive(backupDir: string, extra: Record<string, unknown> = {}) {
  const h = await createHarness({ archive: 'builtin', config: { backup: { dir: backupDir, ...extra } } });
  harnesses.push(h);
  const local = h.ctx.archive() as LocalBackend;
  await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Stromrechnung 2024']]), filename: 'strom.pdf' }, 'api', { title: 'Strom', skipAnalysis: true });
  return { h, cookie: await h.login() };
}

const status = async (h: Harness, cookie: string) => (await h.inject({ method: 'GET', url: '/api/backup', headers: { cookie } })).json() as BackupStatus;

async function backupNow(h: Harness, cookie: string): Promise<BackupStatus> {
  const res = await h.inject({ method: 'POST', url: '/api/backup/run', headers: { cookie } });
  expect(res.statusCode, res.body).toBe(202);
  let s = await status(h, cookie);
  await waitFor(async () => !(s = await status(h, cookie)).running, 15_000, 50);
  return s;
}

describe('backups over the API', () => {
  it('makes a backup now, lists it, and refuses a second one while one runs', async () => {
    const dir = temp();
    const { h, cookie } = await archive(dir);
    const s = await backupNow(h, cookie);
    expect(s.lastError).toBeNull();
    expect(s.lastSuccess).toMatchObject({ documents: 1, files: 1, missing: 0, encrypted: false });
    expect(s.backups.map((b) => b.name)).toEqual([s.lastSuccess!.file]);
    expect(s.backups[0].keptFor).toEqual(['newest', 'daily']);
    expect(fs.existsSync(path.join(dir, s.lastSuccess!.file))).toBe(true);

    // Both at once, so that the second arrives while the first runs (a small backup is done quickly).
    const [first, second] = await Promise.all([
      h.inject({ method: 'POST', url: '/api/backup/run', headers: { cookie } }),
      h.inject({ method: 'POST', url: '/api/backup/run', headers: { cookie } }),
    ]);
    expect([first.statusCode, second.statusCode].sort()).toEqual([202, 409]);
    await waitFor(async () => !(await status(h, cookie)).running, 15_000, 50);
    // Recorded in the audit log.
    const log = (await h.inject({ method: 'GET', url: '/api/audit-log?limit=20', headers: { cookie } })).json() as { action: string }[];
    expect(log.some((e) => e.action === 'backup.started')).toBe(true);
  });

  it('is for administrators only', async () => {
    const { h } = await archive(temp());
    const member = h.ctx.repos.users.create('mia', 'x', 'member');
    const key = h.ctx.repos.apiKeys.create(member, { name: 'k', scopes: ['read', 'write'] }).key;
    for (const [method, url] of [
      ['GET', '/api/backup'],
      ['POST', '/api/backup/run'],
    ] as const)
      expect((await h.inject({ method, url, headers: { 'x-api-key': key } })).statusCode).toBe(403);
  });

  it('hands out a backup file to download, only one of the folder and only with a session (#1115)', async () => {
    const dir = temp();
    const { h, cookie } = await archive(dir);
    const s = await backupNow(h, cookie);
    expect(['separate', 'data', 'container']).toContain(s.location);
    const name = s.lastSuccess!.file;
    const res = await h.inject({ method: 'GET', url: `/api/backup/files/${name}`, headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${name}"`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.rawPayload.equals(fs.readFileSync(path.join(dir, name)))).toBe(true);
    const log = (await h.inject({ method: 'GET', url: '/api/audit-log?limit=20', headers: { cookie } })).json() as { action: string; target: string }[];
    expect(log.find((e) => e.action === 'backup.downloaded')?.target).toBe(name);

    // Only names the folder lists as a backup: never a path, never another file.
    fs.writeFileSync(path.join(dir, 'other.tar'), 'x');
    for (const url of [
      '/api/backup/files/other.tar',
      '/api/backup/files/paperless-ai-backup-20200101-000000.tar',
      `/api/backup/files/..%2F${encodeURIComponent(path.basename(dir))}%2F${name}`,
      '/api/backup/files/..%2F..%2Fetc%2Fpasswd',
    ])
      expect((await h.inject({ method: 'GET', url, headers: { cookie } })).statusCode, url).toBe(404);

    // Not with an API key, not even an administrator's; not without signing in.
    const key = h.ctx.repos.apiKeys.create(h.ctx.repos.users.byUsername('admin')!.id, { name: 'a', scopes: ['read', 'write', 'admin'] }).key;
    expect((await h.inject({ method: 'GET', url: `/api/backup/files/${name}`, headers: { 'x-api-key': key } })).statusCode).toBe(403);
    expect((await h.inject({ method: 'GET', url: `/api/backup/files/${name}` })).statusCode).toBe(401);
    const mia = await h.login('mia', 'secret-password-1'); // a member
    expect((await h.inject({ method: 'GET', url: `/api/backup/files/${name}`, headers: { cookie: mia } })).statusCode).toBe(403);
  });

  it('schedules the backups as set', async () => {
    const { h, cookie } = await archive(temp());
    expect((await status(h, cookie)).nextRunAt).toBeNull();
    h.ctx.config.update({ backup: { enabled: true, schedule: 'weekly', weekday: 3, time: '02:15' } });
    const next = new Date((await status(h, cookie)).nextRunAt!);
    expect([next.getDay(), next.getHours(), next.getMinutes()]).toEqual([3, 2, 15]);
  });

  it('reports a failed backup to the administrators and the webhook', async () => {
    const hooks: unknown[] = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        hooks.push(JSON.parse(raw));
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      // A file where the folder should be: the backup cannot be written.
      const blocked = path.join(temp(), 'not-a-folder');
      fs.writeFileSync(blocked, 'x');
      const { h, cookie } = await archive(blocked, { webhookUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook` });
      const s = await backupNow(h, cookie);
      expect(s.lastError?.message).toBeTruthy();
      const admin = h.ctx.repos.users.byUsername('admin')!.id;
      await waitFor(() => hooks.length > 0, 10_000, 50);
      expect(hooks[0]).toMatchObject({ event: 'backup.failed', message: expect.any(String) });
      expect(h.ctx.repos.notifications.list(admin)[0]).toMatchObject({ title: 'Backup failed', link: '/settings?tab=backup' });
    } finally {
      server.close();
    }
  });

  it('reports damaged files to the administrators and the webhook, and names them when restoring', async () => {
    const hooks: unknown[] = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        hooks.push(JSON.parse(raw));
        res.end('ok');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const dir = temp();
      const { h, cookie } = await archive(dir, { webhookUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook` });
      const { sha } = h.ctx.db.prepare('SELECT blob_sha256 AS sha FROM lib_document_files').get() as { sha: string };
      const stored = (h.ctx.archive() as LocalBackend).blobs.pathOf(sha);
      const bytes = fs.readFileSync(stored);
      bytes[100] ^= 0xff;
      fs.chmodSync(stored, 0o640);
      fs.writeFileSync(stored, bytes);

      const s = await backupNow(h, cookie);
      expect(s.lastError).toBeNull();
      expect(s.lastSuccess).toMatchObject({ files: 1, missing: 0, damaged: [sha] });
      expect(hooks).toEqual([{ event: 'backup.damaged', at: expect.any(String), message: expect.stringContaining(sha) }]);
      const admin = h.ctx.repos.users.byUsername('admin')!.id;
      expect(h.ctx.repos.notifications.list(admin)[0]).toMatchObject({
        title: 'Damaged files in the archive',
        body: expect.stringContaining(sha),
        link: '/settings?tab=backup',
      });

      const fresh = withSetupCode(await createHarness({ configured: false }));
      harnesses.push(fresh);
      fresh.ctx.config.update({ backup: { dir } });
      const res = await fresh.inject({ method: 'POST', url: '/api/setup/restore', payload: { name: s.lastSuccess!.file } });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json() as RestoreResult).toMatchObject({ documents: 1, files: 0, damaged: [{ sha256: sha, titles: ['Strom'] }] });
    } finally {
      server.close();
    }
  });
});

describe('restoring in the setup', () => {
  it('restores a backup of the backup folder into a fresh installation only', async () => {
    const dir = temp();
    const { h, cookie } = await archive(dir, { password: 'geheim' });
    const s = await backupNow(h, cookie);

    const fresh = withSetupCode(await createHarness({ configured: false }));
    harnesses.push(fresh);
    fresh.ctx.config.update({ backup: { dir } });
    const list = (await fresh.inject({ method: 'GET', url: '/api/setup/backups' })).json() as SetupBackups;
    expect(list.backups).toEqual([expect.objectContaining({ name: s.lastSuccess!.file, encrypted: true })]);

    // Only names of backup files: nothing else of the server.
    expect((await fresh.inject({ method: 'POST', url: '/api/setup/restore', payload: { name: '../config.json' } })).statusCode).toBe(400);
    expect((await fresh.inject({ method: 'POST', url: '/api/setup/restore', payload: { name: 'paperless-ai-backup-20200101-000000.tar' } })).statusCode).toBe(404);
    const noPassword = await fresh.inject({ method: 'POST', url: '/api/setup/restore', payload: { name: s.lastSuccess!.file } });
    expect(noPassword.statusCode).toBe(400);
    expect(noPassword.json()).toMatchObject({ details: { code: 'backup_password' } });
    const res = await fresh.inject({ method: 'POST', url: '/api/setup/restore', payload: { name: s.lastSuccess!.file, password: 'geheim' } });
    expect(res.statusCode, res.body).toBe(200);
    // Without a process that can restart itself (tests), whoever runs the server restarts it.
    expect(res.json() as RestoreResult).toMatchObject({ documents: 1, files: 1, mode: 'builtin', restart: 'manual' });
    expect(pendingRestore(fresh.dataDir)).not.toBeNull();

    // An installation with users takes no backup.
    expect((await h.inject({ method: 'POST', url: '/api/setup/restore', headers: { cookie }, payload: { name: s.lastSuccess!.file } })).statusCode).toBe(409);
  });

  it('takes an uploaded backup', async () => {
    const dir = temp();
    const { h, cookie } = await archive(dir);
    const s = await backupNow(h, cookie);
    const fresh = withSetupCode(await createHarness({ configured: false }));
    harnesses.push(fresh);
    const boundary = '----backup';
    const res = await fresh.inject({
      method: 'POST',
      url: '/api/setup/restore/upload',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="b.tar"\r\nContent-Type: application/x-tar\r\n\r\n`),
        fs.readFileSync(path.join(dir, s.lastSuccess!.file)),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(pendingRestore(fresh.dataDir)?.manifest.documents).toBe(1);
    // The upload itself is gone again.
    expect(fs.readdirSync(path.join(fresh.dataDir, 'restore')).filter((n) => n.startsWith('upload-'))).toEqual([]);
  });
});
