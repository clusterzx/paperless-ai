/**
 * Several documents as one ZIP file (#1053): by ids or by the filters of the list, archived PDF or
 * original, names made safe and unique, only readable documents – in the built-in archive and with
 * Paperless-ngx.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { readZip } from '../helpers/unzip.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

describe('ZIP download in the built-in archive', () => {
  it('downloads by ids or filter, with unique safe names, and only what the caller may read', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const main = local.ensureDefaultLibrary();
    const secret = h.ctx.repos.libraries.create('Secret', h.ctx.repos.users.byUsername('admin')!.id, {});
    const files = [makePdf([['Stromrechnung eins']]), makePdf([['Stromrechnung zwei']]), makePdf([['Geheim']])];
    const ingest = async (data: Buffer, filename: string, libraryId: number) =>
      (await local.ingest(SYSTEM_SCOPE, { data, filename }, 'api', { skipAnalysis: true, libraryId, created: '2024-03-31' })).documentId!;
    const a = await ingest(files[0], 'rechnung.pdf', main);
    const b = await ingest(files[1], 'rechnung.pdf', main);
    const c = await ingest(files[2], '../geheim.pdf', secret);

    const res = await h.inject({ method: 'GET', url: `/api/documents/download?ids=${a},${b},${c}`, headers: { cookie } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="documents-\d{4}-\d{2}-\d{2}\.zip"$/);
    const entries = readZip(res.rawPayload);
    expect(entries.map((e) => e.name)).toEqual(['rechnung.pdf', `${b}-rechnung.pdf`, '_geheim.pdf']);
    expect(entries.map((e) => sha(e.data))).toEqual(files.map(sha));
    expect(entries[0].modified.getFullYear()).toBe(2024);

    // By the filters of the list (e.g. "Select all" of a search).
    const byFilter = readZip((await h.inject({ method: 'GET', url: `/api/documents/download?library=${main}`, headers: { cookie } })).rawPayload);
    expect(byFilter.map((e) => e.name).sort()).toEqual([`${b}-rechnung.pdf`, 'rechnung.pdf'].sort());

    // A member of the main library only: the other document is left out and named in _errors.txt.
    const memberId = h.ctx.repos.users.create('anna', await hashPassword('anna password 1'), 'member');
    h.ctx.repos.libraries.setMember(main, 'user', memberId, 'viewer');
    const member = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(memberId)!)}`;
    const mine = readZip((await h.inject({ method: 'GET', url: `/api/documents/download?ids=${a},${c}`, headers: { cookie: member } })).rawPayload);
    expect(mine.map((e) => e.name)).toEqual(['rechnung.pdf', '_errors.txt']);
    expect(mine[1].data.toString()).toMatch(new RegExp(`^${c}: `));
    expect(mine[1].data.toString()).not.toContain('Geheim');
    const all = readZip((await h.inject({ method: 'GET', url: '/api/documents/download?q=Rechnung', headers: { cookie: member } })).rawPayload);
    expect(all.map((e) => sha(e.data)).sort()).toEqual([sha(files[0]), sha(files[1])].sort());

    // An API key that may read.
    const key = { 'x-api-key': h.ctx.repos.apiKeys.create(memberId, { name: 'r', scopes: ['read'] }).key };
    expect((await h.app.inject({ method: 'GET', url: `/api/documents/download?ids=${a}`, headers: key })).statusCode).toBe(200);

    // Nothing chosen, too many, nothing found.
    expect((await h.inject({ method: 'GET', url: '/api/documents/download', headers: { cookie } })).statusCode).toBe(400);
    const many = Array.from({ length: 1001 }, (_, i) => i + 1).join(',');
    expect((await h.inject({ method: 'GET', url: `/api/documents/download?ids=${many}`, headers: { cookie } })).json().error).toMatch(/At most 1000/);
    expect((await h.inject({ method: 'GET', url: '/api/documents/download?q=nichtvorhanden', headers: { cookie } })).statusCode).toBe(400);
  });
});

describe('ZIP download with Paperless-ngx', () => {
  it('fetches the files from Paperless-ngx', async () => {
    h = await createHarness();
    h.paperless.addDocument({ id: 4, title: 'Strom' });
    h.paperless.addDocument({ id: 9, title: 'Wasser' });
    const res = await h.inject({ method: 'GET', url: '/api/documents/download?ids=4,9', headers: h.apiKeyHeaders() });
    expect(res.statusCode, res.body).toBe(200);
    const entries = readZip(res.rawPayload);
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.data.length > 0)).toBe(true);
  });
});
