/**
 * Notes on documents: editors add, readers read, authors and owners delete; searchable; the same
 * notes in the Paperless-ngx compatible API; notes of an earlier migration taken over.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, TEST_PASSWORD, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { DocumentDetail, DocumentListResponse, DocumentNote } from '../../src/shared/api.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

describe('notes', () => {
  it('lets editors add notes, readers read them, authors and owners delete them', async () => {
    h = await createHarness({ archive: 'builtin' });
    const admin = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const lib = local.ensureDefaultLibrary();
    const id = (await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Rechnung Stadtwerke']]), filename: 'r.pdf' }, 'api', { skipAnalysis: true })).documentId!;
    const session = async (name: string, role: 'viewer' | 'editor') => {
      const uid = h.ctx.repos.users.create(name, await hashPassword(`${name} password 1`), 'member');
      h.ctx.repos.libraries.setMember(lib, 'user', uid, role);
      return `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(uid)!)}`;
    };
    const editor = await session('ed', 'editor');
    const other = await session('olli', 'editor');
    const viewer = await session('vera', 'viewer');

    const added = await h.inject({ method: 'POST', url: `/api/documents/${id}/notes`, headers: { cookie: editor }, payload: { text: 'Bezahlt am 2. April per Überweisung' } });
    expect(added.statusCode, added.body).toBe(200);
    const [note] = added.json() as DocumentNote[];
    expect(note).toMatchObject({ text: 'Bezahlt am 2. April per Überweisung', author: 'ed', canDelete: true });

    // Readers see it, may not write or delete.
    const seen = (await h.inject({ method: 'GET', url: `/api/documents/${id}/notes`, headers: { cookie: viewer } })).json() as DocumentNote[];
    expect(seen).toEqual([expect.objectContaining({ id: note.id, canDelete: false })]);
    expect((await h.inject({ method: 'POST', url: `/api/documents/${id}/notes`, headers: { cookie: viewer }, payload: { text: 'x' } })).statusCode).toBe(403);
    // Another editor cannot delete it, the administrator (owner) can.
    expect((await h.inject({ method: 'DELETE', url: `/api/documents/${id}/notes/${note.id}`, headers: { cookie: other } })).statusCode).toBe(403);

    // Searchable, and counted on the document.
    const found = (await h.inject({ method: 'GET', url: '/api/documents?q=Überweisung', headers: { cookie: admin } })).json() as DocumentListResponse;
    expect(found.results.map((r) => r.id)).toEqual([id]);
    expect(((await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie: admin } })).json() as DocumentDetail).note_count).toBe(1);

    expect((await h.inject({ method: 'DELETE', url: `/api/documents/${id}/notes/${note.id}`, headers: { cookie: admin } })).statusCode).toBe(200);
    expect((await h.inject({ method: 'GET', url: `/api/documents/${id}/notes`, headers: { cookie: admin } })).json()).toEqual([]);
    expect(((await h.inject({ method: 'GET', url: '/api/documents?q=Überweisung', headers: { cookie: admin } })).json() as DocumentListResponse).results).toEqual([]);
  });

  it('works in the Paperless-ngx compatible API', async () => {
    h = await createHarness({ archive: 'builtin' });
    await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const id = (await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Vertrag']]), filename: 'v.pdf' }, 'api', { skipAnalysis: true })).documentId!;
    const token = (await h.inject({ method: 'POST', url: '/ngx/api/token/', payload: { username: 'admin', password: TEST_PASSWORD } })).json().token as string;
    const auth = { authorization: `Token ${token}` };
    expect((await h.inject({ method: 'GET', url: '/ngx/api/ui_settings/', headers: auth })).json().settings.notes_enabled).toBe(true);
    const list = await h.inject({ method: 'POST', url: `/ngx/api/documents/${id}/notes/`, headers: auth, payload: { note: 'Kündigungsfrist 3 Monate' } });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual([expect.objectContaining({ note: 'Kündigungsfrist 3 Monate', document: id, user: expect.objectContaining({ username: 'admin' }) })]);
    expect((await h.inject({ method: 'GET', url: `/ngx/api/documents/${id}/`, headers: auth })).json().notes).toHaveLength(1);
    const noteId = list.json()[0].id as number;
    expect((await h.inject({ method: 'DELETE', url: `/ngx/api/documents/${id}/notes/?id=${noteId}`, headers: auth })).json()).toEqual([]);
  });

  it('takes over the notes an earlier migration kept in data/migration/notes.json', async () => {
    h = await createHarness({ archive: 'builtin' });
    await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const id = (await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Alt']]), filename: 'a.pdf' }, 'api', { skipAnalysis: true })).documentId!;
    fs.mkdirSync(path.join(h.ctx.dataDir, 'migration'), { recursive: true });
    fs.writeFileSync(path.join(h.ctx.dataDir, 'migration', 'notes.json'), JSON.stringify([{ documentId: id, notes: [{ id: 1, note: 'Aus Paperless-ngx', created: '2024-04-02T10:00:00Z', user: { id: 3, username: 'admin' } }] }]));
    h.ctx.repos.kv.delete('archive.notes_json_imported');
    (local as unknown as { importKeptNotes(): void }).importKeptNotes();
    expect(local.notes(SYSTEM_SCOPE, id)).toEqual([expect.objectContaining({ text: 'Aus Paperless-ngx', author: 'admin', createdAt: Date.parse('2024-04-02T10:00:00Z') })]);
    // Only once.
    (local as unknown as { importKeptNotes(): void }).importKeptNotes();
    expect(local.notes(SYSTEM_SCOPE, id)).toHaveLength(1);
  });
});
