/**
 * Folder view of the built-in archive: every document also as a file in readable folders, named by
 * a template (folderTemplate.ts) – e.g. `Family/Stadtwerke/2024/Stromrechnung März.pdf`.
 *
 * The archive itself stays as it is (files stored once by their SHA-256, never changed). The folder
 * view links to those files: a hardlink costs no space; on another file system (or one without
 * hardlinks) the file is copied. Files are read-only – the archive's copy must never change.
 * Paperless-AI only ever removes files it put there itself (table lib_folder_view).
 *
 * Kept up to date: each document event syncs that document; renamed metadata, a changed template
 * or setting rebuild the whole view (only what differs is touched); a full pass also runs at the
 * start and every few hours.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LocalBackend } from './backend.js';
import type { DocumentEvent } from '../events.js';
import { extensionFor } from './formats.js';
import { DEFAULT_FOLDER_TEMPLATE, renderTemplate, type TemplateDocument } from './folderTemplate.js';
import { watchFolderProblem } from './folder.js';
import { logger } from '../logger.js';
import type { FolderViewStatus } from '../../shared/api.js';

const log = logger.child({ module: 'folder-view' });
const REBUILD_EVERY_MS = 6 * 3600_000;

interface PlacedRow {
  document_id: number;
  rel_path: string;
  rel_key: string;
  blob_sha256: string;
  linked: number;
}

interface Wanted {
  /** Path without the number of a duplicate, e.g. "Family/Stadtwerke/2024/Rechnung" + ".pdf". */
  stem: string;
  ext: string;
  sha256: string;
}


export class FolderView {
  private unsubscribe: (() => void) | null = null;
  private readonly pending = new Set<number>();
  private flushTimer: NodeJS.Timeout | null = null;
  private rebuildTimer: NodeJS.Timeout | null = null;
  private periodic: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private lastRun: number | null = null;
  private lastError: string | null = null;
  /** The settings the files on disk were made with (a change of them rebuilds). */
  private applied: string | null = null;

  constructor(private readonly backend: LocalBackend) {}

  private get ctx() {
    return this.backend.ctx;
  }

  private get db() {
    return this.ctx.db;
  }

  private get cfg() {
    return this.ctx.cfg.archive.builtin.folderView;
  }

  get enabled(): boolean {
    return this.cfg.enabled;
  }

  /** The folder of the view (absolute). */
  dir(): string {
    return path.resolve(this.cfg.dir.trim() || path.join(this.ctx.dataDir, 'folders'));
  }

  /** Why this folder cannot be the folder view, or null. */
  problemFor(dir: string): string | null {
    const b = this.ctx.cfg.archive.builtin;
    const resolved = path.resolve(dir);
    const dataDir = path.resolve(this.ctx.dataDir);
    if (resolved === dataDir || dataDir.startsWith(resolved + path.sep)) return 'The folder view needs a folder of its own – not the data directory or a folder that contains it';
    const watch = [b.consumeDir, ...(this.db.prepare('SELECT path FROM intake_folders').all() as { path: string }[]).map((r) => r.path)].filter((p) => p && p.trim());
    for (const w of watch) {
      const wr = path.resolve(w);
      if (resolved === wr || resolved.startsWith(wr + path.sep)) return `The folder is inside the watch folder ${w} – its files would be imported and removed`;
      if (wr.startsWith(resolved + path.sep)) return `The folder contains the watch folder ${w}`;
    }
    return watchFolderProblem(resolved, [b.storageDir || path.join(dataDir, 'library'), path.join(dataDir, 'tmp'), path.join(dataDir, 'exports'), b.exportDir], [process.cwd()], false)?.replace(/watch folder/g, 'folder view') ?? null;
  }

  status(): FolderViewStatus {
    const counts = this.db.prepare('SELECT COUNT(*) AS files, COALESCE(SUM(linked = 0), 0) AS copies FROM lib_folder_view').get() as { files: number; copies: number };
    return { enabled: this.enabled, dir: this.dir(), ...counts, lastRun: this.lastRun, lastError: this.lastError, problem: this.enabled ? this.problemFor(this.dir()) : null };
  }

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.ctx.events.on((e: DocumentEvent) => {
      if (!this.enabled || !('id' in e) || e.type === 'document.processed') return;
      this.pending.add(e.id);
      this.flushTimer ??= setTimeout(() => {
        this.flushTimer = null;
        void this.run(false);
      }, 300);
      this.flushTimer.unref?.();
    });
    this.periodic = setInterval(() => this.scheduleRebuild(0), REBUILD_EVERY_MS);
    this.periodic.unref?.();
    this.ctx.config.on('change', this.onConfig);
    this.scheduleRebuild(1000);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const t of [this.flushTimer, this.rebuildTimer]) if (t) clearTimeout(t);
    if (this.periodic) clearInterval(this.periodic);
    this.flushTimer = this.rebuildTimer = this.periodic = null;
    this.ctx.config.off('change', this.onConfig);
  }

  private readonly onConfig = () => {
    if (this.settingsKey() !== this.applied) this.scheduleRebuild(200);
  };

  private settingsKey(): string {
    return JSON.stringify({ ...this.cfg, dir: this.dir() });
  }

  /** Renamed metadata, a changed template …: everything is checked (soon, once). */
  scheduleRebuild(delayMs = 2000): void {
    if (this.rebuildTimer) clearTimeout(this.rebuildTimer);
    this.rebuildTimer = setTimeout(() => {
      this.rebuildTimer = null;
      void this.run(true);
    }, delayMs);
    this.rebuildTimer.unref?.();
  }

  /** Wait until the view is up to date (tests, the rebuild button). */
  async idle(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      await this.run(false);
    }
    while (this.running) await this.running;
  }

  /** Bring everything up to date now. */
  async rebuild(): Promise<FolderViewStatus> {
    await this.run(true);
    return this.status();
  }

  private async run(full: boolean): Promise<void> {
    if (this.running) {
      // Once the current pass is done, another one (full when asked).
      if (full) this.again = true;
      await this.running;
      if (!full && !this.pending.size) return;
    }
    this.running = (async () => {
      try {
        do {
          const all = full || this.again;
          this.again = false;
          await this.pass(all);
        } while (this.again);
        this.lastError = null;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        log.warn(`Folder view: ${this.lastError}`);
      } finally {
        this.lastRun = Date.now();
        this.running = null;
      }
    })();
    await this.running;
  }

  private async pass(full: boolean): Promise<void> {
    const key = this.settingsKey();
    const dir = this.dir();
    // Switched off, or another folder: what was put in the old one goes.
    const old = this.ctx.repos.kv.get<string>('archive.folder_view_dir');
    if (!this.enabled || (old && old !== dir)) {
      this.removeAll(old ?? dir);
      this.ctx.repos.kv.delete('archive.folder_view_dir');
      if (!this.enabled) {
        this.applied = key;
        this.pending.clear();
        return;
      }
    }
    const problem = this.problemFor(dir);
    if (problem) throw new Error(problem);
    fs.mkdirSync(dir, { recursive: true });
    this.ctx.repos.kv.set('archive.folder_view_dir', dir);
    if (full || this.applied !== key) {
      this.pending.clear();
      await this.syncAll(dir);
      this.applied = key;
      if (full) log.info(`Folder view up to date: ${this.status().files} document(s) in ${dir}`);
      return;
    }
    const ids = [...this.pending];
    this.pending.clear();
    for (const id of ids) this.syncOne(dir, id);
  }

  // ---------------------------------------------------------------- what goes where

  private readonly docQuery = () =>
    this.db.prepare(
      `SELECT d.id, d.title, d.created, d.added, d.archive_serial_number AS asn, d.current_version, d.original_filename, d.mime_type, d.deleted_at,
              l.name AS library, c.name AS correspondent, t.name AS document_type, sp.name AS storage_path, sp.template AS sp_template, u.username AS owner
       FROM lib_documents d
       JOIN libraries l ON l.id = d.library_id
       LEFT JOIN lib_correspondents c ON c.id = d.correspondent_id
       LEFT JOIN lib_document_types t ON t.id = d.document_type_id
       LEFT JOIN lib_storage_paths sp ON sp.id = d.storage_path_id
       LEFT JOIN users u ON u.id = d.owner_id
       WHERE d.id = ?`,
    );

  /** Where a document belongs, or null (in the trash, purged, no file). */
  wanted(id: number, opts: { template: string; files: 'shown' | 'original' } = this.cfg): Wanted | null {
    const d = this.docQuery().get(id) as
      | {
          id: number;
          title: string;
          created: string | null;
          added: string;
          asn: number | null;
          current_version: number;
          original_filename: string | null;
          mime_type: string;
          deleted_at: number | null;
          library: string;
          correspondent: string | null;
          document_type: string | null;
          storage_path: string | null;
          sp_template: string | null;
          owner: string | null;
        }
      | undefined;
    if (!d || d.deleted_at !== null) return null;
    const file = (kind: 'original' | 'archive') =>
      this.db.prepare('SELECT blob_sha256, mime_type, original_filename FROM lib_document_files WHERE document_id = ? AND version = ? AND kind = ?').get(id, d.current_version, kind) as
        | { blob_sha256: string; mime_type: string; original_filename: string | null }
        | undefined;
    const f = (opts.files === 'shown' ? file('archive') : undefined) ?? file('original');
    if (!f) return null;
    const tags = (this.db.prepare('SELECT t.name FROM lib_document_tags dt JOIN lib_tags t ON t.id = dt.tag_id WHERE dt.document_id = ?').all(id) as { name: string }[]).map((r) => r.name);
    const fields: Record<string, string> = {};
    for (const r of this.db
      .prepare(
        `SELECT f.name, COALESCE(v.value_text, v.value_date, CAST(v.value_num AS TEXT), v.value_json) AS value
         FROM lib_custom_field_values v JOIN lib_custom_fields f ON f.id = v.field_id WHERE v.document_id = ?`,
      )
      .all(id) as { name: string; value: string | null }[])
      if (r.value !== null) fields[r.name] = r.value;
    const doc: TemplateDocument = {
      id: d.id,
      title: d.title,
      created: d.created,
      added: d.added,
      asn: d.asn,
      library: d.library,
      correspondent: d.correspondent,
      documentType: d.document_type,
      storagePath: d.storage_path,
      owner: d.owner,
      originalName: d.original_filename,
      tags,
      fields,
    };
    const template = d.sp_template?.trim() || opts.template.trim() || DEFAULT_FOLDER_TEMPLATE;
    const fromName = /\.([a-z0-9]{1,10})$/i.exec(f.original_filename ?? '')?.[1]?.toLowerCase();
    const ext = f.mime_type === 'application/pdf' ? 'pdf' : (fromName ?? extensionFor(f.mime_type));
    return { stem: renderTemplate(template, doc).join('/'), ext: `.${ext}`, sha256: f.blob_sha256 };
  }

  /** The path for the n-th document of the same name: "Rechnung.pdf", "Rechnung (2).pdf" … */
  private static nth(w: Wanted, n: number): string {
    return n === 1 ? `${w.stem}${w.ext}` : `${w.stem} (${n})${w.ext}`;
  }

  /** Whether a path is one of the names a document may have (it keeps its number). */
  private static fits(w: Wanted, rel: string): boolean {
    if (rel === `${w.stem}${w.ext}`) return true;
    if (!rel.startsWith(`${w.stem} (`) || !rel.endsWith(`)${w.ext}`)) return false;
    return /^\d{1,6}$/.test(rel.slice(w.stem.length + 2, rel.length - w.ext.length - 1));
  }

  private row(id: number): PlacedRow | undefined {
    return this.db.prepare('SELECT * FROM lib_folder_view WHERE document_id = ?').get(id) as PlacedRow | undefined;
  }

  private taken(key: string, except: number): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM lib_folder_view WHERE rel_key = ? AND document_id != ?').get(key, except));
  }

  // ---------------------------------------------------------------- the files

  private syncOne(dir: string, id: number): void {
    const want = this.wanted(id);
    const row = this.row(id);
    if (!want) {
      if (row) this.remove(dir, row);
      return;
    }
    // Still right: the same file under one of its names.
    if (row && FolderView.fits(want, row.rel_path) && row.blob_sha256 === want.sha256 && fs.existsSync(path.join(dir, row.rel_path))) return;
    let rel = row && FolderView.fits(want, row.rel_path) ? row.rel_path : null;
    for (let n = 1; !rel; n++) {
      const candidate = FolderView.nth(want, n);
      const target = path.join(dir, candidate);
      // Free: no other document has it, and no file of someone else is there.
      if (!this.taken(candidate.toLowerCase(), id) && (!fs.existsSync(target) || row?.rel_key === candidate.toLowerCase())) rel = candidate;
      if (n > 9999) throw new Error(`No free name for document ${id}`);
    }
    const target = path.join(dir, rel);
    const linked = this.place(this.backend.blobs.pathOf(want.sha256), target, row?.rel_path === rel);
    this.db
      .prepare(
        `INSERT INTO lib_folder_view (document_id, rel_path, rel_key, blob_sha256, linked) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(document_id) DO UPDATE SET rel_path = excluded.rel_path, rel_key = excluded.rel_key, blob_sha256 = excluded.blob_sha256, linked = excluded.linked`,
      )
      .run(id, rel, rel.toLowerCase(), want.sha256, linked ? 1 : 0);
    if (row && row.rel_path !== rel) this.unlink(dir, row.rel_path);
  }

  /** Put the stored file at `target`: a hardlink, or a copy where links are not possible. */
  private place(blob: string, target: string, replace: boolean): boolean {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (replace) fs.rmSync(target, { force: true });
    let linked = true;
    try {
      fs.linkSync(blob, target);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EMLINK', 'ENOSYS'].includes(code ?? '')) throw err;
      fs.copyFileSync(blob, target);
      linked = false;
    }
    // Read-only: an edit in the folder view must not change the stored file (a hardlink is the same file).
    fs.chmodSync(target, 0o444);
    return linked;
  }

  private remove(dir: string, row: PlacedRow): void {
    this.unlink(dir, row.rel_path);
    this.db.prepare('DELETE FROM lib_folder_view WHERE document_id = ?').run(row.document_id);
  }

  /** Remove a file this view put there, and the folders it leaves empty. */
  private unlink(dir: string, rel: string): void {
    const file = path.join(dir, rel);
    if (!file.startsWith(dir + path.sep)) return;
    fs.rmSync(file, { force: true });
    for (let d = path.dirname(file); d.startsWith(dir + path.sep); d = path.dirname(d)) {
      try {
        fs.rmdirSync(d);
      } catch {
        break; // not empty (or someone else's)
      }
    }
  }

  private removeAll(dir: string): void {
    const rows = this.db.prepare('SELECT * FROM lib_folder_view').all() as PlacedRow[];
    for (const r of rows) this.unlink(path.resolve(dir), r.rel_path);
    this.db.prepare('DELETE FROM lib_folder_view').run();
    if (rows.length) log.info(`Folder view: ${rows.length} file(s) removed from ${dir}`);
  }

  /**
   * Everything: documents that keep a valid name first (so names do not move between documents),
   * then the rest; files of documents that are gone are removed.
   */
  private async syncAll(dir: string): Promise<void> {
    const ids = (this.db.prepare('SELECT id FROM lib_documents WHERE deleted_at IS NULL ORDER BY id').all() as { id: number }[]).map((r) => r.id);
    const present = new Set(ids);
    for (const r of this.db.prepare('SELECT * FROM lib_folder_view').all() as PlacedRow[]) {
      if (!present.has(r.document_id)) this.remove(dir, r);
    }
    const later: number[] = [];
    for (const [i, id] of ids.entries()) {
      const row = this.row(id);
      const want = row ? this.wanted(id) : null;
      if (row && want && FolderView.fits(want, row.rel_path)) this.syncOne(dir, id);
      else later.push(id);
      if (i % 200 === 199) await new Promise((r) => setImmediate(r));
    }
    // Names that no longer fit are freed first, then given out again in id order.
    for (const id of later) {
      const row = this.row(id);
      if (row) this.remove(dir, row);
    }
    for (const [i, id] of later.entries()) {
      this.syncOne(dir, id);
      if (i % 200 === 199) await new Promise((r) => setImmediate(r));
    }
  }

  /** The paths of a few documents with a template (the preview in the settings). */
  preview(template: string, files: 'shown' | 'original', limit = 6): { id: number; title: string; path: string }[] {
    const docs = this.db.prepare('SELECT id, title FROM lib_documents WHERE deleted_at IS NULL ORDER BY added DESC, id DESC LIMIT ?').all(limit) as { id: number; title: string }[];
    return docs.map((d) => {
      const w = this.wanted(d.id, { template, files });
      return { id: d.id, title: d.title, path: w ? `${w.stem}${w.ext}` : '' };
    });
  }
}
