/**
 * Shared helpers for backup/restore corruption tests (#1188).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import Database from 'better-sqlite3';
import { TarWriter, readTar } from '../../src/server/backup/tar.js';
import { makeTempDir } from './appHarness.js';

/** Overwrite 200 bytes on a table's leaf page in a closed SQLite database file, as a disk error would. */
export function corruptTableLeaf(dbFile: string, table: string): void {
  const db = new Database(dbFile);
  db.pragma('wal_checkpoint(TRUNCATE)');
  const row = db.prepare('SELECT pageno FROM dbstat WHERE name = ? AND pagetype = ?').get(table, 'leaf') as { pageno: number };
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  db.close();
  const fh = fs.openSync(dbFile, 'r+');
  try {
    fs.writeSync(fh, Buffer.alloc(200, 0xa5), 0, 200, (row.pageno - 1) * pageSize + 4);
  } finally {
    fs.closeSync(fh);
  }
}

/**
 * Repack an existing backup tar with a damaged `paperless-ai.db` whose manifest SHA-256 matches
 * (as produced by versions before #1188).
 */
export async function repackBackupWithDamagedDb(sourceTar: string, outTar: string, table: string): Promise<void> {
  const entries: [string, Buffer][] = [];
  await readTar(fs.createReadStream(sourceTar), async (e, content) => {
    const parts: Buffer[] = [];
    for await (const c of content) parts.push(Buffer.from(c));
    entries.push([e.name, Buffer.concat(parts)]);
  });
  const tmpDir = makeTempDir('pai-corrupt-db-');
  try {
    const tmpDb = path.join(tmpDir, 'paperless-ai.db');
    const dbEntry = entries.find(([n]) => n === 'paperless-ai.db')!;
    fs.writeFileSync(tmpDb, dbEntry[1]);
    corruptTableLeaf(tmpDb, table);
    const broken = fs.readFileSync(tmpDb);
    dbEntry[1] = broken;
    const manEntry = entries.find(([n]) => n === 'manifest.json')!;
    const manifest = JSON.parse(manEntry[1].toString('utf8')) as { checksums: Record<string, string> };
    manifest.checksums['paperless-ai.db'] = createHash('sha256').update(broken).digest('hex');
    manEntry[1] = Buffer.from(JSON.stringify(manifest, null, 2));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  const collected = (async () => {
    for await (const c of out) chunks.push(Buffer.from(c));
  })();
  const tar = new TarWriter(out);
  for (const [name, data] of entries) await tar.addBuffer(name, data);
  await tar.finish();
  out.end();
  await collected;
  fs.writeFileSync(outTar, Buffer.concat(chunks));
}

/** Local HTTP server capturing JSON webhook POST payloads for backup notification tests. */
export async function startWebhookCapture(): Promise<{ url: string; events: unknown[]; close(): void }> {
  const events: unknown[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      events.push(JSON.parse(raw));
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`,
    events,
    close: () => server.close(),
  };
}
