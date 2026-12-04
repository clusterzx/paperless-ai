/**
 * What sync clients need from /api/documents (#1047): SHA-256 of the files in the list, the detail
 * and the versions; ETag and If-None-Match on the file; documents changed since a moment; all ids
 * (to find deletions after being offline) – in the built-in archive and with Paperless-ngx.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { DocumentDetail, DocumentListResponse, DocumentVersionInfo } from '../../src/shared/api.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

describe('sync helpers in the built-in archive', () => {
  it('shows checksums, answers If-None-Match, lists changes since a moment and all ids', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const files = [makePdf([['Rechnung eins']]), makePdf([['Rechnung zwei']])];
    const ids: number[] = [];
    for (const [i, data] of files.entries()) ids.push((await local.ingest(SYSTEM_SCOPE, { data, filename: `r${i}.pdf` }, 'api', { skipAnalysis: true })).documentId!);
    const get = async <T>(url: string, headers: Record<string, string> = { cookie }) => (await h.inject({ method: 'GET', url, headers })).json() as T;

    // List and detail: the SHA-256 of the stored file (no archived PDF: sha256 = original).
    const list = await get<DocumentListResponse>('/api/documents?sort=added');
    const row = list.results.find((r) => r.id === ids[0])!;
    expect(row).toMatchObject({ original_sha256: sha(files[0]), archive_sha256: null, sha256: sha(files[0]) });
    expect((await get<DocumentDetail>(`/api/documents/${ids[0]}`)).sha256).toBe(sha(files[0]));
    // Versions: per file.
    const versions = await get<DocumentVersionInfo[]>(`/api/documents/${ids[0]}/versions`);
    expect(versions[0]).toMatchObject({ version: 1, kind: 'original', sha256: sha(files[0]) });

    // The file: ETag and Repr-Digest; an unchanged file is not sent again.
    const file = await h.inject({ method: 'GET', url: `/api/documents/${ids[0]}/file`, headers: { cookie } });
    expect(file.statusCode).toBe(200);
    expect(file.headers.etag).toBe(`"${sha(files[0])}"`);
    expect(file.headers['repr-digest']).toBe(`sha-256=:${createHash('sha256').update(files[0]).digest('base64')}:`);
    expect(sha(file.rawPayload)).toBe(sha(files[0]));
    const unchanged = await h.inject({ method: 'GET', url: `/api/documents/${ids[0]}/file`, headers: { cookie, 'if-none-match': `W/"x", "${sha(files[0])}"` } });
    expect(unchanged.statusCode).toBe(304);
    expect(unchanged.rawPayload.length).toBe(0);
    expect(unchanged.headers.etag).toBe(`"${sha(files[0])}"`);
    const other = await h.inject({ method: 'GET', url: `/api/documents/${ids[0]}/file`, headers: { cookie, 'if-none-match': '"0000"' } });
    expect(other.statusCode).toBe(200);

    // Changed since a moment: only the document edited afterwards.
    await new Promise((r) => setTimeout(r, 5));
    const since = new Date().toISOString();
    await h.inject({ method: 'PATCH', url: `/api/documents/${ids[1]}`, headers: { cookie }, payload: { title: 'Geändert' } });
    const changed = await get<DocumentListResponse>(`/api/documents?modifiedFrom=${encodeURIComponent(since)}`);
    expect(changed.results.map((r) => r.id)).toEqual([ids[1]]);
    expect((await get<{ ids: number[] }>(`/api/documents/ids?modifiedFrom=${encodeURIComponent(since)}`)).ids).toEqual([ids[1]]);
    expect((await get<DocumentListResponse>('/api/documents?modifiedFrom=2000-01-01')).results).toHaveLength(2);
    expect((await h.inject({ method: 'GET', url: '/api/documents?modifiedFrom=yesterday', headers: { cookie } })).statusCode).toBe(400);

    // All ids: a deleted document is missing – also for an API key.
    expect((await get<{ ids: number[] }>('/api/documents/ids')).ids).toEqual(ids);
    await h.inject({ method: 'DELETE', url: `/api/documents/${ids[0]}`, headers: { cookie } });
    expect((await get<{ ids: number[] }>('/api/documents/ids', h.apiKeyHeaders())).ids).toEqual([ids[1]]);
  });

  it('finds documents by the SHA-256 of their original', async () => {
    h = await createHarness({ archive: 'builtin' });
    const auth = h.apiKeyHeaders();
    const local = h.ctx.archive() as LocalBackend;
    const files = [makePdf([['Vertrag']]), makePdf([['Kündigung']])];
    const ids: number[] = [];
    for (const [i, data] of files.entries()) ids.push((await local.ingest(SYSTEM_SCOPE, { data, filename: `v${i}.pdf` }, 'api', { skipAnalysis: true })).documentId!);
    const unknown = 'a'.repeat(64);

    const list = (await h.inject({ method: 'GET', url: `/api/documents?sha256=${sha(files[1]).toUpperCase()}`, headers: auth })).json() as DocumentListResponse;
    expect(list.results.map((r) => r.id)).toEqual([ids[1]]);
    expect(((await h.inject({ method: 'GET', url: `/api/documents?sha256=${unknown}`, headers: auth })).json() as DocumentListResponse).results).toEqual([]);
    expect((await h.inject({ method: 'GET', url: '/api/documents?sha256=abc', headers: auth })).statusCode).toBe(400);

    const lookup = await h.inject({ method: 'POST', url: '/api/documents/lookup', headers: auth, payload: { sha256: [sha(files[0]), unknown, sha(files[1]).toUpperCase()] } });
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json()).toEqual({ [sha(files[0])]: ids[0], [unknown]: null, [sha(files[1])]: ids[1] });
    expect((await h.inject({ method: 'POST', url: '/api/documents/lookup', headers: auth, payload: { sha256: ['xyz'] } })).statusCode).toBe(400);
    // A lookup only reads: a key with the read scope may ask.
    await h.login();
    const { key } = h.ctx.repos.apiKeys.create(h.ctx.repos.users.byUsername('admin')!.id, { name: 'sync', scopes: ['read'] });
    const readOnly = await h.inject({ method: 'POST', url: '/api/documents/lookup', headers: { 'x-api-key': key }, payload: { sha256: [unknown] } });
    expect(readOnly.statusCode).toBe(200);

    // A deleted document is no longer found.
    await h.inject({ method: 'DELETE', url: `/api/documents/${ids[0]}`, headers: auth });
    expect((await h.inject({ method: 'POST', url: '/api/documents/lookup', headers: auth, payload: { sha256: [sha(files[0])] } })).json()).toEqual({ [sha(files[0])]: null });
  });
});

describe('sync helpers with Paperless-ngx', () => {
  it('shows the SHA-256 of the original in the list (Paperless-ngx 3.x versions)', async () => {
    h = await createHarness();
    const auth = h.apiKeyHeaders();
    const plain = Buffer.from('%PDF-1.4 plain');
    const original = Buffer.from('%PDF-1.4 scanned');
    const archived = Buffer.from('%PDF-1.4 archived');
    h.paperless.addDocument({ id: 7, title: 'Strom', file: { data: plain, contentType: 'application/pdf' } });
    h.paperless.addDocument({ id: 3, title: 'Wasser', file: { data: original, contentType: 'application/pdf' }, archive: archived });
    const list = (await h.inject({ method: 'GET', url: '/api/documents', headers: auth })).json() as DocumentListResponse;
    const row = (id: number) => list.results.find((r) => r.id === id);
    // Without an archived PDF, /file sends the original; with one, the list does not know its checksum.
    expect(row(7)).toMatchObject({ original_sha256: sha(plain), archive_sha256: null, sha256: sha(plain) });
    expect(row(3)).toMatchObject({ original_sha256: sha(original), archive_sha256: null, sha256: null });
    // One request for the list, none per document.
    expect(h.paperless.calls('GET', /metadata/)).toHaveLength(0);
  });

  it('shows the SHA-256 of the archived PDF in the detail, from the metadata of the current version', async () => {
    h = await createHarness();
    const auth = h.apiKeyHeaders();
    const original = Buffer.from('%PDF-1.4 scanned');
    const archived = Buffer.from('%PDF-1.4 archived');
    h.paperless.addDocument({ id: 3, title: 'Wasser', file: { data: original, contentType: 'application/pdf' }, archive: archived });
    const get = async (id: number) => (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: auth })).json() as DocumentDetail;
    expect(await get(3)).toMatchObject({ original_sha256: sha(original), archive_sha256: sha(archived), sha256: sha(archived) });
    // The SHA-256 the detail names is the ETag of /file.
    const file = await h.inject({ method: 'GET', url: '/api/documents/3/file', headers: auth });
    expect(file.headers.etag).toBe(`"${sha(archived)}"`);

    // A newer version: the metadata describes it (Paperless-ngx 3.x), so the detail knows the file /file sends.
    const v2 = Buffer.from('%PDF-1.4 version two');
    h.paperless.docs.get(3)!.versions.push({ id: 50_001, label: null, data: v2, added: '2024-02-01T00:00:00Z', content: '' });
    expect(await get(3)).toMatchObject({ original_sha256: sha(v2), archive_sha256: null, sha256: sha(v2) });
    expect((await h.inject({ method: 'GET', url: '/api/documents/3/file', headers: auth })).headers.etag).toBe(`"${sha(v2)}"`);
  });

  it('has no checksums with Paperless-ngx 2.x (MD5)', async () => {
    h = await createHarness({ paperless: { maxVersion: 9 } });
    h.paperless.checksums = 'md5';
    const auth = h.apiKeyHeaders();
    h.paperless.addDocument({ id: 7, title: 'Strom' });
    const list = (await h.inject({ method: 'GET', url: '/api/documents', headers: auth })).json() as DocumentListResponse;
    expect(list.results[0]).toMatchObject({ original_sha256: null, archive_sha256: null, sha256: null });
    const detail = (await h.inject({ method: 'GET', url: '/api/documents/7', headers: auth })).json() as DocumentDetail;
    expect(detail).toMatchObject({ original_sha256: null, archive_sha256: null, sha256: null });
  });

  it('finds documents by checksum through the checksum filter of Paperless-ngx', async () => {
    h = await createHarness();
    const auth = h.apiKeyHeaders();
    const a = Buffer.from('%PDF-1.4 a');
    const b = Buffer.from('%PDF-1.4 b');
    h.paperless.addDocument({ id: 7, title: 'Strom', file: { data: a, contentType: 'application/pdf' } });
    h.paperless.addDocument({ id: 3, title: 'Wasser', file: { data: b, contentType: 'application/pdf' } });
    const unknown = 'b'.repeat(64);

    const list = (await h.inject({ method: 'GET', url: `/api/documents?sha256=${sha(b)}`, headers: auth })).json() as DocumentListResponse;
    expect(list.results.map((r) => r.id)).toEqual([3]);
    const lookup = await h.inject({ method: 'POST', url: '/api/documents/lookup', headers: auth, payload: { sha256: [sha(a), unknown] } });
    expect(lookup.json()).toEqual({ [sha(a)]: 7, [unknown]: null });
    expect(h.paperless.calls('GET', '/api/documents/').some((r) => r.query.checksum__iexact === sha(a))).toBe(true);
  });

  it('refuses a checksum lookup with Paperless-ngx 2.x (MD5)', async () => {
    h = await createHarness({ paperless: { maxVersion: 9 } });
    h.paperless.checksums = 'md5';
    const auth = h.apiKeyHeaders();
    h.paperless.addDocument({ id: 7, title: 'Strom' });
    const lookup = await h.inject({ method: 'POST', url: '/api/documents/lookup', headers: auth, payload: { sha256: ['c'.repeat(64)] } });
    expect(lookup.statusCode).toBe(409);
    expect((await h.inject({ method: 'GET', url: `/api/documents?sha256=${'c'.repeat(64)}`, headers: auth })).statusCode).toBe(409);
  });

  it('has an ETag of the file and all ids', async () => {
    h = await createHarness();
    const auth = h.apiKeyHeaders();
    h.paperless.addDocument({ id: 7, title: 'Strom' });
    h.paperless.addDocument({ id: 3, title: 'Wasser' });
    const file = await h.inject({ method: 'GET', url: '/api/documents/7/file', headers: auth });
    expect(file.statusCode).toBe(200);
    expect(file.headers.etag).toBe(`"${sha(file.rawPayload)}"`);
    const again = await h.inject({ method: 'GET', url: '/api/documents/7/file', headers: { ...auth, 'if-none-match': String(file.headers.etag) } });
    expect(again.statusCode).toBe(304);
    expect(((await h.inject({ method: 'GET', url: '/api/documents/ids', headers: auth })).json() as { ids: number[] }).ids).toEqual([3, 7]);
  });
});
