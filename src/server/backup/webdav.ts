/**
 * Backups on a WebDAV server (Nextcloud, ownCloud, a NAS, …): PUT, GET, PROPFIND, MKCOL, MOVE and
 * DELETE on one folder, with HTTP Basic (for Nextcloud: an app password).
 *
 * A file is uploaded as `.<name>.uploading` with its length and renamed with MOVE when complete,
 * so that a half upload never looks like a backup (not `.part`: Nextcloud refuses those names).
 * Redirects are not followed: the error names the address to enter instead. Certificates are
 * checked as Node checks them; a private CA goes into NODE_EXTRA_CA_CERTS.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { backupFileInfo, type BackupFileInfo } from './backup.js';
import { PermanentRemoteError, type RemoteTarget } from './remote.js';

export interface WebDavOptions {
  /** The folder, e.g. https://cloud.example.com/remote.php/dav/files/<user>/Backups/ */
  url: string;
  username: string;
  password: string;
  /** Without data on the connection for this long, a request fails (default 60 s). */
  idleTimeoutMs?: number;
}

const UPLOADING = /^\.(paperless-ai-backup-.+)\.uploading$/;
const TEST_FILE = '.paperless-ai-write-test';
const MAX_LISTING = 16 * 1024 * 1024;

interface Entry {
  name: string;
  bytes: number;
  modified: number | null;
  collection: boolean;
}

/** The folder URL with a trailing slash; refuses what is no http(s) URL or carries credentials. */
export function webdavFolderUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new PermanentRemoteError(
      'Enter the address of the WebDAV folder, e.g. https://cloud.example.com/remote.php/dav/files/<user>/Backups/',
    );
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new PermanentRemoteError('The WebDAV address must start with https:// or http://');
  if (url.username || url.password)
    throw new PermanentRemoteError('Enter the user name and password in their own fields, not in the address');
  url.hash = '';
  url.search = '';
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');

/** The value of the first element `name` (any namespace prefix) in `xml`. */
function element(xml: string, name: string): string | null {
  const m = new RegExp(`<(?:[\\w.-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>`, 'i').exec(xml);
  return m ? decodeXml(m[1].trim()) : null;
}

/** The entries of a PROPFIND multistatus answer (Depth 1: the folder itself and its members). */
export function parsePropfind(xml: string): Entry[] {
  const out: Entry[] = [];
  for (const part of xml.split(/<(?:[\w.-]+:)?response(?:\s[^>]*)?>/i).slice(1)) {
    const href = element(part, 'href');
    if (!href) continue;
    const segments = href
      .replace(/^[a-z]+:\/\/[^/]+/i, '')
      .split('/')
      .filter(Boolean);
    let name = segments.at(-1) ?? '';
    try {
      name = decodeURIComponent(name);
    } catch {
      /* keep it as sent */
    }
    const length = Number(element(part, 'getcontentlength') ?? 0);
    const modified = Date.parse(element(part, 'getlastmodified') ?? '');
    out.push({
      name,
      bytes: Number.isFinite(length) ? length : 0,
      modified: Number.isFinite(modified) ? modified : null,
      collection: /<(?:[\w.-]+:)?collection\s*\/?>/i.test(part),
    });
  }
  return out;
}

async function readText(res: IncomingMessage, limit = MAX_LISTING): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of res) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      res.destroy();
      throw new Error('The answer of the WebDAV server is too large');
    }
    parts.push(chunk as Buffer);
  }
  return Buffer.concat(parts).toString('utf8');
}

export class WebDavTarget implements RemoteTarget {
  readonly label: string;
  private readonly folder: URL;
  private readonly auth: string;
  private folderReady = false;

  constructor(private readonly opts: WebDavOptions) {
    this.folder = webdavFolderUrl(opts.url);
    this.label = this.folder.toString();
    this.auth = `Basic ${Buffer.from(`${opts.username}:${opts.password}`).toString('base64')}`;
  }

  private urlOf(name: string): URL {
    return new URL(encodeURIComponent(name), this.folder);
  }

  /** One request; `body` is sent with its length. The answer is returned for any status. */
  private request(
    method: string,
    url: URL,
    headers: Record<string, string> = {},
    body?: { stream: Readable; length: number } | Buffer,
  ): Promise<IncomingMessage> {
    const lib = url.protocol === 'https:' ? https : http;
    const length = body ? (Buffer.isBuffer(body) ? body.length : body.length) : 0;
    return new Promise((resolve, reject) => {
      const req = lib.request(url, {
        method,
        headers: {
          Authorization: this.auth,
          'User-Agent': 'Paperless-AI',
          ...(body || method === 'PUT' ? { 'Content-Length': String(length) } : {}),
          ...headers,
        },
      });
      req.setTimeout(this.opts.idleTimeoutMs ?? 60_000, () =>
        req.destroy(
          new Error(`No answer from the WebDAV server within ${Math.round((this.opts.idleTimeoutMs ?? 60_000) / 1000)} s`),
        ),
      );
      req.on('error', reject);
      req.on('response', resolve);
      if (!body) req.end();
      else if (Buffer.isBuffer(body)) req.end(body);
      else {
        body.stream.on('error', (err) => req.destroy(err));
        body.stream.pipe(req);
      }
    });
  }

  /** An error for an unexpected answer (the body is drained). */
  private async failure(what: string, res: IncomingMessage): Promise<Error> {
    const status = res.statusCode ?? 0;
    const body = (await readText(res, 64 * 1024).catch(() => '')).trim();
    // Sabre (Nextcloud, ownCloud) says what was wrong in <s:message>.
    const detail = element(body, 'message');
    const suffix = detail ? `: ${detail}` : '';
    if (status === 401)
      return new PermanentRemoteError(
        `${what}: the WebDAV server refused the login (HTTP 401). Check the user name and the (app) password`,
      );
    if (status === 403) return new PermanentRemoteError(`${what}: no permission for this folder (HTTP 403)${suffix}`);
    if (status === 413)
      return new PermanentRemoteError(
        `${what}: the file is too large for the WebDAV server or a proxy in front of it (HTTP 413). Raise its upload limit (e.g. client_max_body_size of nginx)`,
      );
    if (status === 507) return new PermanentRemoteError(`${what}: the WebDAV server has no space left (HTTP 507)`);
    if (status >= 300 && status < 400) {
      const location = res.headers.location;
      return new PermanentRemoteError(
        `${what}: the WebDAV server redirects (HTTP ${status})${location ? ` to ${location}: enter that address` : ''}`,
      );
    }
    return new Error(`${what}: HTTP ${status}${suffix}`);
  }

  private async propfind(url: URL, depth: 0 | 1): Promise<{ status: number; entries: Entry[] }> {
    const res = await this.request(
      'PROPFIND',
      url,
      { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' },
      Buffer.from(
        '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>',
      ),
    );
    if (res.statusCode === 404) {
      res.resume();
      return { status: 404, entries: [] };
    }
    if (res.statusCode !== 207) throw await this.failure(`Listing ${this.label}`, res);
    return { status: 207, entries: parsePropfind(await readText(res)) };
  }

  /** Create `url` as a folder, its parents first when they are missing too. */
  private async mkcol(url: URL, depth = 0): Promise<void> {
    const res = await this.request('MKCOL', url);
    res.resume();
    if (res.statusCode === 201 || res.statusCode === 405) return;
    if (res.statusCode === 409 && depth < 20) {
      const parent = new URL('..', url);
      if (parent.pathname === url.pathname || parent.pathname === '/') throw await this.failure(`Creating ${url}`, res);
      await this.mkcol(parent, depth + 1);
      const again = await this.request('MKCOL', url);
      again.resume();
      if (again.statusCode === 201 || again.statusCode === 405) return;
      throw await this.failure(`Creating ${url}`, again);
    }
    throw await this.failure(`Creating ${url}`, res);
  }

  private async ensureFolder(): Promise<void> {
    if (this.folderReady) return;
    const { status, entries } = await this.propfind(this.folder, 0);
    if (status === 404) await this.mkcol(this.folder);
    else if (entries[0] && !entries[0].collection) throw new PermanentRemoteError(`${this.label} is a file, not a folder`);
    this.folderReady = true;
  }

  private async entries(): Promise<Entry[]> {
    const { status, entries } = await this.propfind(this.folder, 1);
    // Files only: the folder itself (the first entry) and subfolders are collections.
    return status === 404 ? [] : entries.filter((e) => !e.collection);
  }

  async list(): Promise<BackupFileInfo[]> {
    const out: BackupFileInfo[] = [];
    for (const e of await this.entries()) {
      const info = backupFileInfo(e.name, e.bytes);
      if (info) out.push(info);
    }
    return out.sort((a, b) => b.name.localeCompare(a.name));
  }

  async upload(file: string, name: string, onProgress?: (done: number, total: number) => void): Promise<void> {
    await this.ensureFolder();
    const total = (await fsp.stat(file)).size;
    const partial = this.urlOf(`.${name}.uploading`);
    let done = 0;
    const counting = new Transform({
      transform(chunk: Buffer, _e, cb) {
        done += chunk.length;
        onProgress?.(done, total);
        cb(null, chunk);
      },
    });
    const source = fs.createReadStream(file);
    source.on('error', (err) => counting.destroy(err));
    source.pipe(counting);
    const res = await this.request(
      'PUT',
      partial,
      { 'Content-Type': 'application/octet-stream' },
      { stream: counting, length: total },
    );
    if (res.statusCode !== 201 && res.statusCode !== 204 && res.statusCode !== 200) {
      const err = await this.failure(`Uploading ${name}`, res);
      await this.remove(partial).catch(() => undefined);
      throw err;
    }
    res.resume();
    // Never over another backup.
    const moved = await this.request('MOVE', partial, { Destination: this.urlOf(name).toString(), Overwrite: 'F' });
    if (moved.statusCode !== 201 && moved.statusCode !== 204) {
      const err = await this.failure(`Renaming the upload of ${name}`, moved);
      await this.remove(partial).catch(() => undefined);
      throw err;
    }
    moved.resume();
    // The server must have it complete: a proxy that cut the body short would leave a smaller file.
    const { entries } = await this.propfind(this.urlOf(name), 0);
    const stored = entries[0]?.bytes;
    if (stored !== undefined && stored !== total)
      throw new Error(`Uploading ${name}: the server has ${stored} of ${total} bytes`);
  }

  async download(name: string, dest: string): Promise<void> {
    const res = await this.request('GET', this.urlOf(name));
    if (res.statusCode === 404) {
      res.resume();
      throw new PermanentRemoteError(`${name} is not on the WebDAV server`);
    }
    if (res.statusCode !== 200) throw await this.failure(`Downloading ${name}`, res);
    const expected = Number(res.headers['content-length']);
    await pipeline(res, fs.createWriteStream(dest, { mode: 0o600 }));
    const got = (await fsp.stat(dest)).size;
    if (Number.isFinite(expected) && res.headers['content-length'] && got !== expected)
      throw new Error(`Downloading ${name}: got ${got} of ${expected} bytes`);
  }

  private async remove(url: URL): Promise<void> {
    const res = await this.request('DELETE', url);
    res.resume();
    if (res.statusCode !== 204 && res.statusCode !== 200 && res.statusCode !== 404)
      throw await this.failure(`Deleting ${decodeURIComponent(url.pathname.split('/').at(-1) ?? '')}`, res);
  }

  async delete(name: string): Promise<void> {
    await this.remove(this.urlOf(name));
  }

  async cleanup(olderThanMs: number): Promise<string[]> {
    const removed: string[] = [];
    for (const e of await this.entries()) {
      if (!UPLOADING.test(e.name) || e.modified === null || Date.now() - e.modified <= olderThanMs) continue;
      await this.remove(this.urlOf(e.name));
      removed.push(e.name);
    }
    return removed;
  }

  async test(): Promise<void> {
    this.folderReady = false;
    await this.ensureFolder();
    const url = this.urlOf(TEST_FILE);
    const res = await this.request('PUT', url, { 'Content-Type': 'text/plain' }, Buffer.from('Paperless-AI can write here.\n'));
    if (res.statusCode !== 201 && res.statusCode !== 204 && res.statusCode !== 200)
      throw await this.failure('Writing a test file', res);
    res.resume();
    await this.remove(url);
  }
}
