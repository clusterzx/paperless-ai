/**
 * Share links (built-in archive): a secret, public address for one document, so people without an
 * account can open it – optionally ending on a date, revocable at any time. Editors of the library
 * create and revoke them; the address works only while the document and its library exist (not in
 * the trash) and share links are allowed (Settings → Archive).
 */
import { randomBytes } from 'node:crypto';
import type { LocalBackend } from './backend.js';
import { canEdit, readableLibraries, type AccessScope } from '../access/scope.js';
import { ArchiveError, notFound } from '../backend/types.js';

export interface ShareLinkRow {
  id: number;
  slug: string;
  document_id: number;
  created_by: number | null;
  created_at: number;
  expires_at: number | null;
  file_version: 'archive' | 'original';
  downloads: number;
  last_access_at: number | null;
  /** The name of the creator (joined). */
  creator: string | null;
}

/** The longest a link may be valid when it ends at all (ten years). */
const MAX_LIFETIME_MS = 10 * 366 * 86_400_000;

export class ShareLinks {
  constructor(private readonly backend: LocalBackend) {}

  private get db() {
    return this.backend.ctx.db;
  }

  get enabled(): boolean {
    return this.backend.ctx.cfg.archive.builtin.shareLinks;
  }

  private select(where: string, ...args: unknown[]): ShareLinkRow[] {
    return this.db
      .prepare(
        `SELECT s.*, COALESCE(NULLIF(u.display_name, ''), u.username) AS creator FROM lib_share_links s LEFT JOIN users u ON u.id = s.created_by WHERE ${where} ORDER BY s.id DESC`,
      )
      .all(...args) as ShareLinkRow[];
  }

  /** The links of a document (editors of its library). */
  list(scope: AccessScope, documentId: number): ShareLinkRow[] {
    this.backend.editableRow(scope, documentId);
    return this.select('s.document_id = ?', documentId);
  }

  /** The links of all documents the caller may change (optionally of one document). */
  listAll(scope: AccessScope, documentId?: number): ShareLinkRow[] {
    const libs = readableLibraries(scope);
    const rows = this.select(
      `s.document_id IN (SELECT id FROM lib_documents WHERE deleted_at IS NULL${documentId ? ' AND id = ?' : ''}${libs ? ` AND library_id IN (${libs.map(() => '?').join(',') || 'NULL'})` : ''})`,
      ...(documentId ? [documentId] : []),
      ...(libs ?? []),
    );
    return rows.filter((r) => canEdit(scope, this.backend.row(r.document_id)?.library_id ?? -1));
  }

  get(scope: AccessScope, id: number): ShareLinkRow {
    const row = this.select('s.id = ?', id)[0];
    const doc = row ? this.backend.row(row.document_id) : undefined;
    if (!row || !doc || !canEdit(scope, doc.library_id)) throw notFound('Share link');
    return row;
  }

  create(
    scope: AccessScope,
    documentId: number,
    opts: { expiresAt?: number | null; fileVersion?: 'archive' | 'original' },
  ): ShareLinkRow {
    if (!this.enabled) throw new ArchiveError('Share links are switched off (Settings → Archive)', 403, 'share_links_off');
    const doc = this.backend.editableRow(scope, documentId);
    const expiresAt = opts.expiresAt ?? null;
    if (expiresAt !== null && (expiresAt <= Date.now() || expiresAt > Date.now() + MAX_LIFETIME_MS))
      throw new ArchiveError('The end of the link must lie in the future (at most ten years)', 400, 'bad_expiry');
    const p = scope.principal;
    const id = Number(
      this.db
        .prepare(
          'INSERT INTO lib_share_links (slug, document_id, created_by, created_at, expires_at, file_version) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          randomBytes(32).toString('base64url'),
          doc.id,
          p?.kind === 'user' ? p.userId : null,
          Date.now(),
          expiresAt,
          opts.fileVersion ?? 'archive',
        ).lastInsertRowid,
    );
    return this.select('s.id = ?', id)[0];
  }

  remove(scope: AccessScope, id: number): ShareLinkRow {
    const row = this.get(scope, id);
    this.db.prepare('DELETE FROM lib_share_links WHERE id = ?').run(row.id);
    return row;
  }

  /**
   * The link behind a public address, while it works: not ended, the document not in the trash, its
   * library not deleted, share links allowed. Null otherwise (the caller learns nothing more).
   */
  resolve(slug: string): { link: ShareLinkRow; libraryId: number } | null {
    if (!this.enabled || !/^[A-Za-z0-9_-]{20,100}$/.test(slug)) return null;
    const link = this.select('s.slug = ?', slug)[0];
    if (!link || (link.expires_at !== null && link.expires_at <= Date.now())) return null;
    const doc = this.backend.row(link.document_id);
    if (!doc) return null;
    const lib = this.backend.ctx.repos.libraries.get(doc.library_id);
    if (!lib || lib.deleted_at) return null;
    return { link, libraryId: doc.library_id };
  }

  /** Count an opened link. */
  opened(id: number): void {
    this.db.prepare('UPDATE lib_share_links SET downloads = downloads + 1, last_access_at = ? WHERE id = ?').run(Date.now(), id);
  }

  /** Whether the scope may change share links of this document (for the user interface). */
  mayShare(scope: AccessScope, documentId: number): boolean {
    const doc = this.backend.row(documentId);
    return Boolean(doc && canEdit(scope, doc.library_id));
  }
}
