/**
 * Boundaries of library roles and API key scopes that a security report found (Qedix, December
 * 2026): readers must not create labels by editing a document, a key without the "metadata" scope
 * must not create them either, a stored mail password or sign-in is only used for its own server,
 * readers must not hide calendar dates of others, and the event stream only tells about documents
 * the caller may read.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

async function setup() {
  h = await createHarness({ archive: 'builtin' });
  const admin = await h.login();
  const local = h.ctx.archive() as LocalBackend;
  const lib = local.ensureDefaultLibrary();
  const id = (await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Rechnung Stadtwerke']]), filename: 'r.pdf' }, 'api', { skipAnalysis: true })).documentId!;
  const member = async (name: string, role: 'viewer' | 'editor', library = lib) => {
    const uid = h.ctx.repos.users.create(name, await hashPassword(`${name} password 1`), 'member');
    h.ctx.repos.libraries.setMember(library, 'user', uid, role);
    return { uid, cookie: `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(uid)!)}` };
  };
  /** Whether these labels exist in the library now. */
  const exists = async (kind: 'tag' | 'correspondent' | 'documentType', name: string) => {
    const meta = h.ctx.metadata(lib);
    await meta.snapshot(true);
    if (kind === 'tag') return (await meta.resolveTags([name], false)).missing.length === 0;
    if (kind === 'correspondent') return (await meta.resolveCorrespondent(name, false)).id != null;
    return (await meta.resolveDocumentType(name, false)).id != null;
  };
  return { admin, local, lib, id, member, exists };
}

describe('labels created by editing a document', () => {
  it('are refused for readers before anything is created', async () => {
    const { id, member, exists } = await setup();
    const { cookie } = await member('vera', 'viewer');

    const patch = await h.inject({
      method: 'PATCH',
      url: `/api/documents/${id}`,
      headers: { cookie },
      payload: { tags: ['ViewerTag'], correspondent: 'Viewer Corp', documentType: 'Viewer Type' },
    });
    expect(patch.statusCode).toBe(403);
    const apply = await h.inject({ method: 'POST', url: `/api/documents/${id}/apply`, headers: { cookie }, payload: { tags: ['ApplyTag'], correspondent: 'Apply Corp' } });
    expect(apply.statusCode).toBe(403);
    const bulk = await h.inject({
      method: 'POST',
      url: '/api/documents/bulk',
      headers: { cookie },
      payload: { ids: [id], action: 'edit', edit: { addTags: ['BulkTag'], correspondent: 'Bulk Corp', documentType: 'Bulk Type' } },
    });
    expect(bulk.json()).toMatchObject({ ok: 0, failed: [expect.objectContaining({ id })] });

    for (const [kind, name] of [
      ['tag', 'ViewerTag'],
      ['correspondent', 'Viewer Corp'],
      ['documentType', 'Viewer Type'],
      ['tag', 'ApplyTag'],
      ['correspondent', 'Apply Corp'],
      ['tag', 'BulkTag'],
      ['correspondent', 'Bulk Corp'],
      ['documentType', 'Bulk Type'],
    ] as const) {
      expect(await exists(kind, name), `${kind} ${name}`).toBe(false);
    }
  });

  it('need the "metadata" scope for an API key, while editors in the app create them as before', async () => {
    const { id, member, exists } = await setup();
    const { uid, cookie } = await member('ed', 'editor');
    const key = { 'x-api-key': h.ctx.repos.apiKeys.create(uid, { name: 'w', scopes: ['read', 'write'] }).key };
    // An existing tag the key may assign.
    expect((await h.inject({ method: 'PATCH', url: `/api/documents/${id}`, headers: { cookie }, payload: { tags: ['Rechnung'] } })).statusCode).toBe(200);

    const refused = await h.inject({ method: 'PATCH', url: `/api/documents/${id}`, headers: key, payload: { tags: ['Rechnung', 'KeyTag'], correspondent: 'Key Corp' } });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toMatch(/metadata/);
    expect(await exists('tag', 'KeyTag')).toBe(false);
    expect(await exists('correspondent', 'Key Corp')).toBe(false);
    const bulk = await h.inject({ method: 'POST', url: '/api/documents/bulk', headers: key, payload: { ids: [id], action: 'edit', edit: { addTags: ['KeyBulkTag'] } } });
    expect(bulk.json()).toMatchObject({ ok: 0 });
    expect(await exists('tag', 'KeyBulkTag')).toBe(false);

    // Existing labels only: fine with "write".
    expect((await h.inject({ method: 'PATCH', url: `/api/documents/${id}`, headers: key, payload: { tags: ['Rechnung'], title: 'Strom' } })).statusCode).toBe(200);
    // With "metadata" the key may create them.
    const full = { 'x-api-key': h.ctx.repos.apiKeys.create(uid, { name: 'm', scopes: ['read', 'write', 'metadata'] }).key };
    expect((await h.inject({ method: 'PATCH', url: `/api/documents/${id}`, headers: full, payload: { tags: ['KeyTag'] } })).statusCode).toBe(200);
    expect(await exists('tag', 'KeyTag')).toBe(true);
  });
});

describe('the stored mail password or sign-in', () => {
  it('is only used to test its own server, and only in a session', async () => {
    const { admin, local, lib } = await setup();
    const created = await h.inject({
      method: 'POST',
      url: `/api/libraries/${lib}/intake/mail`,
      headers: { cookie: admin },
      payload: { name: 'Post', host: 'imap.example.org', port: 993, security: 'tls', username: 'post@example.org', password: 'secret-imap-pw', enabled: false },
    });
    expect(created.statusCode, created.body).toBe(200);
    const accountId = created.json().id as number;
    const test = vi.spyOn(local.mail, 'test').mockResolvedValue(['INBOX']);
    const run = (payload: Record<string, unknown>, headers: Record<string, string> = { cookie: admin }) =>
      h.inject({ method: 'POST', url: '/api/intake/mail/test', headers, payload: { name: 'Post', username: 'post@example.org', auth: 'password', ...payload } });

    // Its own server: the stored password is used.
    expect((await run({ accountId, host: 'imap.example.org', port: 993, security: 'tls' })).statusCode).toBe(200);
    expect(test).toHaveBeenLastCalledWith(expect.objectContaining({ host: 'imap.example.org', password: 'secret-imap-pw' }));

    // Another server, another port, or no encryption: not with the stored password.
    test.mockClear();
    for (const other of [
      { host: 'attacker.example', port: 993, security: 'tls' },
      { host: 'imap.example.org', port: 1143, security: 'tls' },
      { host: 'imap.example.org', port: 993, security: 'none' },
    ]) {
      const res = await run({ accountId, ...other });
      expect(res.statusCode, JSON.stringify(other)).toBe(400);
      expect(res.json().error).toMatch(/password/i);
    }
    expect(test).not.toHaveBeenCalled();
    // With a password typed in, any server can be tested.
    expect((await run({ accountId, host: 'other.example', port: 993, security: 'tls', password: 'typed' })).statusCode).toBe(200);
    expect(test).toHaveBeenLastCalledWith(expect.objectContaining({ host: 'other.example', password: 'typed' }));

    // Only from the app (a session), not with an API key.
    const key = { 'x-api-key': h.ctx.repos.apiKeys.create(h.ctx.repos.users.byUsername('admin')!.id, { name: 'a', scopes: ['read', 'write', 'admin'] }).key };
    expect((await run({ accountId, host: 'imap.example.org', port: 993, security: 'tls' }, key)).statusCode).toBe(403);

    // Saving the account with another server keeps the password only when it is typed in again.
    const update = (payload: Record<string, unknown>) =>
      h.inject({ method: 'PUT', url: `/api/intake/mail/${accountId}`, headers: { cookie: admin }, payload: { name: 'Post', username: 'post@example.org', enabled: false, ...payload } });
    const moved = await update({ host: 'attacker.example', port: 993, security: 'tls' });
    expect(moved.statusCode).toBe(400);
    expect(moved.json().error).toMatch(/password/i);
    expect((await update({ host: 'imap.example.org', port: 993, security: 'tls' })).statusCode).toBe(200);
    expect((await update({ host: 'imap2.example.org', port: 993, security: 'tls', password: 'new-pw' })).statusCode).toBe(200);
  });
});

describe('calendar dates', () => {
  it('are hidden and shown again by editors, not by readers', async () => {
    const { id, member } = await setup();
    h.ctx.repos.calendar.replaceForDocument(id, 'Rechnung', [{ date: '2027-01-15', time: null, kind: 'due', title: 'Zahlung fällig' }]);
    const [event] = h.ctx.repos.calendar.list({ dismissed: true, libraryIds: null });
    const viewer = (await member('vera', 'viewer')).cookie;
    const editor = (await member('ed', 'editor')).cookie;
    expect((await h.inject({ method: 'POST', url: `/api/calendar/${event.id}/dismiss`, headers: { cookie: viewer } })).statusCode).toBe(403);
    expect(h.ctx.repos.calendar.get(event.id)?.dismissed_at).toBeFalsy();
    expect((await h.inject({ method: 'POST', url: `/api/calendar/${event.id}/dismiss`, headers: { cookie: editor } })).statusCode).toBe(200);
    expect((await h.inject({ method: 'POST', url: `/api/calendar/${event.id}/restore`, headers: { cookie: viewer } })).statusCode).toBe(403);
  });
});

describe('the event stream', () => {
  it('tells only about the processing of documents the caller may read', async () => {
    const { local, lib, id, member } = await setup();
    const other = h.ctx.repos.libraries.create('Privat', h.ctx.repos.users.byUsername('admin')!.id, {});
    const secret = (await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Privat']]), filename: 'p.pdf' }, 'api', { skipAnalysis: true, libraryId: other })).documentId!;
    expect(h.ctx.repos.libraries.get(other)).toBeTruthy();
    const { cookie } = await member('vera', 'viewer', lib);

    await h.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = h.app.server.address() as AddressInfo;
    const received: string[] = [];
    const req = http.get({ host: '127.0.0.1', port, path: '/api/events', headers: { cookie, 'x-requested-with': 'Paperless-AI' } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => received.push(chunk));
    });
    try {
      await vi.waitFor(() => expect(received.join('')).toMatch(/./), { timeout: 5000 }).catch(() => undefined);
      h.engine.emit('job', secret, 'processed');
      h.engine.emit('job', id, 'processed');
      await vi.waitFor(() => expect(received.join('')).toContain(`"documentId":${id}`), { timeout: 5000 });
      expect(received.join('')).not.toContain(`"documentId":${secret}`);
    } finally {
      req.destroy();
    }
  });
});
