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
import { uploadRetryDelays } from '../../src/server/backup/service.js';
import type { ConnectionTestResult } from '../../src/shared/api.js';
import { startWebDav, type FakeWebDav } from '../helpers/webdav.js';

const harnesses: Harness[] = [];
const dirs: string[] = [];
const davs: FakeWebDav[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.close();
  for (const d of davs.splice(0)) await d.close();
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

describe('backups on WebDAV', () => {
  uploadRetryDelays.value = [10, 10];

  async function dav() {
    const d = await startWebDav();
    davs.push(d);
    return d;
  }
  const webdav = (d: FakeWebDav, password = 'app-password') => ({ target: 'webdav', webdav: { url: `${d.base}Backups/`, username: 'me', password } });
  const remoteFiles = (d: FakeWebDav) => fs.readdirSync(path.join(d.root, 'Backups')).sort();

  it('uploads the backup instead of keeping it in the folder, and keeps the newest there', async () => {
    const d = await dav();
    const local = temp();
    const { h, cookie } = await archive(local, { ...webdav(d), keep: 2 });
    const names: string[] = [];
    for (let i = 0; i < 3; i++) {
      const s = await backupNow(h, cookie);
      expect(s.lastError, s.lastError?.message).toBeNull();
      names.push(s.lastSuccess!.file);
      // A second backup within the same second waits for its own name: no need to wait here.
    }
    expect(remoteFiles(d)).toEqual(names.slice(1).sort());
    // Nothing left in the data folder or the backup folder.
    expect(fs.readdirSync(local)).toEqual([]);
    expect(fs.readdirSync(path.join(h.dataDir, 'backups', 'tmp'))).toEqual([]);
    const s = await status(h, cookie);
    expect(s).toMatchObject({ target: 'webdav', dir: `${d.base}Backups/`, listError: null });
    expect(s.backups.map((b) => b.name)).toEqual(names.slice(1).reverse());
  });

  it('keeps a backup that could not be uploaded in the backup folder (only the latest) and reports it', async () => {
    const d = await dav();
    const local = temp();
    const { h, cookie } = await archive(local, webdav(d));
    d.faults.putStatus = 507;
    const first = await backupNow(h, cookie);
    expect(first.lastError?.message).toMatch(/could not be uploaded .*HTTP 507.*It was kept in/);
    const kept = fs.readdirSync(local);
    expect(kept).toHaveLength(1);
    const second = await backupNow(h, cookie);
    expect(second.lastError?.at).not.toBe(first.lastError?.at);
    expect(fs.readdirSync(local)).toHaveLength(1);
    expect(fs.readdirSync(local)).not.toEqual(kept);
    const admin = h.ctx.repos.users.byUsername('admin')!.id;
    expect(h.ctx.repos.notifications.list(admin)[0]).toMatchObject({ title: 'Backup failed' });

    // Uploaded again: the local copy is outdated and goes.
    d.faults.putStatus = undefined;
    d.faults.failPuts = 1;
    const third = await backupNow(h, cookie);
    expect(third.lastSuccess!.at > second.lastError!.at).toBe(true);
    expect(fs.readdirSync(local)).toEqual([]);
    expect(remoteFiles(d)).toEqual([third.lastSuccess!.file]);
  });

  it('tests the connection, also with the stored password, but sends that only to its own server', async () => {
    const d = await dav();
    const other = await dav();
    const { h, cookie } = await archive(temp(), webdav(d));
    const test = async (body: Record<string, unknown>) =>
      (await h.inject({ method: 'POST', url: '/api/backup/webdav/test', headers: { cookie }, payload: body })).json() as ConnectionTestResult;
    expect(await test({ url: `${d.base}Backups/`, username: 'me', password: '••••••••' })).toMatchObject({ ok: true });
    expect(await test({ url: `${d.base}Neu/`, username: 'me', password: 'falsch' })).toMatchObject({ ok: false, message: expect.stringMatching(/HTTP 401/) });
    // Another server gets no stored password.
    expect(await test({ url: `${other.base}Backups/`, username: 'me' })).toMatchObject({ ok: false });
    const sent = other.requests.map((r) => Buffer.from((r.auth ?? '').replace(/^Basic /, ''), 'base64').toString());
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((a) => !a.includes('app-password'))).toBe(true);
  });

  it('restores a fresh installation from the WebDAV folder', async () => {
    const d = await dav();
    const { h, cookie } = await archive(temp(), { ...webdav(d), password: 'geheim' });
    const s = await backupNow(h, cookie);
    expect(s.lastError).toBeNull();

    const fresh = withSetupCode(await createHarness({ configured: false }));
    harnesses.push(fresh);
    // Set up by BACKUP_WEBDAV_*: offered with the address, never with the password.
    fresh.ctx.config.update({ backup: { webdav: { url: `${d.base}Backups/`, username: 'me', password: 'app-password' } } });
    const info = (await fresh.inject({ method: 'GET', url: '/api/setup/backups' })).json() as SetupBackups;
    expect(info.webdav).toEqual({ url: `${d.base}Backups/`, username: 'me', hasPassword: true });
    expect(JSON.stringify(info)).not.toContain('app-password');

    const creds = { url: `${d.base}Backups/`, username: 'me' };
    const list = await fresh.inject({ method: 'POST', url: '/api/setup/webdav/backups', payload: creds });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().backups).toEqual([expect.objectContaining({ name: s.lastSuccess!.file, encrypted: true })]);

    const missing = await fresh.inject({
      method: 'POST',
      url: '/api/setup/restore',
      payload: { name: 'paperless-ai-backup-20200101-000000.tar', webdav: creds },
    });
    expect(missing.statusCode).toBe(400);
    const res = await fresh.inject({
      method: 'POST',
      url: '/api/setup/restore',
      payload: { name: s.lastSuccess!.file, password: 'geheim', webdav: creds },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json() as RestoreResult).toMatchObject({ documents: 1, files: 1, mode: 'builtin' });
    expect(pendingRestore(fresh.dataDir)).not.toBeNull();
    // The download is gone again.
    expect(fs.readdirSync(path.join(fresh.dataDir, 'restore', 'download'))).toEqual([]);
  });
});
