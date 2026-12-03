/**
 * Backups on WebDAV: the client against a small WebDAV server (test/helpers/webdav.ts) – folder
 * created when missing, upload under a temporary name, list, download, delete, half uploads, and
 * the errors that retrying does not fix.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parsePropfind, WebDavTarget, webdavFolderUrl } from '../../src/server/backup/webdav.js';
import { PermanentRemoteError } from '../../src/server/backup/remote.js';
import { makeTempDir } from '../helpers/appHarness.js';
import { startWebDav, type FakeWebDav } from '../helpers/webdav.js';

const servers: FakeWebDav[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function server() {
  const s = await startWebDav();
  servers.push(s);
  return s;
}

function localFile(name: string, data: Buffer): string {
  const dir = makeTempDir();
  dirs.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, data);
  return file;
}

const NAME = 'paperless-ai-backup-20261203-031500.tar.enc';

describe('WebDAV folder address', () => {
  it('ends in a slash and refuses other schemes and credentials in the address', () => {
    expect(webdavFolderUrl(' https://cloud.example.com/remote.php/dav/files/me/Backups ').toString()).toBe(
      'https://cloud.example.com/remote.php/dav/files/me/Backups/',
    );
    expect(() => webdavFolderUrl('ftp://nas/backups')).toThrow(PermanentRemoteError);
    expect(() => webdavFolderUrl('https://me:secret@cloud.example.com/dav/')).toThrow(/own fields/);
    expect(() => webdavFolderUrl('cloud')).toThrow(PermanentRemoteError);
  });
});

describe('PROPFIND answers', () => {
  it('reads any namespace prefix, absolute and encoded hrefs, and tells folders from files', () => {
    const xml = `<?xml version="1.0"?>
      <D:multistatus xmlns:D="DAV:">
        <D:response><D:href>/dav/Backups/</D:href><D:propstat><D:prop><D:resourcetype><D:collection /></D:resourcetype></D:prop></D:propstat></D:response>
        <D:response>
          <D:href>https://nas.local/dav/Backups/paperless-ai-backup-20261203-031500.tar</D:href>
          <D:propstat><D:prop><D:resourcetype/><D:getcontentlength>1234</D:getcontentlength>
          <D:getlastmodified>Thu, 03 Dec 2026 03:15:02 GMT</D:getlastmodified></D:prop></D:propstat>
        </D:response>
        <D:response><D:href>/dav/Backups/mit%20Leerzeichen%20%26%20mehr.txt</D:href><D:propstat><D:prop><D:resourcetype/></D:prop></D:propstat></D:response>
      </D:multistatus>`;
    expect(parsePropfind(xml)).toEqual([
      { name: 'Backups', bytes: 0, modified: null, collection: true },
      {
        name: 'paperless-ai-backup-20261203-031500.tar',
        bytes: 1234,
        modified: Date.parse('Thu, 03 Dec 2026 03:15:02 GMT'),
        collection: false,
      },
      { name: 'mit Leerzeichen & mehr.txt', bytes: 0, modified: null, collection: false },
    ]);
  });
});

describe('WebDAV target', () => {
  it('creates a missing folder, uploads under a temporary name, lists, downloads and deletes', async () => {
    const s = await server();
    const target = new WebDavTarget({ url: `${s.base}Backups/Paperless-AI`, username: 'me', password: 'app-password' });
    await target.test();
    expect(fs.statSync(path.join(s.root, 'Backups', 'Paperless-AI')).isDirectory()).toBe(true);
    // The test file is gone again.
    expect(fs.readdirSync(path.join(s.root, 'Backups', 'Paperless-AI'))).toEqual([]);

    const data = Buffer.alloc(300_000, 5);
    const progress: number[] = [];
    await target.upload(localFile(NAME, data), NAME, (done) => progress.push(done));
    expect(progress.at(-1)).toBe(data.length);
    const puts = s.requests.filter((r) => r.method === 'PUT').map((r) => decodeURIComponent(r.path));
    expect(puts.at(-1)).toMatch(/\/\.paperless-ai-backup-20261203-031500\.tar\.enc\.uploading$/);
    expect(fs.readdirSync(path.join(s.root, 'Backups', 'Paperless-AI'))).toEqual([NAME]);
    fs.writeFileSync(path.join(s.root, 'Backups', 'Paperless-AI', 'other.txt'), 'not ours');

    expect(await target.list()).toEqual([expect.objectContaining({ name: NAME, bytes: data.length, encrypted: true })]);
    const dest = path.join(makeTempDir(), 'download');
    dirs.push(path.dirname(dest));
    await target.download(NAME, dest);
    expect(fs.readFileSync(dest).equals(data)).toBe(true);
    await target.delete(NAME);
    expect(await target.list()).toEqual([]);
  });

  it('refuses a wrong login for good, and says so', async () => {
    const s = await server();
    const target = new WebDavTarget({ url: s.base, username: 'me', password: 'wrong' });
    const err = await target.test().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentRemoteError);
    expect((err as Error).message).toMatch(/refused the login \(HTTP 401\)/);
  });

  it('notices a server that keeps less than was sent, and a too large file', async () => {
    const s = await server();
    const target = new WebDavTarget({ url: s.base, username: 'me', password: 'app-password' });
    s.faults.cutPut = true;
    await expect(target.upload(localFile(NAME, Buffer.alloc(1000, 1)), NAME)).rejects.toThrow(/has 500 of 1000 bytes/);
    s.faults.cutPut = false;
    s.faults.putStatus = 413;
    const err = await target.upload(localFile(NAME, Buffer.alloc(10)), NAME).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermanentRemoteError);
    expect((err as Error).message).toMatch(/too large .* \(HTTP 413\)/);
  });

  it('deletes half uploads only when they are older than asked', async () => {
    const s = await server();
    const target = new WebDavTarget({ url: s.base, username: 'me', password: 'app-password' });
    const old = path.join(s.root, `.${NAME}.uploading`);
    const recent = path.join(s.root, '.paperless-ai-backup-20261203-040000.tar.uploading');
    fs.writeFileSync(old, 'x');
    fs.writeFileSync(recent, 'x');
    const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000);
    fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
    expect(await target.cleanup(24 * 3_600_000)).toEqual([`.${NAME}.uploading`]);
    expect(fs.existsSync(recent)).toBe(true);
  });
});
