/**
 * A small WebDAV server on a temporary folder for the tests of backups on WebDAV: PROPFIND (Depth
 * 0/1), MKCOL, PUT, GET, MOVE and DELETE with HTTP Basic, under /remote.php/dav/files/<user>/ like
 * Nextcloud (which also refuses `.part` names). Faults on request: a status for every PUT, failing
 * the first n PUTs, or a body cut short.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { makeTempDir } from './appHarness.js';

export interface FakeWebDav {
  /** The root of the user's files, e.g. http://127.0.0.1:1234/remote.php/dav/files/me/ */
  base: string;
  /** The folder on disk that holds the files. */
  root: string;
  /** Method and path of each request, and its Authorization header. */
  requests: { method: string; path: string; auth: string | undefined }[];
  faults: { putStatus?: number; failPuts?: number; cutPut?: boolean };
  close(): Promise<void>;
}

const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function startWebDav(user = 'me', password = 'app-password'): Promise<FakeWebDav> {
  const root = makeTempDir();
  const prefix = `/remote.php/dav/files/${user}/`;
  const expected = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const requests: FakeWebDav['requests'] = [];
  const faults: FakeWebDav['faults'] = {};

  const fileOf = (urlPath: string): string | null => {
    const p = decodeURIComponent(urlPath.split('?')[0]);
    if (!p.startsWith(prefix.slice(0, -1))) return null;
    const rel = p.slice(prefix.length).replace(/\/$/, '');
    const file = path.resolve(root, rel);
    return file === root || file.startsWith(root + path.sep) ? file : null;
  };

  const entry = (href: string, st: fs.Stats) =>
    `<d:response><d:href>${escapeXml(href)}</d:href><d:propstat><d:prop>` +
    (st.isDirectory()
      ? '<d:resourcetype><d:collection/></d:resourcetype>'
      : `<d:resourcetype/><d:getcontentlength>${st.size}</d:getcontentlength>`) +
    `<d:getlastmodified>${st.mtime.toUTCString()}</d:getlastmodified></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

  const server = http.createServer((req, res) => {
    void (async () => {
      const urlPath = req.url ?? '/';
      requests.push({ method: req.method ?? '', path: urlPath, auth: req.headers.authorization });
      const body: Buffer[] = [];
      const finish = (status: number, text = '') => {
        req.resume();
        res.writeHead(status, text ? { 'Content-Type': 'application/xml; charset=utf-8' } : {});
        res.end(text);
      };
      if (req.headers.authorization !== expected) return finish(401);
      const file = fileOf(urlPath);
      if (!file) return finish(403);
      const st = await fsp.stat(file).catch(() => null);
      switch (req.method) {
        case 'PROPFIND': {
          if (!st) return finish(404);
          const self = urlPath.split('?')[0];
          let xml = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns">${entry(self, st)}`;
          if (st.isDirectory() && req.headers.depth === '1') {
            const dir = self.endsWith('/') ? self : `${self}/`;
            for (const name of await fsp.readdir(file)) {
              const child = await fsp.stat(path.join(file, name));
              xml += entry(`${dir}${encodeURIComponent(name)}${child.isDirectory() ? '/' : ''}`, child);
            }
          }
          return finish(207, `${xml}</d:multistatus>`);
        }
        case 'MKCOL':
          if (st) return finish(405);
          if (!fs.existsSync(path.dirname(file))) return finish(409);
          await fsp.mkdir(file);
          return finish(201);
        case 'PUT': {
          if (path.basename(file).endsWith('.part'))
            return finish(
              403,
              '<d:error xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns"><s:message>.part files are not allowed</s:message></d:error>',
            );
          if (faults.putStatus) return finish(faults.putStatus);
          if (faults.failPuts) {
            faults.failPuts--;
            return finish(500);
          }
          if (!fs.existsSync(path.dirname(file))) return finish(409);
          for await (const c of req) body.push(c as Buffer);
          let data = Buffer.concat(body);
          // A proxy that drops the end of the body.
          if (faults.cutPut) data = data.subarray(0, Math.floor(data.length / 2));
          await fsp.writeFile(file, data);
          res.writeHead(st ? 204 : 201);
          return res.end();
        }
        case 'GET':
          if (!st?.isFile()) return finish(404);
          res.writeHead(200, { 'Content-Length': String(st.size) });
          return fs.createReadStream(file).pipe(res);
        case 'MOVE': {
          if (!st) return finish(404);
          const dest = fileOf(new URL(String(req.headers.destination)).pathname);
          if (!dest) return finish(403);
          if (req.headers.overwrite === 'F' && fs.existsSync(dest)) return finish(412);
          await fsp.rename(file, dest);
          return finish(201);
        }
        case 'DELETE':
          if (!st) return finish(404);
          await fsp.rm(file, { recursive: true, force: true });
          return finish(204);
        default:
          return finish(405);
      }
    })().catch((err: unknown) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}${prefix}`,
    root,
    requests,
    faults,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
