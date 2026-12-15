/**
 * Folder view: the documents as files in readable folders, kept up to date – hardlinks to the
 * stored files (read-only), names from a template or a storage path, duplicates numbered, files
 * of others left alone, all removed when switched off.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { ActivityItem, BulkEditResult, FolderViewPreview, FolderViewStatus, StoragePathInfo } from '../../src/shared/api.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

/** All files below a folder, relative, sorted. */
function tree(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

describe('folder view', () => {
  it('keeps the documents as files in readable folders', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const fv = local.folderView;
    const lib = local.ensureDefaultLibrary();
    const dir = path.join(h.ctx.dataDir, 'folders');
    h.ctx.config.update({ archive: { builtin: { folderView: { enabled: true } } } });
    await fv.rebuild();
    const libName = h.ctx.repos.libraries.get(lib)!.name;

    const add = async (title: string, correspondent: string | undefined, lines: string[]) =>
      (await local.ingest(SYSTEM_SCOPE, { data: makePdf([lines]), filename: `${title}.pdf` }, 'api', { skipAnalysis: true, title, correspondent, created: '2024-03-31' })).documentId!;
    const a = await add('Stromrechnung März', 'Stadtwerke', ['Strom eins']);
    const b = await add('Stromrechnung März', 'Stadtwerke', ['Strom zwei']);
    const c = await add('Kündigung', undefined, ['Kündigung']);
    await fv.idle();
    expect(tree(dir)).toEqual([`${libName}/Stadtwerke/2024/Stromrechnung März (2).pdf`, `${libName}/Stadtwerke/2024/Stromrechnung März.pdf`, `${libName}/none/2024/Kündigung.pdf`].sort());

    // A hardlink to the stored file (same inode, no extra space), read-only.
    const file = path.join(dir, libName, 'Stadtwerke', '2024', 'Stromrechnung März.pdf');
    const sha = (h.ctx.db.prepare("SELECT blob_sha256 FROM lib_document_files WHERE document_id = ? AND kind = 'original'").get(a) as { blob_sha256: string }).blob_sha256;
    expect(fs.statSync(file).ino).toBe(fs.statSync(local.blobs.pathOf(sha)).ino);
    expect(fs.statSync(file).mode & 0o777).toBe(0o444);
    expect(((await h.inject({ method: 'GET', url: '/api/archive/folder-view', headers: { cookie } })).json() as FolderViewStatus)).toMatchObject({ enabled: true, files: 3, copies: 0, problem: null });

    // A new title moves the file; the folder it leaves empty goes.
    await h.inject({ method: 'PATCH', url: `/api/documents/${c}`, headers: { cookie }, payload: { title: 'Kündigung Fitnessstudio', correspondent: 'FitX' } });
    await fv.idle();
    expect(tree(dir)).toContain(`${libName}/FitX/2024/Kündigung Fitnessstudio.pdf`);
    expect(fs.existsSync(path.join(dir, libName, 'none'))).toBe(false);

    // A renamed correspondent renames its folder (the whole view is checked).
    const corr = (h.ctx.db.prepare("SELECT id FROM lib_correspondents WHERE name = 'Stadtwerke'").get() as { id: number }).id;
    await h.inject({ method: 'PATCH', url: `/api/correspondents/${corr}`, headers: { cookie }, payload: { name: 'Stadtwerke München' } });
    await fv.rebuild();
    expect(tree(dir).filter((f) => f.includes('Stadtwerke'))).toEqual([`${libName}/Stadtwerke München/2024/Stromrechnung März (2).pdf`, `${libName}/Stadtwerke München/2024/Stromrechnung März.pdf`]);

    // A storage path with a template of its own.
    const sp = (await h.inject({ method: 'POST', url: '/api/storage-paths', headers: { cookie }, payload: { libraryId: lib, name: 'Steuer', template: 'Steuer/{{ created_year }}/{{ correspondent }} – {{ title }}' } })).json() as StoragePathInfo;
    expect(sp).toMatchObject({ name: 'Steuer', documentCount: 0 });
    await h.inject({ method: 'PATCH', url: `/api/documents/${b}`, headers: { cookie }, payload: { storagePath: sp.id } });
    await fv.idle();
    expect(tree(dir)).toContain('Steuer/2024/Stadtwerke München – Stromrechnung März.pdf');
    // The other one keeps its name (no number any more would move it – names stay put).
    expect(tree(dir)).toContain(`${libName}/Stadtwerke München/2024/Stromrechnung März.pdf`);

    // Trash and back.
    await h.inject({ method: 'DELETE', url: `/api/documents/${a}`, headers: { cookie } });
    await fv.idle();
    expect(tree(dir).some((f) => f.endsWith('/Stromrechnung März.pdf') && f.startsWith(libName))).toBe(false);
    await local.restoreDocument(SYSTEM_SCOPE, a, { actor: 'user' });
    h.ctx.events.emit({ type: 'document.restored', id: a, libraryId: lib });
    await fv.idle();
    expect(tree(dir)).toContain(`${libName}/Stadtwerke München/2024/Stromrechnung März.pdf`);

    // Files of others in the folder are never touched; a new template moves everything else.
    fs.writeFileSync(path.join(dir, 'notiz.txt'), 'meins');
    h.ctx.config.update({ archive: { builtin: { folderView: { template: '{{ created_year }}/{{ title }}' } } } });
    await fv.rebuild();
    expect(tree(dir)).toEqual(['2024/Kündigung Fitnessstudio.pdf', '2024/Stromrechnung März.pdf', 'Steuer/2024/Stadtwerke München – Stromrechnung März.pdf', 'notiz.txt']);

    // The preview shows a template before it is saved.
    const preview = (await h.inject({ method: 'POST', url: '/api/archive/folder-view/preview', headers: { cookie }, payload: { template: '{{ correspondent }}/{{ title }}' } })).json() as FolderViewPreview;
    expect(preview.problem).toBeNull();
    expect(preview.examples.map((e) => e.path)).toContain('FitX/Kündigung Fitnessstudio.pdf');

    // Switched off: what the view put there goes, the rest stays.
    h.ctx.config.update({ archive: { builtin: { folderView: { enabled: false } } } });
    await fv.rebuild();
    expect(tree(dir)).toEqual(['notiz.txt']);
    expect(fs.existsSync(local.blobs.pathOf(sha))).toBe(true);
  });

  it('refuses a folder inside a watch folder, and copies onto another file system', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const scans = makeTempDir();
    h.ctx.config.update({ archive: { builtin: { consumeDir: scans, folderView: { enabled: true, dir: path.join(scans, 'archiv') } } } });
    const status = await local.folderView.rebuild();
    expect(status.problem).toMatch(/inside the watch folder/);
    expect(fs.existsSync(path.join(scans, 'archiv'))).toBe(false);
    const preview = (await h.inject({ method: 'POST', url: '/api/archive/folder-view/preview', headers: { cookie }, payload: { template: '{{ title }}', dir: h.ctx.dataDir } })).json() as FolderViewPreview;
    expect(preview.problem).toMatch(/data directory/);
    // Saving such a folder is refused.
    const save = await h.inject({ method: 'PUT', url: '/api/settings', headers: { cookie }, payload: { config: { archive: { builtin: { folderView: { enabled: true, dir: h.ctx.dataDir } } } } } });
    expect(save.statusCode).toBe(400);
    expect(save.json().error).toMatch(/^Folder view: /);
  });

  it('lets owners manage the storage paths of their library, and only for it', async () => {
    h = await createHarness({ archive: 'builtin' });
    const admin = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const main = local.ensureDefaultLibrary();
    const other = h.ctx.repos.libraries.create('Andere', h.ctx.repos.users.byUsername('admin')!.id, {});
    const memberId = h.ctx.repos.users.create('ed', await hashPassword('ed password 1'), 'member');
    h.ctx.repos.libraries.setMember(main, 'user', memberId, 'editor');
    const editor = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(memberId)!)}`;
    expect((await h.inject({ method: 'POST', url: '/api/storage-paths', headers: { cookie: editor }, payload: { libraryId: main, name: 'X' } })).statusCode).toBe(403);
    h.ctx.repos.libraries.setMember(main, 'user', memberId, 'owner');
    const ownerCookie = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(memberId)!)}`;
    const sp = (await h.inject({ method: 'POST', url: '/api/storage-paths', headers: { cookie: ownerCookie }, payload: { libraryId: main, name: 'Verträge' } })).json() as StoragePathInfo;
    expect(sp.id).toBeGreaterThan(0);
    expect((await h.inject({ method: 'POST', url: '/api/storage-paths', headers: { cookie: ownerCookie }, payload: { libraryId: main, name: 'verträge' } })).statusCode).toBe(409);
    const foreign = (await h.inject({ method: 'POST', url: '/api/storage-paths', headers: { cookie: admin }, payload: { libraryId: other, name: 'Fremd' } })).json() as StoragePathInfo;
    expect(((await h.inject({ method: 'GET', url: '/api/storage-paths', headers: { cookie: ownerCookie } })).json() as StoragePathInfo[]).map((s) => s.name)).toEqual(['Verträge']);
    // A storage path of another library cannot be set on a document.
    const doc = (await local.ingest(SYSTEM_SCOPE, { data: makePdf([['Vertrag']]), filename: 'v.pdf' }, 'api', { skipAnalysis: true, libraryId: main })).documentId!;
    expect((await h.inject({ method: 'PATCH', url: `/api/documents/${doc}`, headers: { cookie: admin }, payload: { storagePath: foreign.id } })).statusCode).toBe(400);
    expect((await h.inject({ method: 'PATCH', url: `/api/documents/${doc}`, headers: { cookie: ownerCookie }, payload: { storagePath: sp.id } })).statusCode).toBe(200);
    // Moved to another library, the document leaves its storage path behind.
    await h.inject({ method: 'PATCH', url: `/api/documents/${doc}`, headers: { cookie: admin }, payload: { libraryId: other } });
    expect((h.ctx.db.prepare('SELECT storage_path_id FROM lib_documents WHERE id = ?').get(doc) as { storage_path_id: number | null }).storage_path_id).toBeNull();
  });

  it('sets the storage path of several documents at once, and undoes it (#1122)', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    const main = local.ensureDefaultLibrary();
    const other = h.ctx.repos.libraries.create('Andere', h.ctx.repos.users.byUsername('admin')!.id, {});
    const sp = (await h.inject({ method: 'POST', url: '/api/storage-paths', headers: { cookie }, payload: { libraryId: main, name: 'Steuer' } })).json() as StoragePathInfo;
    const add = async (title: string, libraryId: number) =>
      (await local.ingest(SYSTEM_SCOPE, { data: makePdf([[title]]), filename: `${title}.pdf` }, 'api', { skipAnalysis: true, title, libraryId })).documentId!;
    const a = await add('Steuerbescheid', main);
    const b = await add('Lohnsteuer', main);
    const c = await add('Vereinsbeitrag', other);
    const pathOf = (id: number) => (h.ctx.db.prepare('SELECT storage_path_id FROM lib_documents WHERE id = ?').get(id) as { storage_path_id: number | null }).storage_path_id;
    const bulk = (payload: object) => h.inject({ method: 'POST', url: '/api/documents/bulk', headers: { cookie }, payload });

    // The documents of the storage path's library get it; the one of another library is listed as failed.
    const res = (await bulk({ ids: [a, b, c], action: 'edit', edit: { storagePath: sp.id } })).json() as BulkEditResult;
    expect(res).toMatchObject({ ok: 2, failed: [{ id: c, error: expect.stringMatching(/another library/) }] });
    expect(res.ref).toMatch(/^bulk:/);
    expect([pathOf(a), pathOf(b), pathOf(c)]).toEqual([sp.id, sp.id, null]);
    // One reference for the whole bulk edit.
    const refs = h.ctx.db.prepare(`SELECT DISTINCT ref FROM lib_document_events WHERE document_id IN (?, ?) AND changes LIKE '%"storage_path"%'`).all(a, b) as { ref: string }[];
    expect(refs).toEqual([{ ref: res.ref }]);

    // The change log names the storage path, and the change can be undone.
    const activity = (await h.inject({ method: 'GET', url: `/api/documents/${a}/activity`, headers: { cookie } })).json() as ActivityItem[];
    const change = activity.find((x) => x.kind === 'change' && x.details?.some((d) => d.field === 'Storage path'))!;
    expect(change.details).toEqual([{ field: 'Storage path', before: null, after: 'Steuer' }]);
    expect(change.undo).toEqual({ kind: 'event', id: expect.any(Number) });
    const undo = await h.inject({ method: 'POST', url: `/api/documents/${a}/events/${change.undo!.id}/undo`, headers: { cookie }, payload: {} });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(pathOf(a)).toBeNull();

    // null takes it away; an invalid id is refused before anything changes.
    expect(((await bulk({ ids: [b], action: 'edit', edit: { storagePath: null } })).json() as BulkEditResult).ok).toBe(1);
    expect(pathOf(b)).toBeNull();
    expect((await bulk({ ids: [b], action: 'edit', edit: { storagePath: 0 } })).statusCode).toBe(400);

    // Undoing a move to another library brings the storage path back with it.
    await bulk({ ids: [b], action: 'edit', edit: { storagePath: sp.id } });
    await bulk({ ids: [b], action: 'edit', edit: { libraryId: other } });
    expect(pathOf(b)).toBeNull();
    const moved = ((await h.inject({ method: 'GET', url: `/api/documents/${b}/activity`, headers: { cookie } })).json() as ActivityItem[]).find((x) => x.kind === 'moved')!;
    expect(moved.details).toContainEqual({ field: 'Storage path', before: 'Steuer', after: null });
    expect((await h.inject({ method: 'POST', url: `/api/documents/${b}/events/${moved.undo!.id}/undo`, headers: { cookie }, payload: {} })).statusCode).toBe(200);
    expect(pathOf(b)).toBe(sp.id);

    // Moved together with a storage path of the new library, the document keeps that one.
    const theirs = (await h.inject({ method: 'POST', url: '/api/storage-paths', headers: { cookie }, payload: { libraryId: other, name: 'Verein' } })).json() as StoragePathInfo;
    expect(((await bulk({ ids: [a], action: 'edit', edit: { libraryId: other, storagePath: theirs.id } })).json() as BulkEditResult).ok).toBe(1);
    expect(pathOf(a)).toBe(theirs.id);
    // A storage path of the old library with the move is refused.
    expect(((await bulk({ ids: [b], action: 'edit', edit: { libraryId: other, storagePath: sp.id } })).json() as BulkEditResult).failed).toHaveLength(1);
    expect(pathOf(b)).toBe(sp.id);
  });
});
