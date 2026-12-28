/**
 * PDFs of e-mails and HTML pages, made after the document is stored (#1161). The text of an e-mail
 * is there without LibreOffice, so the mail check and uploads do not wait for the converter (up to
 * two timeouts of 120 s when it hangs); the PDF and its thumbnail follow. The documents still
 * waiting are kept in lib_pending_pdfs, so that a restart does not lose them, and are made again
 * on the next start or archive maintenance (e.g. once the converter is installed).
 */
import path from 'node:path';
import { ArchiveError } from '../backend/types.js';
import { logger } from '../logger.js';
import { describeError } from '../util/http.js';
import type { LocalBackend } from './backend.js';
import { inspectFile } from './files.js';
import { kindOf } from './formats.js';
import { readTextFile } from './textFormats.js';

const log = logger.child({ module: 'archive' });

export class PagePdfs {
  /** PDFs being made now, by `<document>:<version>`. */
  private readonly running = new Map<string, Promise<void>>();
  /** At shutdown the marks stay: the PDFs are made after the next start. */
  private stopped = false;

  constructor(private readonly backend: LocalBackend) {}

  private get db() {
    return this.backend.ctx.db;
  }

  /** Note that a version waits for its PDF (inside the transaction that stores it). */
  mark(documentId: number, version: number): void {
    this.db
      .prepare('INSERT OR IGNORE INTO lib_pending_pdfs (document_id, version, created_at) VALUES (?, ?, ?)')
      .run(documentId, version, Date.now());
  }

  /**
   * Make the PDF of a marked version, once `after` is done (the first thumbnail). `page`: the HTML to
   * convert; without it, it is read again from the original.
   */
  start(documentId: number, version: number, page?: string, after: Promise<unknown> = Promise.resolve()): void {
    const key = `${documentId}:${version}`;
    if (this.stopped || this.running.has(key)) return;
    const job = after
      .then(() => this.make(documentId, version, page))
      .catch((err: unknown) => {
        if (!this.stopped) log.warn(`No PDF of document ${documentId} (it keeps its text): ${describeError(err)}`);
      })
      .finally(() => this.running.delete(key));
    this.running.set(key, job);
  }

  /** Make the PDFs still waiting (after a restart, or once the converter is there). Returns how many started. */
  resume(): number {
    const rows = this.db.prepare('SELECT document_id, version FROM lib_pending_pdfs ORDER BY created_at').all() as {
      document_id: number;
      version: number;
    }[];
    if (!rows.length) return 0;
    if (!this.backend.ctx.cfg.archive.builtin.office.enabled) {
      // Switched off meanwhile: the documents keep their text, as without the converter.
      this.db.prepare('DELETE FROM lib_pending_pdfs').run();
      return 0;
    }
    if (!this.backend.office.ready()) return 0;
    let started = 0;
    for (const r of rows) {
      if (this.running.has(`${r.document_id}:${r.version}`)) continue;
      this.start(r.document_id, r.version);
      started++;
    }
    return started;
  }

  stop(): void {
    this.stopped = true;
  }

  /** Resolves when no PDF is being made (tests). */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  private done(documentId: number, version: number): void {
    this.db.prepare('DELETE FROM lib_pending_pdfs WHERE document_id = ? AND version = ?').run(documentId, version);
  }

  private async make(documentId: number, version: number, page?: string): Promise<void> {
    const original = this.backend.fileRow(documentId, version, 'original');
    if (!original) return this.done(documentId, version);
    const kind = kindOf(original.mime_type) === 'mail' ? 'e-mail' : 'page';
    let html = page;
    if (html === undefined)
      html = (await readTextFile(await this.backend.blobs.read(original.blob_sha256), original.mime_type)).page;
    if (!html) return this.done(documentId, version);

    let pdf: Uint8Array;
    try {
      pdf = await this.backend.office.toPdf(Buffer.from(html, 'utf8'), 'html');
    } catch (err) {
      // Not installed yet, or shutting down: it stays marked for later.
      if (this.stopped || (err instanceof ArchiveError && err.code === 'office_not_ready')) return;
      this.done(documentId, version);
      log.warn(`No PDF of the ${kind} of document ${documentId} (it is kept with its text): ${describeError(err)}`);
      return;
    }
    const pages = (await inspectFile(pdf, 'application/pdf')).pages;
    if (this.stopped) return;
    const blob = await this.backend.blobs.putBytes(pdf);
    if (this.stopped) return;
    const name = `${path.basename(original.original_filename ?? '').replace(/\.[^.]+$/, '') || 'document'}.pdf`;
    const added = this.db.transaction(() => {
      // Gone meanwhile (the document was deleted for good: the mark went with it), or a PDF is there already.
      const marked = this.db
        .prepare('DELETE FROM lib_pending_pdfs WHERE document_id = ? AND version = ?')
        .run(documentId, version).changes;
      if (!marked || this.backend.fileRow(documentId, version, 'archive')) return false;
      this.db
        .prepare('INSERT OR IGNORE INTO blobs (sha256, size, mime_type, created_at) VALUES (?, ?, ?, ?)')
        .run(blob.sha256, blob.size, 'application/pdf', Date.now());
      this.db
        .prepare(
          `INSERT INTO lib_document_files (document_id, version, kind, blob_sha256, original_filename, mime_type, size, page_count, created_by, created_at)
           SELECT document_id, version, 'archive', ?, ?, 'application/pdf', ?, ?, created_by, ? FROM lib_document_files
           WHERE document_id = ? AND version = ? AND kind = 'original'`,
        )
        .run(blob.sha256, name, blob.size, pages, Date.now(), documentId, version);
      this.db
        .prepare(
          "UPDATE lib_document_files SET page_count = ? WHERE document_id = ? AND version = ? AND kind = 'original' AND page_count IS NULL",
        )
        .run(pages, documentId, version);
      this.db
        .prepare('UPDATE lib_documents SET page_count = ? WHERE id = ? AND current_version = ? AND page_count IS NULL')
        .run(pages, documentId, version);
      return true;
    })();
    this.backend.blobs.recorded(blob.sha256);
    if (!added) return;
    // The thumbnail of the PDF replaces the outline of the text.
    const thumb = await this.backend.renderThumbnail({
      bytes: new Uint8Array(),
      mime: 'application/pdf',
      archive: pdf,
      text: '',
    });
    if (thumb) this.backend.blobs.writeThumb(documentId, version, thumb);
    log.info(`Added the PDF of the ${kind} to document ${documentId} (${pages ?? '?'} page(s))`);
  }
}
