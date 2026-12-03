/**
 * Companion mode: uploads forwarded to Paperless-ngx (post_document) are recorded as intake attempts
 * and followed through their consumption task (GET /api/tasks/?task_id=…), so /api/intake and the
 * intake events report them like the built-in archive: stored, duplicate or failed.
 */
import type { AccessScope } from '../access/scope.js';
import { userIdOf } from '../access/scope.js';
import type { Db } from '../db/database.js';
import type { DocumentEvents, IntakeEvent } from '../events.js';
import { logger } from '../logger.js';
import type { PaperlessClient } from '../paperless/client.js';
import { describeError } from '../util/http.js';
import type { IngestChannel, IngestResult } from './types.js';

const log = logger.child({ module: 'forwarded-uploads' });

/** A consumption task as /api/tasks/ answers it (API 10: related_document_ids, before: related_document). */
interface NgxTask {
  task_id: string;
  status: string;
  result?: string | null;
  related_document?: string | number | null;
  related_document_ids?: number[] | null;
}

interface PendingRow {
  id: number;
  task_id: string;
  filename: string | null;
  created_by: number | null;
  created_at: number;
}

interface Outcome {
  status: 'stored' | 'duplicate' | 'failed';
  documentId: number | null;
  /** A duplicate Paperless-ngx consumed anyway (3.x): the new document; documentId is the existing one. */
  newDocumentId?: number | null;
  reason?: string | null;
}

export interface ForwardedUploadsOptions {
  db: Db;
  events: DocumentEvents;
  client: PaperlessClient;
  /** Pause between two checks while tasks are open. */
  pollMs?: number;
  /** A task without an outcome after this long counts as failed. */
  giveUpMs?: number;
}

const MAX_BACKOFF_MS = 60_000;
/** Attempts of this process; a row still being sent from before it was interrupted. */
const PROCESS_START = Date.now();

export class ForwardedUploads {
  private readonly pollMs: number;
  private readonly giveUpMs: number;
  private timer: NodeJS.Timeout | null = null;
  private delay: number;
  private closed = false;
  /** Checks run one after the other (the timer and a caller never overlap). */
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly opts: ForwardedUploadsOptions) {
    this.pollMs = opts.pollMs ?? 3000;
    this.giveUpMs = opts.giveUpMs ?? 24 * 3_600_000;
    this.delay = this.pollMs;
    // Sends cut off by a restart never got a task: they can be sent again.
    opts.db
      .prepare("UPDATE lib_intake SET status = 'failed', error = 'Interrupted by a restart', finished_at = ? WHERE status = 'pending' AND task_id IS NULL AND created_at < ?")
      .run(Date.now(), PROCESS_START);
    // Tasks still open when the process stopped are followed again.
    if (this.pending().length) this.schedule();
  }

  /**
   * Send an upload (`post` answers the task id) as a recorded intake attempt and follow its task. An
   * earlier attempt with the same channel reference (Idempotency-Key) answers instead.
   */
  async send(scope: AccessScope, filename: string, channel: IngestChannel, channelRef: string | undefined, post: () => Promise<string | undefined>): Promise<IngestResult> {
    const opened = this.open(scope, filename, channel, channelRef);
    if ('done' in opened) return opened.done;
    const { intakeId } = opened;
    let taskId: string | undefined;
    try {
      taskId = await post();
    } catch (err) {
      this.finish({ id: intakeId, filename, created_by: userIdOf(scope) }, { status: 'failed', documentId: null, reason: describeError(err) });
      throw err;
    }
    // Without a task there is nothing to follow.
    if (!taskId) {
      this.opts.db.prepare('DELETE FROM lib_intake WHERE id = ?').run(intakeId);
      return { status: 'forwarded' };
    }
    this.opts.db.prepare('UPDATE lib_intake SET task_id = ? WHERE id = ?').run(taskId, intakeId);
    this.emit({ intakeId, status: 'pending', filename, createdBy: userIdOf(scope) });
    this.delay = this.pollMs;
    this.schedule();
    return { status: 'forwarded', taskId, intakeId };
  }

  private open(scope: AccessScope, filename: string, channel: IngestChannel, channelRef?: string): { done: IngestResult } | { intakeId: number } {
    const db = this.opts.db;
    if (channelRef) {
      const prev = db.prepare('SELECT id, status, document_id, error, task_id FROM lib_intake WHERE channel = ? AND channel_ref = ?').get(channel, channelRef) as
        | { id: number; status: string; document_id: number | null; error: string | null; task_id: string | null }
        | undefined;
      if (prev?.status === 'stored' || prev?.status === 'duplicate') {
        return { done: { status: prev.status, documentId: prev.document_id ?? undefined, intakeId: prev.id, reason: prev.error ?? undefined } };
      }
      // Sent before and not consumed yet: Paperless-ngx has it, it is not sent again.
      if (prev?.status === 'pending' && prev.task_id) return { done: { status: 'forwarded', intakeId: prev.id, taskId: prev.task_id } };
      // Being sent right now (a request sent twice): the second one can come again.
      if (prev?.status === 'pending') return { done: { status: 'failed', intakeId: prev.id, reason: 'This file is being sent to Paperless-ngx right now – send it again in a moment' } };
      if (prev) db.prepare('DELETE FROM lib_intake WHERE id = ?').run(prev.id);
    }
    const intakeId = Number(
      db
        .prepare("INSERT INTO lib_intake (channel, channel_ref, filename, status, created_by, created_at) VALUES (?, ?, ?, 'pending', ?, ?)")
        .run(channel, channelRef ?? null, filename, userIdOf(scope), Date.now()).lastInsertRowid,
    );
    return { intakeId };
  }

  /** Look at every open task once. */
  check(): Promise<void> {
    const run = this.chain.then(() => this.round());
    this.chain = run.catch(() => undefined);
    return run;
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ---------------------------------------------------------------- internals

  private pending(): PendingRow[] {
    return this.opts.db
      .prepare("SELECT id, task_id, filename, created_by, created_at FROM lib_intake WHERE status = 'pending' AND task_id IS NOT NULL ORDER BY id")
      .all() as PendingRow[];
  }

  private schedule(): void {
    if (this.closed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.check().then(
        () => (this.delay = this.pollMs),
        (err: unknown) => {
          this.delay = Math.min(this.delay * 2, MAX_BACKOFF_MS);
          log.warn(`Asking Paperless-ngx about forwarded uploads failed: ${describeError(err)}`);
        },
      ).finally(() => {
        if (this.pending().length) this.schedule();
      });
    }, this.delay);
    this.timer.unref?.();
  }

  private async round(): Promise<void> {
    let error: unknown = null;
    for (const row of this.pending()) {
      if (this.closed) return;
      // One task that cannot be read holds back none of the others.
      let outcome: Outcome | null;
      try {
        outcome = await this.outcomeOf(row.task_id);
      } catch (err) {
        error ??= err;
        continue;
      }
      if (outcome) this.finish(row, outcome);
      else if (Date.now() - row.created_at > this.giveUpMs) this.finish(row, { status: 'failed', documentId: null, reason: 'Paperless-ngx reported no outcome for the upload' });
    }
    if (error) throw error;
  }

  /** The outcome of a consumption task; null while it is open (or not known yet). */
  private async outcomeOf(taskId: string): Promise<Outcome | null> {
    const res = await this.opts.client.req<NgxTask[] | { results?: NgxTask[] }>('/tasks/', { query: { task_id: taskId } });
    const task = (Array.isArray(res) ? res : (res.results ?? [])).find((t) => t.task_id === taskId);
    if (!task) return null;
    const result = typeof task.result === 'string' ? task.result.trim() : '';
    switch (task.status) {
      case 'SUCCESS': {
        const documentId = relatedDocument(task) ?? documentInResult(result);
        if (documentId == null) return { status: 'stored', documentId: null };
        const existing = await this.duplicatesOf(documentId);
        if (existing.length) return { status: 'duplicate', documentId: existing[0], newDocumentId: documentId, reason: `Paperless-ngx kept it, but it is a duplicate of document #${existing[0]}` };
        return { status: 'stored', documentId };
      }
      case 'FAILURE': {
        // PAPERLESS_CONSUMER_DELETE_DUPLICATES (and Paperless-ngx before 3.0): "… It is a duplicate of Title (#12)."
        if (/duplicate/i.test(result)) {
          const id = /\(#(\d+)\)/.exec(result);
          return { status: 'duplicate', documentId: id ? Number(id[1]) : relatedDocument(task), reason: result };
        }
        return { status: 'failed', documentId: null, reason: result || 'Paperless-ngx could not consume the file' };
      }
      case 'REVOKED':
        return { status: 'failed', documentId: null, reason: 'The consumption was cancelled in Paperless-ngx' };
      default:
        return null;
    }
  }

  /**
   * Paperless-ngx ≥ 3.0 consumes duplicates and lists the documents with the same checksum: the
   * older ones are the originals (a later copy does not make this one a duplicate).
   */
  private async duplicatesOf(documentId: number): Promise<number[]> {
    try {
      const doc = await this.opts.client.req<{ duplicate_documents?: (number | { id: number; deleted_at?: string | null })[] }>(`/documents/${documentId}/`);
      return (doc.duplicate_documents ?? [])
        .filter((d) => typeof d === 'number' || !d.deleted_at)
        .map((d) => (typeof d === 'number' ? d : d.id))
        .filter((id) => id < documentId)
        .sort((a, b) => a - b);
    } catch (err) {
      // Deleted already, or not readable with the token: it was stored. Anything else is asked again.
      const status = (err as { status?: number }).status;
      if (status !== 404 && status !== 403) throw err;
      log.debug(`Duplicates of document ${documentId} unknown: ${describeError(err)}`);
      return [];
    }
  }

  private finish(row: Pick<PendingRow, 'id' | 'filename' | 'created_by'>, o: Outcome): void {
    this.opts.db
      .prepare('UPDATE lib_intake SET status = ?, document_id = ?, new_document_id = ?, error = ?, finished_at = ? WHERE id = ?')
      .run(o.status, o.documentId, o.newDocumentId ?? null, o.reason ?? null, Date.now(), row.id);
    this.emit({ intakeId: row.id, status: o.status, documentId: o.documentId, newDocumentId: o.newDocumentId ?? null, filename: row.filename, createdBy: row.created_by, reason: o.reason ?? null });
    if (o.status !== 'stored') log.info(`Forwarded upload "${row.filename}": ${o.status}${o.reason ? ` (${o.reason})` : ''}`);
  }

  private emit(e: Omit<IntakeEvent, 'libraryId'>): void {
    this.opts.events.emitIntake({ ...e, libraryId: null });
  }
}

/** The document of a task: the one it made, or the existing one of a duplicate (API 10, API 9). */
function relatedDocument(task: NgxTask): number | null {
  const fromIds = task.related_document_ids?.[0];
  if (typeof fromIds === 'number') return fromIds;
  if (task.related_document != null && Number.isInteger(Number(task.related_document))) return Number(task.related_document);
  return null;
}

/** Older versions name the new document only in the result text. */
function documentInResult(result: string): number | null {
  const m = /document id (\d+)/i.exec(result);
  return m ? Number(m[1]) : null;
}
