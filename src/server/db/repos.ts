import type { Db } from './database.js';
import { OcrRepo } from './ocrRepo.js';
import { inLibraries, libsCond } from './scoped.js';
import { WorkflowRepo } from '../workflows/storage.js';
import { PromptsRepo } from './promptsRepo.js';
import { CalendarRepo } from './calendarRepo.js';
import { ApiKeysRepo, AuditRepo, CalendarFeedsRepo, GroupsRepo, LibrariesRepo, NotificationsRepo, SavedViewsRepo } from './accessRepo.js';
import type { DocumentSnapshot, HistoryItem, HistoryQuery, UsageStats } from '../../shared/api.js';

/**
 * The processing state belongs to a document in the trash of the built-in archive. Such documents
 * do not count in the statistics and problem lists (the dashboard compares them with the documents
 * in the archive), but their state stays for a restore. Always false in companion mode.
 */
const IN_TRASH = 'EXISTS (SELECT 1 FROM lib_documents t WHERE t.id = documents.id AND t.deleted_at IS NOT NULL)';

// ---------------------------------------------------------------- users

/** Style of the interface (#1116). */
export type UiContrast = 'standard' | 'high';

export interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  token_version: number;
  created_at: number;
  updated_at: number;
  totp_secret: string | null;
  totp_enabled_at: number | null;
  totp_last_step: number | null;
  /** Single sign-on identity; an empty password_hash means the account can only sign in with it. */
  oidc_issuer: string | null;
  oidc_subject: string | null;
  role: 'admin' | 'member';
  display_name: string | null;
  email: string | null;
  disabled_at: number | null;
  /** Library of uploads without a chosen one (built-in archive); null = the oldest one they can add to. */
  default_library_id: number | null;
  /** Style of the interface (#1116): 'standard' or 'high' (bold & high contrast); null = as the system asks. */
  ui_contrast: UiContrast | null;
}

/** A user as listed in the user management (no secrets). */
export interface UserListRow {
  id: number;
  username: string;
  role: 'admin' | 'member';
  display_name: string | null;
  email: string | null;
  disabled_at: number | null;
  created_at: number;
  sso: boolean;
  password: boolean;
  two_factor: boolean;
  /** SHA-256 of the profile picture (null: none). */
  avatar_sha256: string | null;
}

export interface RecoveryCodeRow {
  id: number;
  code_hash: string;
}

export class UsersRepo {
  constructor(private readonly db: Db) {}

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
  }

  list(): UserListRow[] {
    const rows = this.db
      .prepare(
        `SELECT id, username, role, display_name, email, disabled_at, created_at,
                oidc_subject IS NOT NULL AS sso, password_hash != '' AS password, totp_enabled_at IS NOT NULL AS two_factor,
                (SELECT sha256 FROM user_avatars a WHERE a.user_id = users.id) AS avatar_sha256
         FROM users ORDER BY username COLLATE NOCASE`,
      )
      .all() as (Omit<UserListRow, 'sso' | 'password' | 'two_factor'> & { sso: number; password: number; two_factor: number })[];
    return rows.map((r) => ({ ...r, sso: Boolean(r.sso), password: Boolean(r.password), two_factor: Boolean(r.two_factor) }));
  }

  countAdmins(): number {
    return (this.db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND disabled_at IS NULL").get() as { c: number }).c;
  }

  /** A new role takes effect at once; open sessions keep working (the role is read on every request). */
  setRole(id: number, role: 'admin' | 'member'): void {
    this.db.prepare('UPDATE users SET role = ?, updated_at = ? WHERE id = ?').run(role, Date.now(), id);
  }

  /** Disabled accounts cannot sign in; their sessions end. */
  setDisabled(id: number, disabled: boolean): void {
    this.db
      .prepare('UPDATE users SET disabled_at = ?, token_version = token_version + 1, updated_at = ? WHERE id = ?')
      .run(disabled ? Date.now() : null, Date.now(), id);
  }

  setProfile(id: number, profile: { displayName?: string | null; email?: string | null }): void {
    const u = this.byId(id);
    if (!u) return;
    this.db
      .prepare('UPDATE users SET display_name = ?, email = ?, updated_at = ? WHERE id = ?')
      .run(profile.displayName !== undefined ? profile.displayName : u.display_name, profile.email !== undefined ? profile.email : u.email, Date.now(), id);
  }

  setContrast(id: number, contrast: UiContrast | null): void {
    this.db.prepare('UPDATE users SET ui_contrast = ?, updated_at = ? WHERE id = ?').run(contrast, Date.now(), id);
  }

  setDefaultLibrary(id: number, libraryId: number | null): void {
    this.db.prepare('UPDATE users SET default_library_id = ?, updated_at = ? WHERE id = ?').run(libraryId, Date.now(), id);
  }

  byUsername(username: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined;
  }

  byId(id: number): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
  }

  /**
   * The id for a new account: never one an account had before. SQLite would hand out the id of the
   * last account again after it was deleted – and everything still bound to that id (a session of
   * the deleted account, entries without a foreign key) would belong to the new one.
   */
  private nextId(): number {
    const max = (this.db.prepare('SELECT MAX(id) AS m FROM users').get() as { m: number | null }).m ?? 0;
    const row = this.db.prepare("SELECT value FROM kv WHERE key = 'users.lastId'").get() as { value: string } | undefined;
    const id = Math.max(max, Number(row?.value) || 0) + 1;
    this.db.prepare("INSERT INTO kv (key, value) VALUES ('users.lastId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(id));
    return id;
  }

  create(username: string, passwordHash: string, role: 'admin' | 'member' = 'member'): number {
    const now = Date.now();
    return this.db.transaction(() => {
      const id = this.nextId();
      this.db.prepare('INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, username, passwordHash, role, now, now);
      return id;
    })();
  }

  /** Changing the password also invalidates all existing sessions of that user. */
  updatePassword(id: number, passwordHash: string): void {
    this.db
      .prepare('UPDATE users SET password_hash = ?, token_version = token_version + 1, updated_at = ? WHERE id = ?')
      .run(passwordHash, Date.now(), id);
  }

  rename(id: number, username: string): void {
    this.db.prepare('UPDATE users SET username = ?, updated_at = ? WHERE id = ?').run(username, Date.now(), id);
  }

  delete(id: number): void {
    this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }

  // ---------------------------------------------------------------- profile picture

  avatar(id: number): { image: Buffer; sha256: string; updated_at: number } | undefined {
    return this.db.prepare('SELECT image, sha256, updated_at FROM user_avatars WHERE user_id = ?').get(id) as { image: Buffer; sha256: string; updated_at: number } | undefined;
  }

  avatarSha256(id: number): string | null {
    return (this.db.prepare('SELECT sha256 FROM user_avatars WHERE user_id = ?').get(id) as { sha256: string } | undefined)?.sha256 ?? null;
  }

  setAvatar(id: number, image: Buffer, sha256: string): void {
    this.db
      .prepare('INSERT INTO user_avatars (user_id, image, sha256, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET image = excluded.image, sha256 = excluded.sha256, updated_at = excluded.updated_at')
      .run(id, image, sha256, Date.now());
  }

  deleteAvatar(id: number): boolean {
    return this.db.prepare('DELETE FROM user_avatars WHERE user_id = ?').run(id).changes > 0;
  }

  // ---------------------------------------------------------------- single sign-on

  byOidc(issuer: string, subject: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE oidc_issuer = ? AND oidc_subject = ?').get(issuer, subject) as UserRow | undefined;
  }

  /** An account that signs in only with single sign-on (no password). */
  createOidc(username: string, issuer: string, subject: string, role: 'admin' | 'member' = 'member'): number {
    const now = Date.now();
    return this.db.transaction(() => {
      const id = this.nextId();
      this.db
        .prepare("INSERT INTO users (id, username, password_hash, oidc_issuer, oidc_subject, role, created_at, updated_at) VALUES (?, ?, '', ?, ?, ?, ?, ?)")
        .run(id, username, issuer, subject, role, now, now);
      return id;
    })();
  }

  setOidc(id: number, identity: { issuer: string; subject: string } | null): void {
    this.db
      .prepare('UPDATE users SET oidc_issuer = ?, oidc_subject = ?, updated_at = ? WHERE id = ?')
      .run(identity?.issuer ?? null, identity?.subject ?? null, Date.now(), id);
  }

  // ---------------------------------------------------------------- two-factor authentication

  /** Start (or restart) the set-up: the secret only counts once a code from it was confirmed. */
  setPendingTotp(id: number, secret: string): void {
    this.db.prepare('UPDATE users SET totp_secret = ?, totp_enabled_at = NULL, totp_last_step = NULL, updated_at = ? WHERE id = ?').run(secret, Date.now(), id);
  }

  /** Switch 2FA on with new recovery codes; all other sessions end (token_version). */
  enableTotp(id: number, step: number, recoveryHashes: string[]): void {
    this.db.transaction(() => {
      const now = Date.now();
      this.db
        .prepare('UPDATE users SET totp_enabled_at = ?, totp_last_step = ?, token_version = token_version + 1, updated_at = ? WHERE id = ?')
        .run(now, step, now, id);
      this.replaceRecoveryCodes(id, recoveryHashes);
    })();
  }

  disableTotp(id: number): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, updated_at = ? WHERE id = ?').run(Date.now(), id);
      this.db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(id);
    })();
  }

  /**
   * Remember the time step of an accepted code; false when it (or a later one) was used before.
   * Atomic, so two requests with the same code cannot both succeed.
   */
  useTotpStep(id: number, step: number): boolean {
    return (
      this.db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)').run(step, id, step).changes > 0
    );
  }

  replaceRecoveryCodes(id: number, hashes: string[]): void {
    const now = Date.now();
    this.db.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(id);
    const insert = this.db.prepare('INSERT INTO recovery_codes (user_id, code_hash, created_at) VALUES (?, ?, ?)');
    for (const h of hashes) insert.run(id, h, now);
  }

  unusedRecoveryCodes(id: number): RecoveryCodeRow[] {
    return this.db.prepare('SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_at IS NULL ORDER BY id').all(id) as RecoveryCodeRow[];
  }

  /** False when the code was used in the meantime (concurrent request). */
  useRecoveryCode(codeId: number): boolean {
    return this.db.prepare('UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL').run(Date.now(), codeId).changes > 0;
  }
}

// ---------------------------------------------------------------- processing state

export type DocumentStatus = 'processed' | 'failed' | 'skipped';

export interface DocumentStateRow {
  id: number;
  title: string | null;
  status: DocumentStatus;
  reason: string | null;
  attempts: number;
  modified: string | null;
  processed_at: number | null;
  updated_at: number;
}

export class DocumentsRepo {
  constructor(private readonly db: Db) {}

  get(id: number): DocumentStateRow | undefined {
    return this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocumentStateRow | undefined;
  }

  /** All states, used by the scanner to decide what still needs processing. */
  all(): Map<number, Pick<DocumentStateRow, 'status' | 'attempts' | 'modified' | 'reason'>> {
    const rows = this.db.prepare('SELECT id, status, attempts, modified, reason FROM documents').all() as DocumentStateRow[];
    return new Map(rows.map((r) => [r.id, r]));
  }

  markProcessed(id: number, title: string | null, modified: string | null): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO documents (id, title, status, reason, attempts, modified, processed_at, updated_at)
         VALUES (@id, @title, 'processed', NULL, 1, @modified, @now, @now)
         ON CONFLICT(id) DO UPDATE SET title = @title, status = 'processed', reason = NULL,
           attempts = attempts + 1, modified = @modified, processed_at = @now, updated_at = @now`,
      )
      .run({ id, title, modified, now });
  }

  markFailed(id: number, title: string | null, reason: string, modified: string | null): number {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO documents (id, title, status, reason, attempts, modified, updated_at)
         VALUES (@id, @title, 'failed', @reason, 1, @modified, @now)
         ON CONFLICT(id) DO UPDATE SET title = COALESCE(@title, title), status = 'failed', reason = @reason,
           attempts = CASE WHEN status = 'failed' THEN attempts + 1 ELSE 1 END, modified = @modified, updated_at = @now`,
      )
      .run({ id, title, reason: reason.slice(0, 2000), modified, now });
    return this.get(id)?.attempts ?? 1;
  }

  markSkipped(id: number, title: string | null, reason: string, modified: string | null): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO documents (id, title, status, reason, attempts, modified, updated_at)
         VALUES (@id, @title, 'skipped', @reason, 0, @modified, @now)
         ON CONFLICT(id) DO UPDATE SET title = COALESCE(@title, title), status = 'skipped', reason = @reason,
           modified = @modified, updated_at = @now`,
      )
      .run({ id, title, reason, modified, now });
  }

  /** Forget the processing state so the documents are picked up again by the next scan. */
  reset(ids: number[]): number {
    const stmt = this.db.prepare('DELETE FROM documents WHERE id = ?');
    return this.db.transaction(() => ids.reduce((n, id) => n + stmt.run(id).changes, 0))();
  }

  resetAll(): number {
    return this.db.prepare('DELETE FROM documents').run().changes;
  }

  /**
   * IDs of documents with a stored state that are missing from `existing`. Documents in the trash of
   * the built-in archive still exist: their state is kept, so a restored document is not analysed again.
   */
  missing(existing: Set<number>): number[] {
    return (this.db.prepare(`SELECT id FROM documents WHERE NOT ${IN_TRASH}`).all() as { id: number }[]).map((r) => r.id).filter((id) => !existing.has(id));
  }

  counts(libs?: number[] | null): Record<DocumentStatus, number> {
    const l = libsCond('id', libs);
    const rows = this.db.prepare(`SELECT status, COUNT(*) AS c FROM documents WHERE NOT ${IN_TRASH}${l.sql} GROUP BY status`).all(...l.params) as {
      status: DocumentStatus;
      c: number;
    }[];
    const out: Record<DocumentStatus, number> = { processed: 0, failed: 0, skipped: 0 };
    for (const r of rows) out[r.status] = r.c;
    return out;
  }

  list(status: DocumentStatus, limit = 200, libs?: number[] | null): DocumentStateRow[] {
    const l = libsCond('id', libs);
    return this.db
      .prepare(`SELECT * FROM documents WHERE status = ? AND NOT ${IN_TRASH}${l.sql} ORDER BY updated_at DESC LIMIT ?`)
      .all(status, ...l.params, limit) as DocumentStateRow[];
  }

  lastProcessed(libs?: number[] | null): DocumentStateRow | undefined {
    const l = libsCond('id', libs);
    return this.db
      .prepare(`SELECT * FROM documents WHERE status = 'processed' AND NOT ${IN_TRASH}${l.sql} ORDER BY processed_at DESC LIMIT 1`)
      .get(...l.params) as DocumentStateRow | undefined;
  }

  processedSince(since: number, libs?: number[] | null): number {
    const l = libsCond('id', libs);
    return (
      this.db.prepare(`SELECT COUNT(*) AS c FROM documents WHERE status = 'processed' AND processed_at >= ?${l.sql}`).get(since, ...l.params) as {
        c: number;
      }
    ).c;
  }

  /** Number of processed documents per day (local time) for the last `days` days. */
  timeline(days: number, tzOffsetMinutes: number, libs?: number[] | null): { date: string; count: number }[] {
    const since = Date.now() - days * 86_400_000;
    return this.db
      .prepare(
        `SELECT strftime('%Y-%m-%d', (processed_at / 1000) - (@tz * 60), 'unixepoch') AS date, COUNT(*) AS count
         FROM documents WHERE status = 'processed' AND processed_at >= @since${libs ? ` AND ${inLibraries('id', '@libs')}` : ''} GROUP BY date ORDER BY date`,
      )
      .all({ since, tz: tzOffsetMinutes, ...(libs ? { libs: JSON.stringify(libs) } : {}) }) as { date: string; count: number }[];
  }
}

// ---------------------------------------------------------------- history

export interface NewHistoryEntry {
  documentId: number;
  source: string;
  provider?: string;
  model?: string;
  title: string | null;
  correspondent: string | null;
  documentType: string | null;
  tags: number[];
  before: DocumentSnapshot;
  after: Record<string, unknown>;
  suggestion?: unknown;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  durationMs?: number;
  /** Library prompt of a prompt rule. */
  prompt?: { id: number; name: string } | null;
}

interface HistoryRow {
  id: number;
  document_id: number;
  created_at: number;
  source: string;
  provider: string | null;
  model: string | null;
  title: string | null;
  correspondent: string | null;
  document_type: string | null;
  tags: string;
  before: string;
  after: string;
  suggestion: string | null;
  total_tokens: number;
  reverted_at: number | null;
  prompt_id: number | null;
  prompt_name: string | null;
}

/**
 * Longest correspondent name the history can be filtered by (#1125). Entries imported from 3.x can
 * hold names of several hundred characters. Kept well below Node's 16 KB header limit, also when
 * every character is percent-encoded in the URL (up to 6 bytes for a German umlaut).
 */
export const HISTORY_CORRESPONDENT_MAX = 2000;

const HISTORY_SORT: Record<string, string> = {
  createdAt: 'created_at',
  documentId: 'document_id',
  title: 'title COLLATE NOCASE',
  correspondent: 'correspondent COLLATE NOCASE',
};

export class HistoryRepo {
  constructor(private readonly db: Db) {}

  add(e: NewHistoryEntry): number {
    return Number(
      this.db
        .prepare(
          `INSERT INTO history (document_id, created_at, source, provider, model, title, correspondent, document_type,
             tags, before, after, suggestion, prompt_tokens, completion_tokens, total_tokens, duration_ms, prompt_id, prompt_name)
           VALUES (@documentId, @createdAt, @source, @provider, @model, @title, @correspondent, @documentType,
             @tags, @before, @after, @suggestion, @promptTokens, @completionTokens, @totalTokens, @durationMs, @promptId, @promptName)`,
        )
        .run({
          documentId: e.documentId,
          createdAt: Date.now(),
          source: e.source,
          provider: e.provider ?? null,
          model: e.model ?? null,
          title: e.title,
          correspondent: e.correspondent,
          documentType: e.documentType,
          tags: JSON.stringify(e.tags),
          before: JSON.stringify(e.before),
          after: JSON.stringify(e.after),
          suggestion: e.suggestion === undefined ? null : JSON.stringify(e.suggestion),
          promptTokens: e.promptTokens ?? 0,
          completionTokens: e.completionTokens ?? 0,
          totalTokens: e.totalTokens ?? 0,
          durationMs: e.durationMs ?? null,
          promptId: e.prompt?.id ?? null,
          promptName: e.prompt?.name ?? null,
        }).lastInsertRowid,
    );
  }

  private toItem(r: HistoryRow): HistoryItem {
    const before = safeJson<DocumentSnapshot>(r.before, {});
    return {
      id: r.id,
      documentId: r.document_id,
      createdAt: r.created_at,
      source: r.source,
      provider: r.provider,
      model: r.model,
      title: r.title,
      correspondent: r.correspondent,
      documentType: r.document_type,
      tags: safeJson<number[]>(r.tags, []),
      totalTokens: r.total_tokens,
      revertedAt: r.reverted_at,
      canRevert: !r.reverted_at && Object.keys(before).length > 0,
      before,
      after: safeJson<Record<string, unknown>>(r.after, {}),
      suggestion: r.suggestion ? safeJson<unknown>(r.suggestion, null) : null,
      prompt: r.prompt_name ? { id: r.prompt_id, name: r.prompt_name } : null,
    };
  }

  /** How many documents were processed with each library prompt (prompt rules). */
  promptUsage(): Map<number, number> {
    const rows = this.db
      .prepare('SELECT prompt_id AS id, COUNT(DISTINCT document_id) AS count FROM history WHERE prompt_id IS NOT NULL GROUP BY prompt_id')
      .all() as { id: number; count: number }[];
    return new Map(rows.map((r) => [r.id, r.count]));
  }

  get(id: number): HistoryItem | undefined {
    const row = this.db.prepare('SELECT * FROM history WHERE id = ?').get(id) as HistoryRow | undefined;
    return row ? this.toItem(row) : undefined;
  }

  latestForDocument(documentId: number): HistoryItem | undefined {
    const row = this.db
      .prepare('SELECT * FROM history WHERE document_id = ? AND reverted_at IS NULL ORDER BY id DESC LIMIT 1')
      .get(documentId) as HistoryRow | undefined;
    return row ? this.toItem(row) : undefined;
  }

  /** Oldest not-reverted snapshot = the state before the AI touched the document for the first time. */
  originalForDocument(documentId: number): HistoryItem | undefined {
    const row = this.db
      .prepare(
        `SELECT * FROM history WHERE document_id = ? AND reverted_at IS NULL AND before != '{}' ORDER BY id ASC LIMIT 1`,
      )
      .get(documentId) as HistoryRow | undefined;
    return row ? this.toItem(row) : undefined;
  }

  markReverted(documentId: number): void {
    this.db.prepare('UPDATE history SET reverted_at = ? WHERE document_id = ? AND reverted_at IS NULL').run(Date.now(), documentId);
  }

  list(q: HistoryQuery, libs?: number[] | null): { items: HistoryItem[]; total: number; filtered: number } {
    const where: string[] = [];
    const params: Record<string, unknown> = {};
    // Only entries of documents the caller may read (built-in archive).
    const scoped = libs ? `WHERE ${inLibraries('document_id', '@libs')}` : '';
    if (libs) {
      where.push(inLibraries('document_id', '@libs'));
      params.libs = JSON.stringify(libs);
    }
    if (q.search?.trim()) {
      where.push(
        `(title LIKE @search ESCAPE '\\' OR correspondent LIKE @search ESCAPE '\\' OR document_type LIKE @search ESCAPE '\\' OR CAST(document_id AS TEXT) = @exact)`,
      );
      params.search = `%${q.search.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
      params.exact = q.search.trim();
    }
    if (q.tag) {
      where.push('EXISTS (SELECT 1 FROM json_each(history.tags) WHERE value = @tag)');
      params.tag = q.tag;
    }
    if (q.correspondent) {
      where.push('correspondent = @correspondent');
      params.correspondent = q.correspondent;
    }
    if (q.source) {
      where.push('source = @source');
      params.source = q.source;
    }
    if (q.documentId) {
      where.push('document_id = @documentId');
      params.documentId = q.documentId;
    }
    if (!q.includeReverted) where.push('reverted_at IS NULL');
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const sortCol = Object.hasOwn(HISTORY_SORT, q.sort ?? 'createdAt') ? HISTORY_SORT[q.sort ?? 'createdAt'] : 'created_at';
    const dir = q.order === 'asc' ? 'ASC' : 'DESC';
    const pageSize = Math.min(Math.max(q.pageSize ?? 25, 1), 500);
    const page = Math.max(q.page ?? 1, 1);

    const total = (this.db.prepare(`SELECT COUNT(*) AS c FROM history ${scoped}`).get(libs ? { libs: params.libs } : {}) as { c: number }).c;
    const filtered = (this.db.prepare(`SELECT COUNT(*) AS c FROM history ${whereSql}`).get(params) as { c: number }).c;
    const rows = this.db
      .prepare(`SELECT * FROM history ${whereSql} ORDER BY ${sortCol} ${dir}, id ${dir} LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as HistoryRow[];
    return { items: rows.map((r) => this.toItem(r)), total, filtered };
  }

  correspondents(libs?: number[] | null): string[] {
    const l = libsCond('document_id', libs);
    return (
      this.db
        // Only names the filter takes (#1125).
        .prepare(
          `SELECT DISTINCT correspondent FROM history WHERE correspondent IS NOT NULL AND correspondent != '' AND length(correspondent) <= ${HISTORY_CORRESPONDENT_MAX}${l.sql} ORDER BY correspondent COLLATE NOCASE`,
        )
        .all(...l.params) as { correspondent: string }[]
    ).map((r) => r.correspondent);
  }

  deleteForDocuments(ids: number[]): number {
    const stmt = this.db.prepare('DELETE FROM history WHERE document_id = ?');
    return this.db.transaction(() => ids.reduce((n, id) => n + stmt.run(id).changes, 0))();
  }

  deleteAll(): number {
    return this.db.prepare('DELETE FROM history').run().changes;
  }

  /** Document types assigned by the AI (real data instead of the old "first word of title" heuristic). */
  documentTypeStats(limit = 8, libs?: number[] | null): { name: string; count: number }[] {
    const l = libsCond('document_id', libs);
    return this.db
      .prepare(
        `SELECT document_type AS name, COUNT(DISTINCT document_id) AS count FROM history
         WHERE document_type IS NOT NULL AND document_type != '' AND reverted_at IS NULL${l.sql}
         GROUP BY document_type ORDER BY count DESC LIMIT ?`,
      )
      .all(...l.params, limit) as { name: string; count: number }[];
  }
}

// ---------------------------------------------------------------- usage

export interface NewUsage {
  feature: 'process' | 'manual' | 'playground' | 'chat' | 'rag' | 'test' | 'calendar' | 'workflow' | 'metadata' | 'ocr';
  documentId?: number | null;
  provider?: string;
  model?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs?: number;
}

export class UsageRepo {
  constructor(private readonly db: Db) {}

  add(u: NewUsage): void {
    this.db
      .prepare(
        `INSERT INTO usage (created_at, feature, document_id, provider, model, prompt_tokens, completion_tokens, total_tokens, duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        Date.now(),
        u.feature,
        u.documentId ?? null,
        u.provider ?? null,
        u.model ?? null,
        u.promptTokens,
        u.completionTokens,
        u.totalTokens,
        u.durationMs ?? null,
      );
  }

  stats(): UsageStats {
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS calls, COALESCE(SUM(prompt_tokens),0) AS prompt, COALESCE(SUM(completion_tokens),0) AS completion,
           COALESCE(SUM(total_tokens),0) AS total FROM usage`,
      )
      .get() as { calls: number; prompt: number; completion: number; total: number };
    const proc = this.db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(AVG(prompt_tokens),0) AS p, COALESCE(AVG(completion_tokens),0) AS c,
           COALESCE(AVG(total_tokens),0) AS t, COALESCE(AVG(duration_ms),0) AS d
         FROM usage WHERE feature IN ('process','manual') AND total_tokens > 0`,
      )
      .get() as { n: number; p: number; c: number; t: number; d: number };
    const buckets = this.db
      .prepare(
        `SELECT CASE
             WHEN total_tokens < 1000 THEN '0-1k' WHEN total_tokens < 2000 THEN '1k-2k'
             WHEN total_tokens < 4000 THEN '2k-4k' WHEN total_tokens < 8000 THEN '4k-8k'
             WHEN total_tokens < 16000 THEN '8k-16k' ELSE '16k+' END AS range, COUNT(*) AS count
         FROM usage WHERE feature IN ('process','manual') AND total_tokens > 0 GROUP BY range`,
      )
      .all() as { range: string; count: number }[];
    const order = ['0-1k', '1k-2k', '2k-4k', '4k-8k', '8k-16k', '16k+'];
    const byFeature = this.db
      .prepare(`SELECT feature, COUNT(*) AS calls, COALESCE(SUM(total_tokens),0) AS tokens FROM usage GROUP BY feature`)
      .all() as { feature: string; calls: number; tokens: number }[];
    return {
      calls: totals.calls,
      promptTokens: totals.prompt,
      completionTokens: totals.completion,
      totalTokens: totals.total,
      analyses: proc.n,
      avgPromptTokens: Math.round(proc.p),
      avgCompletionTokens: Math.round(proc.c),
      avgTotalTokens: Math.round(proc.t),
      avgDurationMs: Math.round(proc.d),
      distribution: order.map((range) => ({ range, count: buckets.find((b) => b.range === range)?.count ?? 0 })),
      byFeature,
    };
  }
}

// ---------------------------------------------------------------- key/value

export class KvRepo {
  constructor(private readonly db: Db) {}

  get<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? safeJson<T | undefined>(row.value, undefined) : undefined;
  }

  set(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  delete(key: string): void {
    this.db.prepare('DELETE FROM kv WHERE key = ?').run(key);
  }
}

function safeJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export interface Repos {
  users: UsersRepo;
  documents: DocumentsRepo;
  history: HistoryRepo;
  usage: UsageRepo;
  kv: KvRepo;
  ocr: OcrRepo;
  prompts: PromptsRepo;
  calendar: CalendarRepo;
  groups: GroupsRepo;
  apiKeys: ApiKeysRepo;
  libraries: LibrariesRepo;
  audit: AuditRepo;
  calendarFeeds: CalendarFeedsRepo;
  savedViews: SavedViewsRepo;
  notifications: NotificationsRepo;
  workflows: WorkflowRepo;
}

export function createRepos(db: Db): Repos {
  return {
    groups: new GroupsRepo(db),
    apiKeys: new ApiKeysRepo(db),
    libraries: new LibrariesRepo(db),
    audit: new AuditRepo(db),
    calendarFeeds: new CalendarFeedsRepo(db),
    savedViews: new SavedViewsRepo(db),
    notifications: new NotificationsRepo(db),
    users: new UsersRepo(db),
    documents: new DocumentsRepo(db),
    history: new HistoryRepo(db),
    usage: new UsageRepo(db),
    kv: new KvRepo(db),
    ocr: new OcrRepo(db),
    prompts: new PromptsRepo(db),
    calendar: new CalendarRepo(db),
    workflows: new WorkflowRepo(db),
  };
}
