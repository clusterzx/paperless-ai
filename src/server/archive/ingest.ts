/**
 * Intake of the built-in archive: every channel (upload, API, watch folder, e-mail, WebDAV)
 * hands a file to ingest(). See docs/standalone/ingest.md.
 *
 *   intake row (pending) → type check (magic bytes) → blob store (hash, size limit) → duplicate?
 *   → text layer + page count → one transaction (document, file, text, tags, change log, full text)
 *   → events (document.added → processing queue) → thumbnail
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AccessScope } from '../access/scope.js';
import { canRead, isAdmin, SYSTEM_SCOPE, userIdOf } from '../access/scope.js';
import {
  ArchiveError,
  statusOf,
  type ChangeOrigin,
  type IngestChannel,
  type IngestFile,
  type IngestHints,
  type IngestResult,
} from '../backend/types.js';
import { assessText } from '../ocr/quality.js';
import { normalizeDate } from '../processing/dates.js';
import { describeError } from '../util/http.js';
import { isTemporary } from '../util/temporary.js';
import { userScope } from '../access/context.js';
import { durably } from '../db/database.js';
import { logger } from '../logger.js';
import type { LocalBackend } from './backend.js';
import { nextModified } from './backend.js';
import { acceptedFormats } from '../../shared/fileTypes.js';
import { detectType, kindOf, UnsupportedFormat } from './formats.js';
import { prepareFile } from './prepare.js';
import { barcodePlan, barcodesOn, type BarcodePlan } from './barcodes.js';
import { editPages } from './pdfEdit.js';

const log = logger.child({ module: 'intake' });

interface IntakeRow {
  id: number;
  status: 'pending' | 'stored' | 'duplicate' | 'failed' | 'rejected';
  document_id: number | null;
  error: string | null;
}

/** An attempt that is recorded and has its target. */
interface Opened {
  intakeId: number;
  libraryId: number;
  replaces: number | null;
  userId: number | null;
}

/** An open attempt of an earlier run of the server. */
interface Interrupted {
  id: number;
  channel: IngestChannel;
  filename: string;
  sha256: string;
  library_id: number;
  created_by: number | null;
  hints: string | null;
}

/** Interrupted uploads go on this long after the start, when everything else is up. */
const RESUME_AFTER_MS = 5_000;
const INTERRUPTED = 'Interrupted by a restart';

/** Files stored at the same time from the background queue (Office conversions take turns anyway). */
const PARALLEL = 2;

export class IngestService {
  private stopped = false;
  /** Intake attempts in progress (stop() waits for them). */
  private readonly running = new Set<Promise<unknown>>();
  /** Files taken by enqueue() and waiting to be stored. */
  private readonly jobs: (() => Promise<IngestResult>)[] = [];
  private active = 0;
  /** Attempts this process works on (a "pending" one that is not here was left by an error). */
  private readonly attempts = new Set<number>();
  private resumeTimer: NodeJS.Timeout | null = null;

  constructor(private readonly backend: LocalBackend) {}

  private get ctx() {
    return this.backend.ctx;
  }

  private get db() {
    return this.backend.ctx.db;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    await Promise.allSettled([...this.running]);
  }

  ingest(scope: AccessScope, file: IngestFile, channel: IngestChannel, hints: IngestHints): Promise<IngestResult> {
    if (this.stopped) return Promise.reject(new ArchiveError('The archive is shutting down', 503, 'shutting_down'));
    const p = this.run(scope, file, channel, hints);
    this.running.add(p);
    void p.finally(() => this.running.delete(p)).catch(() => undefined);
    return p;
  }

  private setIntake(
    id: number,
    patch: {
      status: IntakeRow['status'];
      documentId?: number | null;
      error?: string | null;
      sha256?: string;
      libraryId?: number;
    },
  ): void {
    this.db
      .prepare(
        `UPDATE lib_intake SET status = @status, document_id = COALESCE(@documentId, document_id), error = CASE @status WHEN 'pending' THEN error ELSE @error END,
           sha256 = COALESCE(@sha256, sha256), library_id = COALESCE(@libraryId, library_id), finished_at = @finishedAt WHERE id = @id`,
      )
      .run({
        status: patch.status,
        documentId: patch.documentId ?? null,
        error: patch.error ?? null,
        sha256: patch.sha256 ?? null,
        libraryId: patch.libraryId ?? null,
        finishedAt: patch.status === 'pending' ? null : Date.now(),
        id,
      });
  }

  /**
   * Record the attempt and check where it goes (a refusal is recorded and thrown). An earlier attempt
   * with the same channel reference answers instead (`done`).
   */
  private open(
    scope: AccessScope,
    file: IngestFile,
    channel: IngestChannel,
    hints: IngestHints,
  ): { done: IngestResult } | Opened {
    // The same channel reference (mail id, Idempotency-Key, file path + mtime) is stored once.
    if (hints.channelRef) {
      const prev = this.db
        .prepare('SELECT * FROM lib_intake WHERE channel = ? AND channel_ref = ?')
        .get(channel, hints.channelRef) as IntakeRow | undefined;
      if (prev?.status === 'stored' || prev?.status === 'duplicate') {
        return {
          done: {
            status: prev.status,
            documentId: prev.document_id ?? undefined,
            intakeId: prev.id,
            reason: prev.error ?? undefined,
          },
        };
      }
      // The same reference in progress right now (a request sent twice): the second one can come again.
      if (prev?.status === 'pending' && this.attempts.has(prev.id))
        return {
          done: {
            status: 'failed',
            intakeId: prev.id,
            reason: 'This file is being stored right now – send it again in a moment',
          },
        };
      // Failed, refused or left open before: try again (the rights or the file may have changed).
      if (prev) this.db.prepare('DELETE FROM lib_intake WHERE id = ?').run(prev.id);
    }
    const userId = userIdOf(scope);
    // The attempt is recorded first, so a refused target (no rights, a deleted library) shows in the inbox too.
    const intakeId = Number(
      this.db
        .prepare(
          'INSERT INTO lib_intake (channel, channel_ref, filename, status, library_id, created_by, created_at, hints) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(channel, hints.channelRef ?? null, file.filename, 'pending', null, userId, Date.now(), JSON.stringify(hints))
        .lastInsertRowid,
    );
    this.attempts.add(intakeId);
    let replaced: { id: number; library_id: number } | null;
    let libraryId: number;
    try {
      replaced = hints.replaces ? this.backend.editableRow(scope, hints.replaces) : null;
      libraryId = replaced ? replaced.library_id : this.backend.targetLibrary(scope, hints.libraryId);
    } catch (err) {
      this.attempts.delete(intakeId);
      this.setIntake(intakeId, { status: 'rejected', error: describeError(err) });
      this.ctx.events.emitIntake({
        intakeId,
        status: 'rejected',
        filename: file.filename,
        libraryId: null,
        createdBy: userId,
        reason: describeError(err),
      });
      log.warn(`Intake of "${file.filename}" (${channel}) refused: ${describeError(err)}`);
      throw err;
    }
    this.db.prepare('UPDATE lib_intake SET library_id = ? WHERE id = ?').run(libraryId, intakeId);
    this.ctx.events.emitIntake({ intakeId, status: 'pending', filename: file.filename, libraryId, createdBy: userId });
    return { intakeId, libraryId, replaces: replaced?.id ?? null, userId };
  }

  private async run(scope: AccessScope, file: IngestFile, channel: IngestChannel, hints: IngestHints): Promise<IngestResult> {
    const o = this.open(scope, file, channel, hints);
    return 'done' in o ? o.done : this.complete(scope, file, channel, hints, o);
  }

  /** Store the file of an opened attempt. */
  private async complete(
    scope: AccessScope,
    file: IngestFile,
    channel: IngestChannel,
    hints: IngestHints,
    o: Opened,
  ): Promise<IngestResult> {
    try {
      const result = await this.store(scope, file, channel, hints, o.libraryId, o.intakeId, o.replaces);
      const status = result.status === 'stored' ? 'stored' : result.status === 'duplicate' ? 'duplicate' : 'rejected';
      this.ctx.events.emitIntake({
        intakeId: o.intakeId,
        status,
        documentId: result.documentId ?? null,
        filename: file.filename,
        libraryId: o.libraryId,
        createdBy: o.userId,
        reason: result.reason ?? null,
      });
      return result;
    } catch (err) {
      return this.failed(o, file, channel, err);
    } finally {
      this.attempts.delete(o.intakeId);
    }
  }

  /** Record why an attempt did not work: a refusal (type, size, rights) stays one, anything else can be retried. */
  private failed(o: Opened, file: IngestFile, channel: IngestChannel, err: unknown): IngestResult {
    const status = statusOf(err);
    const rejected = status !== undefined && status < 500;
    this.attempts.delete(o.intakeId);
    try {
      this.setIntake(o.intakeId, { status: rejected ? 'rejected' : 'failed', error: describeError(err) });
    } catch (e) {
      // Not even that can be written (a full disk): the attempt stays open and counts as failed.
      log.warn(`The failed intake of "${file.filename}" could not be recorded: ${describeError(e)}`);
    }
    this.ctx.events.emitIntake({
      intakeId: o.intakeId,
      status: rejected ? 'rejected' : 'failed',
      filename: file.filename,
      libraryId: o.libraryId,
      createdBy: o.userId,
      reason: describeError(err),
    });
    log.warn(`Intake of "${file.filename}" (${channel}) failed: ${describeError(err)}`);
    if (status === 403 || status === 404) throw err;
    return {
      status: rejected ? 'rejected' : 'failed',
      intakeId: o.intakeId,
      reason: describeError(err),
      ...(!rejected && isTemporary(err) ? { temporary: true } : {}),
    };
  }

  /**
   * Take a file at once and store it in the background – uploads of hundreds of files from the web
   * interface: the file goes into the blob store right away (a restart leaves it as a failed attempt
   * that can be retried), the answer is `queued` with the intake id, the outcome follows as an intake
   * event. A few files are stored at the same time, in the order they came.
   */
  async enqueue(scope: AccessScope, file: IngestFile, channel: IngestChannel, hints: IngestHints): Promise<IngestResult> {
    if (this.stopped) throw new ArchiveError('The archive is shutting down', 503, 'shutting_down');
    if (!file.data && !file.path) throw new ArchiveError('No file content', 400, 'empty');
    const o = this.open(scope, file, channel, hints);
    if ('done' in o) return o.done;
    try {
      const maxBytes = this.ctx.cfg.archive.builtin.maxUploadMb * 1024 * 1024;
      if (file.data && file.data.byteLength > maxBytes)
        throw new ArchiveError(`The file is larger than ${this.ctx.cfg.archive.builtin.maxUploadMb} MB`, 413, 'too_large');
      const blob = file.data
        ? await this.backend.blobs.putBytes(file.data)
        : await this.backend.blobs.putFile(file.path!, maxBytes);
      if (blob.size === 0) throw new ArchiveError('The file is empty', 400, 'empty');
      this.setIntake(o.intakeId, { status: 'pending', sha256: blob.sha256 });
      const kept: IngestFile = { path: this.backend.blobs.pathOf(blob.sha256), filename: file.filename, mimeType: file.mimeType };
      this.jobs.push(() => this.complete(scope, kept, channel, hints, o));
      this.pump();
      return { status: 'queued', intakeId: o.intakeId };
    } catch (err) {
      return this.failed(o, file, channel, err);
    }
  }

  /** Files waiting to be stored (enqueue). */
  get waiting(): number {
    return this.jobs.length + this.active;
  }

  private pump(): void {
    while (!this.stopped && this.active < PARALLEL && this.jobs.length) {
      const job = this.jobs.shift()!;
      this.active++;
      const p: Promise<unknown> = job()
        .catch(() => undefined)
        .finally(() => {
          this.active--;
          this.running.delete(p);
          this.pump();
        });
      this.running.add(p);
    }
  }

  /** The whole file (the size is checked first – no huge file is read into memory). */
  private async readAll(file: IngestFile, maxBytes: number): Promise<Uint8Array> {
    const tooLarge = () =>
      new ArchiveError(`The file is larger than ${this.ctx.cfg.archive.builtin.maxUploadMb} MB`, 413, 'too_large');
    if (file.data) {
      if (file.data.byteLength > maxBytes) throw tooLarge();
      return file.data;
    }
    if ((await fsp.stat(file.path!)).size > maxBytes) throw tooLarge();
    const data = await fsp.readFile(file.path!);
    if (data.byteLength > maxBytes) throw tooLarge();
    return data;
  }

  /** The type of a file, or the reason it is not taken (415). */
  private typeOf(bytes: Uint8Array, file: IngestFile): string {
    const office = this.backend.office.enabled;
    const detected = detectType(bytes, file.filename);
    const what = path.extname(file.filename) || file.mimeType || 'unknown';
    if (detected instanceof UnsupportedFormat)
      throw new ArchiveError(`This file is not supported: ${detected.reason}`, 415, 'unsupported_type');
    if (!detected)
      throw new ArchiveError(
        `This file type is not supported (${what}) – supported are ${acceptedFormats(office)}`,
        415,
        'unsupported_type',
      );
    if (kindOf(detected) === 'office' && !office) {
      throw new ArchiveError(
        `Office documents (${what}) need the Office converter: an administrator can switch it on in Settings → Archive & connection`,
        415,
        'office_off',
      );
    }
    return detected;
  }

  private async store(
    scope: AccessScope,
    file: IngestFile,
    channel: IngestChannel,
    hints: IngestHints,
    libraryId: number,
    intakeId: number,
    replaces: number | null,
  ): Promise<IngestResult> {
    if (!file.data && !file.path) throw new ArchiveError('No file content', 400, 'empty');
    const maxBytes = this.ctx.cfg.archive.builtin.maxUploadMb * 1024 * 1024;
    const bytes = await this.readAll(file, maxBytes);
    if (bytes.byteLength === 0) throw new ArchiveError('The file is empty', 400, 'empty');
    const mime = this.typeOf(bytes, file);
    // Barcodes on scans: separator pages split the file, ASN and TAG barcodes add metadata.
    const barcodes = this.ctx.cfg.archive.builtin.barcodes;
    if (
      !replaces &&
      !hints.noBarcodes &&
      channel !== 'import' &&
      barcodesOn(barcodes) &&
      (mime === 'application/pdf' || kindOf(mime) === 'image')
    ) {
      const plan = await barcodePlan(bytes, mime, barcodes, file.filename);
      if (plan) return this.storeByBarcodes(scope, file, bytes, mime, channel, hints, libraryId, intakeId, plan);
    }
    return this.storeBytes(scope, file, bytes, mime, channel, hints, libraryId, intakeId, replaces);
  }

  /**
   * Store a file as the documents its barcodes describe: one per part (pages between separator
   * pages), each with its ASN and tags. The same scanned file again is a duplicate as a whole.
   */
  private async storeByBarcodes(
    scope: AccessScope,
    file: IngestFile,
    bytes: Uint8Array,
    mime: string,
    channel: IngestChannel,
    hints: IngestHints,
    libraryId: number,
    intakeId: number,
    plan: BarcodePlan,
  ): Promise<IngestResult> {
    const stack = await this.backend.blobs.putBytes(bytes);
    this.setIntake(intakeId, { status: 'pending', sha256: stack.sha256 });
    const settings = this.ctx.repos.libraries.get(libraryId)?.settings ?? {};
    if (!settings.allowDuplicates) {
      const earlier = this.db
        .prepare(
          `SELECT i.document_id AS id FROM lib_intake i JOIN lib_documents d ON d.id = i.document_id AND d.deleted_at IS NULL
           WHERE i.sha256 = ? AND i.library_id = ? AND i.status = 'stored' AND i.id != ? ORDER BY i.id DESC LIMIT 1`,
        )
        .get(stack.sha256, libraryId, intakeId) as { id: number } | undefined;
      if (earlier) {
        this.setIntake(intakeId, {
          status: 'duplicate',
          documentId: earlier.id,
          error: `Stored before (document ${earlier.id})`,
        });
        return { status: 'duplicate', documentId: earlier.id, intakeId, reason: `Stored before (document ${earlier.id})` };
      }
    }
    const n = plan.parts.length;
    const base = path.basename(file.filename).replace(/\.[^.]+$/, '') || 'scan';
    const asnTaken = this.db.prepare('SELECT id FROM lib_documents WHERE library_id = ? AND archive_serial_number = ?');
    const ids: number[] = [];
    let duplicates = 0;
    for (const [i, part] of plan.parts.entries()) {
      const data = plan.changed
        ? await editPages(
            bytes,
            part.pages.map((p) => ({ page: p + 1 })),
            { stable: true },
          )
        : bytes;
      const partHints: IngestHints = {
        ...hints,
        channelRef: undefined,
        noBarcodes: true,
        tags: [...(hints.tags ?? []), ...part.tags],
        title: hints.title && n > 1 ? `${hints.title} (${i + 1}/${n})` : hints.title,
        archiveSerialNumber: part.asn ?? hints.archiveSerialNumber,
      };
      // An ASN that another document has: stored without it, and a note says why.
      let note: string | null = null;
      const other = partHints.archiveSerialNumber
        ? (asnTaken.get(libraryId, partHints.archiveSerialNumber) as { id: number } | undefined)
        : undefined;
      if (other) {
        note = `The barcode ASN ${partHints.archiveSerialNumber} was not used: document ${other.id} has this archive serial number.`;
        partHints.archiveSerialNumber = undefined;
      }
      const name = n > 1 ? `${base}_${i + 1}.pdf` : plan.changed ? `${base}.pdf` : file.filename;
      const res = await this.storeBytes(
        scope,
        { data, filename: name },
        data,
        plan.changed ? 'application/pdf' : mime,
        channel,
        partHints,
        libraryId,
        intakeId,
        null,
        true,
      );
      if (res.status === 'duplicate') duplicates++;
      if (res.documentId) ids.push(res.documentId);
      if (note && res.status === 'stored' && res.documentId) {
        this.db
          .prepare(
            'INSERT INTO lib_document_notes (document_id, library_id, user_id, author, text, created_at) VALUES (?, ?, NULL, ?, ?, ?)',
          )
          .run(res.documentId, libraryId, 'Barcodes', note, Date.now());
        this.backend.refreshFts(res.documentId);
      }
    }
    const status = duplicates === n ? 'duplicate' : 'stored';
    this.setIntake(intakeId, {
      status,
      documentId: ids[0] ?? null,
      sha256: stack.sha256,
      error: n > 1 ? `Split into ${n} documents by separator pages` : null,
    });
    if (n > 1) log.info(`"${file.filename}" split by barcodes into ${n} documents: ${ids.join(', ')}`);
    return { status, documentId: ids[0], documentIds: ids, intakeId, reason: n > 1 ? `Split into ${n} documents` : undefined };
  }

  private async storeBytes(
    scope: AccessScope,
    file: IngestFile,
    bytes: Uint8Array,
    mime: string,
    channel: IngestChannel,
    hints: IngestHints,
    libraryId: number,
    intakeId: number,
    replaces: number | null,
    /** One of the documents of a split file: the attempt has the whole file and stays open until the last. */
    part = false,
  ): Promise<IngestResult> {
    const setIntake = (patch: Parameters<IngestService['setIntake']>[1]) => {
      if (!part) this.setIntake(intakeId, patch);
    };
    const blob = await this.backend.blobs.putBytes(bytes);
    setIntake({ status: 'pending', sha256: blob.sha256 });

    // Duplicate: the same original in the same library (unless the library allows it).
    const settings = this.ctx.repos.libraries.get(libraryId)?.settings ?? {};
    if (!replaces && !settings.allowDuplicates) {
      const dup = this.db
        .prepare(
          `SELECT d.id FROM lib_document_files f JOIN lib_documents d ON d.id = f.document_id
           WHERE f.blob_sha256 = ? AND f.kind = 'original' AND d.library_id = ? AND d.deleted_at IS NULL LIMIT 1`,
        )
        .get(blob.sha256, libraryId) as { id: number } | undefined;
      if (dup) {
        setIntake({ status: 'duplicate', documentId: dup.id, error: `Identical to document ${dup.id}` });
        log.info(`"${file.filename}" is identical to document ${dup.id} – not stored again`);
        return { status: 'duplicate', documentId: dup.id, intakeId, reason: `Identical to document ${dup.id}` };
      }
    }

    // Text, pages, and for Office documents a PDF of the file (HTML and e-mails: after storing).
    const info = await prepareFile(bytes, mime, this.backend.office);
    const quality = info.text ? assessText(info.text, info.pages ?? undefined, this.ctx.cfg.ocr.poorBelow).score : 0;
    const unread = info.text.replace(/\s+/g, '').length < (hints.expectedChars ?? 0) * 0.5;
    const archive = info.archive ? await this.backend.blobs.putBytes(info.archive) : null;
    const archiveName = `${path.basename(file.filename).replace(/\.[^.]+$/, '') || 'document'}.pdf`;

    // Names from the hints → ids of the library (created when missing).
    const meta = this.ctx.metadata(libraryId);
    await meta.snapshot();
    const tagIds = hints.tags?.length ? (await meta.resolveTags(hints.tags, true)).ids : [];
    const correspondent = hints.correspondent ? (await meta.resolveCorrespondent(hints.correspondent, true)).id : null;
    const documentType = hints.documentType ? (await meta.resolveDocumentType(hints.documentType, true)).id : null;
    const fields: { field: number; value: unknown }[] = [];
    for (const [name, value] of Object.entries(hints.customFields ?? {})) {
      const type = hints.customFieldTypes?.[name];
      const res = await meta.resolveCustomField(name, Boolean(type), type?.dataType, type?.currency ?? undefined);
      if (res.id != null) fields.push({ field: res.id, value });
    }
    const userId = userIdOf(scope);
    const origin: ChangeOrigin =
      channel === 'upload' || channel === 'api' || channel === 'share' || channel === 'webdav'
        ? { actor: 'user', actorId: userId, ref: `intake:${intakeId}` }
        : channel === 'import'
          ? { actor: 'import', ref: hints.channelRef ?? null }
          : { actor: 'system', ref: `${channel}:${intakeId}` };
    const now = new Date().toISOString();
    const title = (hints.title?.trim() || info.title || path.basename(file.filename).replace(/\.[^.]+$/, '') || 'Document').slice(
      0,
      512,
    );
    const created = hints.created ? normalizeDate(hints.created) : (info.created ?? null);

    const write = this.db.transaction(() => {
      // The library may have been deleted while the file was read, e.g. by a mail check running then (#1159).
      const library = this.db.prepare('SELECT deleted_at FROM libraries WHERE id = ?').get(libraryId) as
        { deleted_at: number | null } | undefined;
      if (!library || library.deleted_at)
        throw new ArchiveError('The library was deleted meanwhile, the file was not stored', 409, 'library_deleted');
      this.db
        .prepare('INSERT OR IGNORE INTO blobs (sha256, size, mime_type, created_at) VALUES (?, ?, ?, ?)')
        .run(blob.sha256, blob.size, mime, Date.now());
      if (archive)
        this.db
          .prepare('INSERT OR IGNORE INTO blobs (sha256, size, mime_type, created_at) VALUES (?, ?, ?, ?)')
          .run(archive.sha256, archive.size, 'application/pdf', Date.now());
      // The PDF made of the file (Office documents, e-mails) belongs to the same version.
      const addArchive = (docId: number, version: number) => {
        if (!archive) return;
        this.db
          .prepare(
            'INSERT INTO lib_document_files (document_id, version, kind, blob_sha256, original_filename, mime_type, size, page_count, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            docId,
            version,
            'archive',
            archive.sha256,
            archiveName,
            'application/pdf',
            archive.size,
            info.pages,
            userId,
            Date.now(),
          );
      };
      if (replaces) {
        const row = this.backend.row(replaces)!;
        const version =
          (
            this.db.prepare('SELECT MAX(version) AS v FROM lib_document_files WHERE document_id = ?').get(replaces) as {
              v: number;
            }
          ).v + 1;
        this.db
          .prepare(
            'INSERT INTO lib_document_files (document_id, version, kind, blob_sha256, original_filename, mime_type, size, page_count, comment, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            replaces,
            version,
            'original',
            blob.sha256,
            file.filename,
            mime,
            blob.size,
            info.pages,
            hints.context?.comment ?? '',
            userId,
            Date.now(),
          );
        addArchive(replaces, version);
        if (info.pdfLater) this.backend.pagePdfs.mark(replaces, version);
        this.backend.setText(replaces, version, info.text, 'text_layer', info.text ? quality : null);
        this.db
          .prepare(
            'UPDATE lib_documents SET current_version = ?, mime_type = ?, page_count = ?, original_filename = ?, modified = ? WHERE id = ?',
          )
          .run(version, mime, info.pages, file.filename, nextModified(row.modified), replaces);
        this.backend.logEvent(row, 'version_added', origin, {
          version: [row.current_version, version],
          file: [row.original_filename, file.filename],
        });
        this.backend.refreshFts(replaces);
        setIntake({ status: 'stored', documentId: replaces });
        return replaces;
      }
      const docId = Number(
        this.db
          .prepare(
            `INSERT INTO lib_documents (library_id, title, created, added, modified, correspondent_id, document_type_id, archive_serial_number, owner_id,
               current_version, original_filename, mime_type, page_count, source)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
          )
          .run(
            libraryId,
            title,
            created,
            now,
            now,
            correspondent,
            documentType,
            hints.archiveSerialNumber ?? null,
            userId,
            file.filename,
            mime,
            info.pages,
            channel,
          ).lastInsertRowid,
      );
      this.db
        .prepare(
          'INSERT INTO lib_document_files (document_id, version, kind, blob_sha256, original_filename, mime_type, size, page_count, created_by, created_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(docId, 'original', blob.sha256, file.filename, mime, blob.size, info.pages, userId, Date.now());
      addArchive(docId, 1);
      if (info.pdfLater) this.backend.pagePdfs.mark(docId, 1);
      this.backend.setText(docId, 1, info.text, 'text_layer', info.text ? quality : null);
      if (tagIds.length) this.backend.setTags(docId, libraryId, created, tagIds);
      if (fields.length) this.backend.setFields(docId, libraryId, fields);
      this.backend.logEvent({ id: docId, library_id: libraryId }, 'created', origin, {
        file: [null, file.filename],
        channel: [null, channel],
      });
      this.backend.refreshFts(docId);
      setIntake({ status: 'stored', documentId: docId });
      return docId;
    });
    // The source (watch folder, mailbox) is deleted next: the document must survive a power failure.
    const id = durably(this.db, write);
    this.backend.blobs.recorded(blob.sha256, archive?.sha256);

    log.info(
      `Stored "${file.filename}" as document ${id} (${mime}${archive ? ', with a PDF' : ''}, ${info.pages ?? '?'} page(s), ${info.text ? `${info.text.length} characters of text` : 'no text layer'})`,
    );
    if (replaces)
      this.ctx.events.emit({
        type: 'document.version_added',
        id,
        version: this.backend.row(id)!.current_version,
        libraryId,
        unread,
      });
    else
      this.ctx.events.emit({
        type: 'document.added',
        id,
        source: channel,
        libraryId,
        skipAnalysis: hints.skipAnalysis,
        // One page, or no PDF: there is nothing to split, so it is analysed like any other file.
        stack: Boolean(hints.stack) && (mime === 'application/pdf' || archive !== null) && (info.pages ?? 1) > 1,
        prompt: hints.prompt,
        context: { ...hints.context, filename: file.filename },
        unread,
      });
    // The thumbnail is made right away (the list shows it), but never delays or fails the intake.
    const version = this.backend.row(id, true)?.current_version ?? 1;
    const thumbnail = this.backend
      .renderThumbnail({ bytes, mime, archive: info.archive, text: info.text })
      .then((thumb) => {
        if (thumb) this.backend.blobs.writeThumb(id, version, thumb);
      })
      .catch(() => undefined);
    // Then the PDF of an e-mail or HTML page (#1161), whose thumbnail replaces this one.
    if (info.pdfLater) this.backend.pagePdfs.start(id, version, info.pdfLater, thumbnail);
    return { status: 'stored', documentId: id, intakeId, ...(unread && { unread }) };
  }

  /**
   * Try a failed intake again (the file must still exist in the blob store), with the hints of the
   * first attempt (tags, title, mail sender …). Only attempts the caller can see: their own, those of
   * their libraries, and – for administrators – those without a library.
   */
  async retry(scope: AccessScope, intakeId: number): Promise<IngestResult> {
    const row = this.db.prepare('SELECT * FROM lib_intake WHERE id = ?').get(intakeId) as
      | (IntakeRow & {
          channel: IngestChannel;
          filename: string;
          sha256: string | null;
          library_id: number | null;
          created_by: number | null;
          hints: string | null;
        })
      | undefined;
    const visible =
      row && (row.created_by === userIdOf(scope) || (row.library_id != null ? canRead(scope, row.library_id) : isAdmin(scope)));
    if (!row || !visible) throw new ArchiveError('Intake attempt not found', 404, 'not_found');
    if (row.status !== 'failed') throw new ArchiveError('Only failed intake attempts can be retried', 409, 'not_failed');
    if (!row.sha256 || !this.backend.blobs.has(row.sha256))
      throw new ArchiveError('The file of this attempt was not kept – send it again', 410, 'gone');
    let hints: IngestHints;
    try {
      hints = row.hints ? (JSON.parse(row.hints) as IngestHints) : {};
    } catch {
      hints = {};
    }
    if (row.library_id != null && !hints.replaces) hints.libraryId = row.library_id;
    // Checked before the attempt is replaced: a refused retry leaves it as it was.
    if (hints.replaces) this.backend.editableRow(scope, hints.replaces);
    else this.backend.targetLibrary(scope, hints.libraryId);
    this.db.prepare('DELETE FROM lib_intake WHERE id = ?').run(intakeId);
    return this.ingest(scope, { path: this.backend.blobs.pathOf(row.sha256), filename: row.filename }, row.channel, hints);
  }

  /**
   * Attempts that were running when the process stopped. Uploads from the web interface that were
   * taken already (`enqueue`) go on by themselves, once: a file that stopped the server twice is left
   * alone. The others count as failed: their source sends them again (watch folder, mailbox, client).
   */
  recoverInterrupted(): void {
    this.db
      .prepare(
        `UPDATE lib_intake SET status = 'failed', error = @text, finished_at = @now
         WHERE status = 'pending' AND (channel != 'upload' OR sha256 IS NULL OR library_id IS NULL OR error IS NOT NULL)`,
      )
      .run({ text: INTERRUPTED, now: Date.now() });
    if (!this.interrupted().length) return;
    this.resumeTimer = setTimeout(() => this.resumeInterrupted(), RESUME_AFTER_MS);
    this.resumeTimer.unref();
  }

  private interrupted(): Interrupted[] {
    return (
      this.db
        .prepare("SELECT * FROM lib_intake WHERE status = 'pending' AND channel = 'upload' ORDER BY id")
        .all() as Interrupted[]
    ).filter((r) => !this.attempts.has(r.id));
  }

  /** Go on with the uploads a restart interrupted. */
  resumeInterrupted(): void {
    if (this.stopped) return;
    const rows = this.interrupted();
    for (const row of rows) {
      const scope = row.created_by === null ? SYSTEM_SCOPE : userScope(this.ctx, row.created_by);
      try {
        const hints = row.hints ? (JSON.parse(row.hints) as IngestHints) : {};
        if (!scope || !row.sha256 || !this.backend.blobs.has(row.sha256)) throw new Error(INTERRUPTED);
        const o: Opened = {
          intakeId: row.id,
          libraryId: hints.replaces
            ? this.backend.editableRow(scope, hints.replaces).library_id
            : this.backend.targetLibrary(scope, row.library_id),
          replaces: hints.replaces ?? null,
          userId: row.created_by,
        };
        // The mark of the second attempt: when this one is interrupted as well, it is the last.
        this.db.prepare('UPDATE lib_intake SET error = ? WHERE id = ?').run(INTERRUPTED, row.id);
        this.attempts.add(row.id);
        const file: IngestFile = { path: this.backend.blobs.pathOf(row.sha256), filename: row.filename };
        this.jobs.push(() => this.complete(scope, file, row.channel, hints, o));
      } catch (err) {
        this.setIntake(row.id, { status: 'failed', error: describeError(err) });
      }
    }
    if (this.jobs.length) log.info(`${this.jobs.length} upload(s) interrupted by the restart go on`);
    this.pump();
  }
}
