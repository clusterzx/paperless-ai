/**
 * Processing engine: scheduled scans, a de-duplicating job queue with
 * configurable concurrency, retry handling and live status for the UI.
 */
import { EventEmitter } from 'node:events';
import { Cron } from 'croner';
import type { ProcessingJob, ProcessingStatus } from '../../shared/api.js';
import type { AppContext } from '../context.js';
import { NotConfiguredError } from '../context.js';
import type { AppConfig } from '../config/schema.js';
import type { PaperlessDocument } from '../paperless/types.js';
import type { ArchiveDocument } from '../backend/types.js';
import { AiError } from '../ai/types.js';
import { describeError, HttpError } from '../util/http.js';
import { PaperlessError } from '../paperless/client.js';
import { logger } from '../logger.js';
import type { OcrService } from '../ocr/service.js';
import { ocrInRounds, OcrServiceBusyError, ollamaHolds, sharedOllamaServer } from '../ocr/vision.js';
import { analyzeContent } from './analyzer.js';
import { applyPlannedUpdate, planAutomaticUpdate } from './applier.js';
import { planAnalysis, planFromAction, type AnalysisPlan } from '../workflows/analysis.js';
import type { RunSubject } from '../workflows/evaluate.js';
import type { PromptRow } from '../db/promptsRepo.js';
import type { PromptRuleOverrides } from '../../shared/promptRules.js';

const log = logger.child({ module: 'processing' });

export interface EnqueueOptions {
  source: 'scan' | 'webhook' | 'api' | 'manual' | 'ocr' | 'ingest' | 'workflow';
  /** false: read (OCR) and index only – no AI analysis (intake option "do not analyse"). */
  analyze?: boolean;
  /** Process even if the document was processed before. */
  force?: boolean;
  /** Replace the system prompt for this document (webhook `prompt`). */
  prompt?: string;
  /** Read the document with OCR first, whatever the automatic OCR mode says. */
  ocr?: boolean;
  /**
   * Pages of a document whose text is not in the PDF (pages removed, split): read them, also when the
   * automatic OCR is off (#1216). Nobody asked for more: the rules for new documents still apply.
   */
  unread?: boolean;
  /** "analyze" action of a workflow: this prompt and these overrides instead of the `analysis.before` workflows. */
  analysis?: { prompt: PromptRow | null; overrides: PromptRuleOverrides; workflow: string };
  /** Intake details of a new document (conditions of `analysis.before`). */
  intake?: RunSubject['intake'];
}

/** What the processing job needs from the workflow engine. */
export interface WorkflowHooks {
  /** Wait for the `document.added` workflows of a new document. */
  settle(documentId: number): Promise<void>;
  /** A `document.added` workflow skipped the analysis. */
  takeSkip(documentId: number): string | null;
}

/** Reason of documents skipped for missing text – they are picked up again once automatic OCR is enabled. */
export const NO_TEXT_REASON = 'No text content (OCR not finished or failed)';
const NO_TEXT_AFTER_OCR = 'No text found, not even with OCR';
/** Intake option: stored and read, but not analysed (until someone asks for it). */
export const ANALYSIS_SKIPPED_REASON = 'Not analysed (intake option)';
/** Intake option "stack": several documents in one PDF, waiting to be split (a list in the inbox). */
export const STACK_REASON = 'Stack of documents – waiting to be split';
/** OCR requested without the AI analysis (`analyze: false` on the OCR API or the webhook). */
export const OCR_ONLY_REASON = 'Read with OCR, not analysed (on request)';
/** Imported from Paperless-ngx with its metadata (new ids, no AI analysis chosen). */
export const IMPORTED_REASON = 'Imported from Paperless-ngx – not analysed';
/** Start of the reason of documents skipped because of an exclude tag. */
const EXCLUDED_REASON = 'Has the exclude tag';

interface Job extends EnqueueOptions {
  documentId: number;
  /** How far the job got: past the decision about the OCR, or in the analysis. Later requests for that step change nothing. */
  step?: 'ocr' | 'analysis';
  /** Someone waits for the result (manual review, the API): never waits for a round of OCR (#1103). */
  priority?: boolean;
  /** A new document that waits was found by a scan, or someone asked for it: see `heldBack`. */
  released?: 'scan' | 'request';
}

/** What the steps before the analysis found: the document and the text the AI gets. */
interface Prepared {
  doc: ArchiveDocument;
  content: string;
}

/** A piece of work: a document in one go, only reading it (a round of OCR), or only analysing it. */
type Work = { kind: 'full' | 'read'; job: Job } | { kind: 'analyse'; job: Job; prepared: Prepared };

/** Requests of someone who waits for the result: they go first and never wait for a round of OCR (#1103). */
const INTERACTIVE_SOURCES = new Set<EnqueueOptions['source']>(['manual', 'api']);
/** Documents queued without anyone asking for them: scan, Paperless workflow webhook, new in the built-in archive. */
const AUTOMATIC_SOURCES = new Set<EnqueueOptions['source']>(['scan', 'webhook', 'ingest']);

/** `deferred`: the AI provider rate-limited the request – the document goes back into the queue. */
export type JobOutcome = 'processed' | 'unchanged' | 'skipped' | 'failed' | 'deferred';

/** First pause after a rate limit; doubles while the provider keeps refusing. */
const RATE_LIMIT_PAUSE_MS = 30_000;
/** With a tag filter the scan does not see every document; deleted ones are looked for separately this often. */
const PRUNE_INTERVAL_MS = 6 * 3_600_000;
const MAX_RATE_LIMIT_PAUSE_MS = 15 * 60_000;

export function validateCron(expr: string): string | null {
  try {
    new Cron(expr, { paused: true }).stop();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export class ProcessingEngine extends EventEmitter<{ job: [documentId: number, outcome: JobOutcome]; idle: [] }> {
  /** Set when the workflow engine runs (server, tests). */
  workflows: WorkflowHooks | null = null;
  private readonly queue: Job[] = [];
  private readonly queued = new Set<number>();
  private readonly active = new Map<number, ProcessingJob>();
  /** The jobs behind `active` (they carry the OCR request). */
  private readonly running = new Map<number, Job>();
  /** What the active jobs do: everything, only the reading, or only the analysis. */
  private readonly kinds = new Map<number, Work['kind']>();
  /** Read in a round of OCR, waiting for the analysis phase (#1103). */
  private readonly parked: { job: Job; prepared: Prepared }[] = [];
  /** The phase of the rounds: reading the waiting documents, or analysing the documents read. */
  private phase: 'ocr' | 'analysis' = 'ocr';
  /**
   * Whether the Ollama server that OCR and analysis share keeps the vision model loaded while it
   * analyses, i.e. both models fit into its memory: then documents are read and analysed in one go,
   * else in rounds. Null until an analysis after a page of the vision model told (see checkBothLoaded).
   */
  private bothLoaded: boolean | null = null;
  /** When the vision model last read a document. */
  private lastVisionReadAt = 0;
  private checkingLoaded = false;
  private cron: Cron | null = null;
  private scanning: Promise<number> | null = null;
  private paused = false;
  private stopped = false;
  private lastScanAt: number | null = null;
  private lastError: string | null = null;
  /** The AI model was used since the queue was last empty. */
  /** Models used since the queue was last empty (null = the one of the AI settings). */
  private readonly modelsUsed = new Set<string | null>();
  /** Rate limited by the AI provider: no new analyses before this time. */
  private cooldownUntil = 0;
  /** Why processing pauses until cooldownUntil. */
  private cooldownReason: NonNullable<ProcessingStatus['pauseReason']> = 'rate_limit';
  private cooldownTimer: NodeJS.Timeout | null = null;
  private rateLimitStreak = 0;
  private lastPruneAt = 0;

  constructor(
    private readonly ctx: AppContext,
    private readonly ocr: OcrService | null = null,
  ) {
    super();
    ctx.config.on('change', (next, prev) => this.onConfigChange(next, prev));
  }

  /** Start scheduling (and run an initial scan) when automatic processing is enabled. */
  start(initialScan = true): void {
    this.stopped = false;
    this.reschedule();
    if (initialScan && this.ctx.cfg.processing.automatic && this.ctx.isConfigured()) {
      // Give the server a moment to come up before the first scan.
      setTimeout(() => void this.scan().catch(() => undefined), 3000).unref();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.cron?.stop();
    this.cron = null;
    if (this.cooldownTimer) clearTimeout(this.cooldownTimer);
    this.cooldownTimer = null;
    this.queue.length = 0;
    this.queued.clear();
    // Read but not analysed: the OCR text is stored, the next scan analyses them without reading again.
    this.parked.length = 0;
    this.phase = 'ocr';
    const deadline = Date.now() + 15_000;
    while (this.active.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  }

  private onConfigChange(next: AppConfig, prev: AppConfig): void {
    const relevant = (c: AppConfig) => JSON.stringify([c.processing.automatic, c.processing.scanInterval, c.setupCompleted]);
    if (relevant(next) !== relevant(prev)) this.reschedule();
    // Other models or another server: whether both fit is not known any more.
    const models = (c: AppConfig) =>
      JSON.stringify([c.ocr.engine, c.ocr.vision.url, c.ocr.vision.model, c.ai.provider, c.ai.ollama.url, c.ai.ollama.model, c.ai.custom.baseUrl, c.ai.custom.model]);
    if (models(next) !== models(prev)) this.bothLoaded = null;
  }

  private reschedule(): void {
    this.cron?.stop();
    this.cron = null;
    const p = this.ctx.cfg.processing;
    if (this.stopped || !p.automatic || !this.ctx.cfg.setupCompleted) return;
    const problem = validateCron(p.scanInterval);
    if (problem) {
      this.lastError = `Invalid scan interval "${p.scanInterval}": ${problem}`;
      log.error(this.lastError);
      return;
    }
    this.cron = new Cron(p.scanInterval, { protect: true }, () => {
      if (!this.paused) void this.scan().catch(() => undefined);
    });
    log.info(`Automatic processing scheduled (${p.scanInterval}), next run ${this.cron.nextRun()?.toISOString()}`);
  }

  pause(): void {
    this.paused = true;
    log.info('Processing paused');
  }

  resume(): void {
    this.paused = false;
    log.info('Processing resumed');
    this.pump();
  }

  /**
   * State of the queue. With `libs` (a scope restricted to libraries of the built-in archive) the
   * documents, titles and counts are limited to those libraries; the queue state stays global.
   */
  status(libs?: number[] | null): ProcessingStatus {
    const last = this.ctx.repos.documents.lastProcessed(libs);
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    let current = [...this.active.values()];
    if (libs && current.length) {
      const visible = new Set(
        (
          this.ctx.db
            .prepare('SELECT id FROM lib_documents WHERE id IN (SELECT value FROM json_each(?)) AND library_id IN (SELECT value FROM json_each(?))')
            .all(JSON.stringify(current.map((c) => c.documentId)), JSON.stringify(libs)) as { id: number }[]
        ).map((r) => r.id),
      );
      current = current.filter((c) => visible.has(c.documentId));
    }
    return {
      running: this.active.size > 0,
      paused: this.paused,
      automatic: this.ctx.cfg.processing.automatic,
      scanning: this.scanning !== null,
      current,
      queued: this.queue.length + this.parked.length,
      lastScanAt: this.lastScanAt,
      nextScanAt: this.cron?.nextRun()?.getTime() ?? null,
      lastError: this.lastError,
      rateLimitedUntil: this.cooldownUntil > Date.now() ? this.cooldownUntil : null,
      pauseReason: this.cooldownUntil > Date.now() ? this.cooldownReason : null,
      lastProcessed: last ? { documentId: last.id, title: last.title, processedAt: last.processed_at ?? last.updated_at } : null,
      processedToday: this.ctx.repos.documents.processedSince(startOfDay.getTime(), libs),
      counts: this.ctx.repos.documents.counts(libs),
      rounds: this.inRounds()
        ? { phase: this.phase, waitingForOcr: this.queue.length, waitingForAnalysis: this.parked.length }
        : null,
    };
  }

  /**
   * The OCR and the analysis take turns on one model server: read first, then analyse (#1103). Only
   * when the server cannot keep both models loaded: Ollama tells (checkBothLoaded), until then every
   * document is read and analysed in one go. An OpenAI-compatible server cannot tell: always rounds.
   */
  private inRounds(): boolean {
    if (this.ocr === null || !ocrInRounds(this.ctx.cfg)) return false;
    return sharedOllamaServer(this.ctx.cfg) === null || this.bothLoaded === false;
  }

  /**
   * After an analysis that came soon after a document read by the vision model on the same Ollama
   * server: does Ollama still hold the vision model? Then both models fit into its memory and every
   * document is read and analysed in one go; else Ollama unloads one for the other and the documents
   * are read in rounds. Asked after every such analysis, so a change (another model loaded on the
   * server meanwhile, more memory) switches the way back. A model that Ollama unloaded because its
   * keep-alive ran out (5 minutes by default) is not taken for one unloaded for lack of memory.
   */
  private async checkBothLoaded(): Promise<void> {
    const server = sharedOllamaServer(this.ctx.cfg);
    if (!server || this.checkingLoaded || Date.now() - this.lastVisionReadAt > 4 * 60_000) return;
    this.checkingLoaded = true;
    try {
      const vision = this.ctx.cfg.ocr.vision.model.trim();
      const holds = await ollamaHolds(server, vision);
      if (holds === null || holds === this.bothLoaded) return;
      this.bothLoaded = holds;
      log.info(
        holds
          ? `Ollama keeps ${vision} loaded next to the analysis model: every document is read and analysed in one go`
          : `Ollama unloads ${vision} for the analysis model: the waiting documents are read first and analysed after, in rounds`,
      );
      this.pump();
    } finally {
      this.checkingLoaded = false;
    }
  }

  /** Look for documents that need processing and queue them. Returns the number of queued documents. */
  scan(): Promise<number> {
    this.scanning ??= this.doScan().finally(() => {
      this.scanning = null;
    });
    return this.scanning;
  }

  /**
   * Ids of the named tags in every metadata namespace (Paperless-ngx has one, the built-in archive
   * one per library).
   */
  private async tagIds(names: string[]): Promise<number[]> {
    if (!names.length) return [];
    const ids: number[] = [];
    for (const lib of await this.ctx.backend().metadataScopes()) {
      const meta = this.ctx.metadata(lib);
      await meta.snapshot(true);
      ids.push(...(await meta.resolveTags(names, false)).ids);
    }
    return [...new Set(ids)];
  }

  private async doScan(): Promise<number> {
    if (!this.ctx.isConfigured()) throw new NotConfiguredError('Setup is not complete – skipping scan');
    const p = this.ctx.cfg.processing;
    const backend = this.ctx.backend();
    try {
      let tagFilter: number[] | undefined;
      if (p.onlyTagged) {
        const ids = await this.tagIds(p.tags);
        if (!ids.length) {
          log.warn(`"Only process tagged documents" is enabled, but none of the tags exist in ${backend.label}: ${p.tags.join(', ') || '(none set)'}`);
          this.lastScanAt = Date.now();
          return 0;
        }
        tagFilter = ids;
      }
      let excludeFilter: number[] | undefined;
      if (p.excludeTags.length) {
        const ids = await this.tagIds(p.excludeTags);
        if (ids.length) excludeFilter = ids;
      }
      const docs = await backend.listDocuments({
        tagsAny: tagFilter,
        tagsNone: excludeFilter,
        fields: ['id', 'title', 'modified'],
        ordering: 'added',
        pageSize: 1000,
      });
      const states = this.ctx.repos.documents.all();
      let count = 0;
      for (const doc of docs) {
        const state = states.get(doc.id);
        // Re-triggered documents (trigger tag added again) are already marked processed: force them.
        if (this.needsProcessing(doc, state, p) && this.enqueue(doc.id, { source: 'scan', force: state?.status === 'processed' })) count++;
      }
      this.lastScanAt = Date.now();
      this.lastError = null;
      log.info(`Scan finished: ${docs.length} documents checked, ${count} queued for processing`);
      await this.pruneDeleted(tagFilter || excludeFilter ? undefined : docs.map((d) => d.id));
      return count;
    } catch (err) {
      this.lastError = describeError(err);
      log.error(`Scan failed: ${this.lastError}`);
      throw err;
    }
  }

  /**
   * Forget the states of documents that were deleted in the archive (or came with an imported 3.x
   * database) – they inflate the statistics. Never fails the scan.
   */
  private async pruneDeleted(listed?: number[]): Promise<void> {
    try {
      if (!listed && Date.now() - this.lastPruneAt < PRUNE_INTERVAL_MS) return;
      const ids = listed ?? (await this.ctx.backend().listDocuments({ fields: ['id'], ordering: 'id', pageSize: 1000 })).map((d) => d.id);
      this.lastPruneAt = Date.now();
      if (!ids.length) return; // an empty archive is more likely missing permissions
      const repo = this.ctx.repos.documents;
      const missing = repo.missing(new Set(ids));
      if (!missing.length) return;
      const known = repo.all().size;
      if (missing.length > 20 && missing.length > known / 2) {
        log.warn(`${missing.length} of ${known} known documents are missing in the archive – not forgetting them (permissions changed?)`);
        return;
      }
      repo.reset(missing);
      log.info(`Forgot the processing state of ${missing.length} deleted document(s)`);
    } catch (err) {
      log.warn(`Could not check for deleted documents: ${describeError(err)}`);
    }
  }

  private needsProcessing(
    doc: Pick<PaperlessDocument, 'id' | 'modified'>,
    state: { status: string; attempts: number; modified: string | null; reason?: string | null } | undefined,
    p: AppConfig['processing'],
  ): boolean {
    if (!state) return true;
    const changed = Boolean(doc.modified && state.modified && doc.modified !== state.modified);
    switch (state.status) {
      case 'processed':
        // Trigger-tag workflow: the tag is removed after processing, so re-adding it re-triggers the AI.
        return p.onlyTagged && p.removeTriggerTags && changed;
      case 'failed':
        return state.attempts < p.maxAttempts || changed;
      case 'skipped':
        // Without text before automatic OCR was enabled: now it can be read.
        if (state.reason === NO_TEXT_REASON && this.ocrAutomatic()) return true;
        // The scan lists no documents with an exclude tag: it is not one any more.
        if (state.reason?.startsWith(EXCLUDED_REASON)) return true;
        return state.reason !== 'reverted' && state.reason !== ANALYSIS_SKIPPED_REASON && state.reason !== STACK_REASON && state.reason !== OCR_ONLY_REASON && state.reason !== IMPORTED_REASON && changed;
      default:
        return true;
    }
  }

  /** The first of the named tags the document carries, if any. */
  private async tagOf(doc: Pick<ArchiveDocument, 'tags' | 'library_id'>, names: string[]): Promise<string | null> {
    if (!names.length || !doc.tags?.length) return null;
    const meta = this.ctx.metadata(doc.library_id ?? null);
    await meta.snapshot();
    // A tag created a moment ago (with this document) is not in the list kept for a minute.
    if (doc.tags.some((id) => meta.tagName(id) === undefined)) await meta.snapshot(true);
    for (const name of names) {
      const [id] = (await meta.resolveTags([name], false)).ids;
      if (id !== undefined && doc.tags.includes(id)) return name;
    }
    return null;
  }

  /**
   * Why a document that nobody asked for does not go to the AI. Documents requested explicitly -
   * manual review, OCR page, API queue, the "analyse" action of a workflow - always do.
   *
   * New documents and versions of the built-in archive are queued as they arrive, not by a scan, so
   * the rules the scan applies are checked here (#1213). Without an exclude tag they get no state:
   * the next scan finds them, once automatic processing is on or the trigger tag is set.
   */
  private async heldBack(job: Job, doc: ArchiveDocument): Promise<{ reason: string; excluded: boolean } | null> {
    if (!AUTOMATIC_SOURCES.has(job.source) || job.released === 'request' || job.analysis) return null;
    const p = this.ctx.cfg.processing;
    const excluded = await this.tagOf(doc, p.excludeTags);
    if (excluded) return { reason: `${EXCLUDED_REASON} "${excluded}"`, excluded: true };
    if (job.source !== 'ingest' || job.released === 'scan') return null;
    if (!p.automatic) return { reason: 'automatic processing is off', excluded: false };
    // A new version of a document that was analysed: it had its trigger tag then.
    const analysed = this.ctx.repos.documents.get(job.documentId)?.status === 'processed';
    if (p.onlyTagged && !analysed && !(await this.tagOf(doc, p.tags))) return { reason: 'it has none of the trigger tags', excluded: false };
    return null;
  }

  /**
   * Whether a document with the pages of another one gets its missing text read (`unread`): not
   * without a usable OCR, and not by a vision model when the AI must not have the document.
   */
  async readsUnread(documentId: number): Promise<boolean> {
    if (!this.ocr?.mayReadPages() || !(await this.ocr.canRead())) return false;
    if (this.ctx.cfg.ocr.engine !== 'vision') return true;
    return !(await this.heldBack({ documentId, source: 'ingest' }, await this.ctx.backend().getDocument(documentId)));
  }

  /** The state of a document that is held back: a new version of an analysed one keeps its analysis. */
  private hold(doc: ArchiveDocument, held: { reason: string; excluded: boolean }): JobOutcome {
    const repo = this.ctx.repos.documents;
    if (repo.get(doc.id)?.status === 'processed') repo.markProcessed(doc.id, doc.title, doc.modified ?? null);
    else if (held.excluded) repo.markSkipped(doc.id, doc.title, held.reason, doc.modified ?? null);
    log.info(`Document ${doc.id} stays without AI analysis: ${held.reason}`);
    return 'skipped';
  }

  private ocrAutomatic(): boolean {
    const o = this.ctx.cfg.ocr;
    return Boolean(this.ocr) && o.enabled && o.mode !== 'manual';
  }

  /**
   * OCR runs requested on the OCR page: waiting in the queue, or taken from it and not finished
   * yet (being read, analysed, or between the two – there is no gap where a job is not listed).
   */
  ocrJobs(): { queued: Set<number>; running: Set<number> } {
    return {
      queued: new Set(this.queue.filter((j) => j.ocr).map((j) => j.documentId)),
      running: new Set(
        [...this.running.values(), ...this.parked.map((p) => p.job)].filter((j) => j.ocr).map((j) => j.documentId),
      ),
    };
  }

  /**
   * Queue a document. Returns false if it is already queued, read and waiting for the analysis, or
   * being processed: the request then changes that job instead of being dropped (see `upgrade`).
   */
  enqueue(documentId: number, opts: EnqueueOptions): boolean {
    const waiting =
      this.running.get(documentId) ??
      (this.queued.has(documentId) ? this.queue.find((j) => j.documentId === documentId) : undefined) ??
      this.parked.find((p) => p.job.documentId === documentId)?.job;
    if (waiting || this.active.has(documentId)) {
      if (waiting) this.upgrade(waiting, opts);
      queueMicrotask(() => this.pump());
      return false;
    }
    this.queue.push({ documentId, ...opts });
    this.queued.add(documentId);
    queueMicrotask(() => this.pump());
    return true;
  }

  /**
   * A request for a document that waits or is being processed. An OCR request before the reading
   * makes the job read it; an analysis request (the "analyse" action of a workflow) before the
   * analysis makes the job analyse it that way, also when a workflow or the intake option had
   * skipped the analysis. A request that comes later changes nothing: the document is being read or
   * analysed already (and an "after the analysis" workflow does not analyse it over and over).
   */
  private upgrade(job: Job, opts: EnqueueOptions): void {
    // Only the text is asked for (OCR action of a workflow, OCR without analysis): a new document stays one (see `heldBack`).
    const textOnly = opts.source === 'workflow' || opts.analyze === false;
    const source = job.source === 'ingest' && textOnly ? job.source : opts.source;
    if (opts.ocr && !job.ocr && !job.step) Object.assign(job, { ocr: true, force: true, source });
    if (opts.analysis && job.step !== 'analysis') {
      Object.assign(job, { analysis: opts.analysis, force: true, analyze: undefined });
      log.info(`Document ${job.documentId}: analysis of the workflow "${opts.analysis.workflow}" taken over by the waiting job`);
    }
    // Stored without the analysis (upload option, a split), and now the user asks for it while the
    // document still waits for its OCR.
    if (job.analyze === false && opts.force && opts.analyze === undefined && (opts.source === 'manual' || opts.source === 'api'))
      Object.assign(job, { analyze: undefined, force: true, source: opts.source });
    if (opts.unread && !job.step) job.unread = true;
    if (INTERACTIVE_SOURCES.has(opts.source)) job.priority = true;
    if (opts.source === 'scan') job.released ??= 'scan';
    else if (!AUTOMATIC_SOURCES.has(opts.source) && opts.source !== 'workflow' && opts.analyze !== false) job.released = 'request';
  }

  get queueLength(): number {
    return this.queue.length + this.parked.length;
  }

  /**
   * Documents waiting in the queue or being processed now; while processing is paused, only those
   * being processed. The search index takes them once the AI is done, not twice (#1096).
   */
  pendingDocuments(): Set<number> {
    const waiting = this.paused ? [] : [...this.queued, ...this.parked.map((p) => p.job.documentId)];
    return new Set([...waiting, ...this.active.keys()]);
  }

  private pump(): void {
    if (this.paused || this.stopped) return;
    const wait = this.cooldownUntil - Date.now();
    if (wait > 0) {
      this.cooldownTimer ??= setTimeout(() => {
        this.cooldownTimer = null;
        this.pump();
      }, wait);
      this.cooldownTimer.unref?.();
      return;
    }
    const limit = this.ctx.cfg.processing.concurrency;
    while (this.active.size < limit) {
      const work = this.nextWork();
      if (!work) break;
      this.begin(work);
    }
  }

  /**
   * The next piece of work. Normally each document is read and analysed in one go. In rounds
   * (#1103) every waiting document is read first, also those that arrive meanwhile, and then all of
   * them are analysed, so that the model server loads each model once per round instead of once
   * per document. Requests of someone who waits for the result go first, in one go.
   */
  private nextWork(): Work | null {
    const take = (i: number): Job => {
      const [job] = this.queue.splice(i, 1);
      this.queued.delete(job.documentId);
      return job;
    };
    const analyse = (i: number): Work => {
      const [p] = this.parked.splice(i, 1);
      return { kind: 'analyse', job: p.job, prepared: p.prepared };
    };
    if (!this.inRounds()) {
      // Read in a round before the settings changed: analyse those first.
      if (this.parked.length) return analyse(0);
      return this.queue.length ? { kind: 'full', job: take(0) } : null;
    }
    const urgent = (j: Job) => Boolean(j.priority) || INTERACTIVE_SOURCES.has(j.source);
    const urgentRead = this.parked.findIndex((p) => urgent(p.job));
    if (urgentRead >= 0) return analyse(urgentRead);
    const urgentQueued = this.queue.findIndex(urgent);
    if (urgentQueued >= 0) return { kind: 'full', job: take(urgentQueued) };
    if (this.phase === 'ocr') {
      if (this.queue.length) return { kind: 'read', job: take(0) };
      // The round of OCR ends when its last document is read.
      if (this.busyWith('read') || !this.parked.length) return null;
      this.phase = 'analysis';
      log.info(
        `Read ${this.parked.length} document(s): analysing them now, then reading the next ones (OCR and analysis take turns on one model server)`,
      );
    }
    if (this.parked.length) return analyse(0);
    if (this.busyWith('analyse')) return null;
    this.phase = 'ocr';
    return this.queue.length ? { kind: 'read', job: take(0) } : null;
  }

  private busyWith(kind: Work['kind']): boolean {
    for (const k of this.kinds.values()) if (k === kind) return true;
    return false;
  }

  private begin(work: Work): void {
    const { job } = work;
    const id = job.documentId;
    const info: ProcessingJob = {
      documentId: id,
      title: work.kind === 'analyse' ? (work.prepared.doc.title ?? null) : null,
      source: job.source,
      startedAt: Date.now(),
      stage: work.kind === 'analyse' ? 'analyzing' : 'loading',
    };
    this.active.set(id, info);
    this.running.set(id, job);
    this.kinds.set(id, work.kind);
    const task: Promise<JobOutcome | 'read'> =
      work.kind === 'analyse'
        ? this.analyse(job, info, work.prepared, true)
        : work.kind === 'read'
          ? this.prepare(job, info).then((r) => (typeof r === 'string' ? r : this.park(job, r)))
          : this.run(job, info);
    void task
      .then((outcome) => {
        if (outcome === 'read') return;
        if (outcome === 'deferred') {
          // Retried after the pause, without counting an attempt: a document read already waits
          // for the analysis again, any other goes back to the front of the queue.
          if (this.stopped) return;
          if (work.kind === 'analyse') {
            job.step = 'ocr';
            this.parked.unshift({ job, prepared: work.prepared });
          } else if (!this.queued.has(id)) {
            this.queue.unshift(job);
            this.queued.add(id);
          }
          return;
        }
        if (outcome !== 'failed') this.rateLimitStreak = 0;
        this.emit('job', id, outcome);
      })
      .finally(() => {
        this.active.delete(id);
        this.running.delete(id);
        this.kinds.delete(id);
        if (!this.active.size && !this.queue.length && !this.parked.length) this.onIdle();
        this.pump();
      });
  }

  /** Read in a round of OCR: the document waits for the analysis phase (#1103). */
  private park(job: Job, prepared: Prepared): 'read' {
    if (!this.stopped) this.parked.push({ job, prepared });
    return 'read';
  }

  private onIdle(): void {
    this.emit('idle');
    if (!this.modelsUsed.size) return;
    const models = [...this.modelsUsed];
    this.modelsUsed.clear();
    const ai = this.ctx.cfg.ai;
    if (ai.provider !== 'ollama' || !ai.ollama.unloadWhenIdle) return;
    // Free the GPU memory for other applications until the next document arrives.
    for (const model of models) void this.unloadModel(model);
  }

  private async unloadModel(model: string | null): Promise<void> {
    try {
      const llm = this.ctx.llm(model);
      await llm.unload?.();
      log.info(`Queue is empty – unloaded ${llm.model} from Ollama`);
    } catch (err) {
      log.warn(`Could not unload the Ollama model: ${describeError(err)}`);
    }
  }

  /** Process a single document: read it if needed, then analyse it. Never throws. */
  async run(job: Job, info?: ProcessingJob): Promise<JobOutcome> {
    const prepared = await this.prepare(job, info);
    return typeof prepared === 'string' ? prepared : this.analyse(job, info, prepared, false);
  }

  /**
   * Everything before the analysis: the workflows of a new document, the checks and the OCR. Ends
   * with an outcome (skipped, failed …) or with the document and the text the AI is to get. Never throws.
   */
  private async prepare(job: Job, info?: ProcessingJob): Promise<JobOutcome | Prepared> {
    const { documentId } = job;
    const repo = this.ctx.repos.documents;
    let doc: ArchiveDocument | undefined;
    job.step = undefined;
    try {
      // A new document: its document.added workflows may move it or skip the analysis first.
      if (this.workflows && job.source === 'ingest') {
        if (info) info.stage = 'workflows';
        await this.workflows.settle(documentId);
      }
      if (!job.force) {
        const state = repo.get(documentId);
        if (state?.status === 'processed') return 'unchanged';
        // Marked while the job waited (a migration cutover without analysis): as the scan would decide now.
        if (state?.status === 'skipped' && state.reason === IMPORTED_REASON) return 'unchanged';
      }
      doc = await this.ctx.backend().getDocument(documentId);
      if (info) info.title = doc.title;
      let held = await this.heldBack(job, doc);
      if (held && job.source !== 'ingest') {
        repo.markSkipped(documentId, doc.title, held.reason, doc.modified ?? null);
        log.info(`Skipping document ${documentId}: ${held.reason}`);
        return 'skipped';
      }
      if (doc.user_can_change === false) {
        repo.markSkipped(documentId, doc.title, 'The Paperless user of Paperless-AI has no permission to change this document', doc.modified ?? null);
        log.info(`Skipping document ${documentId}: no change permission`);
        return 'skipped';
      }
      let content = doc.content ?? '';
      let ocrTried = false;
      let ocrError: string | null = null;
      // From here on an OCR request changes nothing: the document is read now or not at all.
      job.step = 'ocr';
      // A new document that is held back is still read, so the search finds it - but not by a vision
      // model: that is an AI as well.
      const mayRead = !held || this.ctx.cfg.ocr.engine !== 'vision';
      if (this.ocr && (job.ocr || (mayRead && ((job.unread && this.ocr.mayReadPages()) || this.ocr.autoNeeded(doc))))) {
        // OCR first, so the AI sees the text it produces.
        ocrTried = true;
        if (info) info.stage = 'ocr';
        try {
          const read = await this.ocr.read(doc, {
            onProgress: (page, pages) => {
              if (info) info.stage = `ocr ${page}/${pages}`;
            },
          });
          // A worse OCR text (e.g. of handwriting) does not replace a usable Paperless text for the AI either.
          if (read.better && read.text.trim().length >= 10) content = read.text;
          doc = read.doc;
        } catch (err) {
          // The vision model's service keeps refusing for now: the document waits for it (#1118).
          if (err instanceof OcrServiceBusyError) throw err;
          // The Paperless text (if any) is still worth an analysis.
          ocrError = describeError(err);
          log.warn(`OCR of document ${documentId} failed – continuing with the text from Paperless: ${ocrError}`);
        }
        if (this.ctx.cfg.ocr.engine === 'vision') this.lastVisionReadAt = Date.now();
      } else if (this.ocr) {
        content = this.ocr.storedText(doc) ?? content;
        if (this.ctx.cfg.ocr.enabled) this.ocr.assess(doc);
      }
      const skippedBy = this.workflows?.takeSkip(documentId) ?? null;
      // A stack stays one until it is split or analysed, also when it is read again or gets a new version.
      const stack = job.analyze === false && repo.get(documentId)?.reason === STACK_REASON;
      if (skippedBy && !job.force && !stack) {
        repo.markSkipped(documentId, doc.title, skippedBy, doc.modified ?? null);
        log.info(`Document ${documentId}: ${skippedBy}`);
        return 'skipped';
      }
      // Asked for while it was read: then it is analysed after all.
      if (held) held = await this.heldBack(job, doc);
      if (held && job.analyze !== false) return this.hold(doc, held);
      if (job.analyze === false) {
        const state = repo.get(documentId);
        // A new version of an analysed document keeps its analysis; new documents wait for one.
        if (state?.status === 'processed') repo.markProcessed(documentId, doc.title, doc.modified ?? null);
        // A new version of a document that still waits for a scan: it goes on waiting.
        else if (!state && job.source === 'ingest' && job.force && !job.ocr) return 'skipped';
        else repo.markSkipped(documentId, doc.title, stack ? STACK_REASON : job.ocr ? OCR_ONLY_REASON : ANALYSIS_SKIPPED_REASON, doc.modified ?? null);
        if (ocrError) log.warn(`Document ${documentId}: OCR failed, the text from Paperless stays (no AI analysis requested)`);
        else log.info(`Document ${documentId} stored without AI analysis (${job.ocr ? 'OCR only, on request' : 'intake option'})`);
        return 'skipped';
      }
      if (content.trim().length < 10) {
        // A failed OCR run is an error (retried up to maxAttempts), not a document without text.
        if (ocrError) throw new Error(`OCR failed: ${ocrError}`);
        const reason = ocrTried ? NO_TEXT_AFTER_OCR : NO_TEXT_REASON;
        repo.markSkipped(documentId, doc.title, reason, doc.modified ?? null);
        log.info(`Skipping document ${documentId}: ${reason.toLowerCase()}`);
        return 'skipped';
      }
      return { doc, content };
    } catch (err) {
      return this.failed(documentId, doc, err);
    }
  }

  /**
   * The AI analysis of a prepared document. `again`: it was read in a round of OCR (#1103) and
   * waited since: it is loaded again, someone may have changed it meanwhile. Never throws.
   */
  private async analyse(job: Job, info: ProcessingJob | undefined, prepared: Prepared, again: boolean): Promise<JobOutcome> {
    const { documentId } = job;
    const repo = this.ctx.repos.documents;
    const { content } = prepared;
    let doc = prepared.doc;
    // From here on an analysis request changes nothing: the document is being analysed.
    job.step = 'analysis';
    try {
      if (again) {
        doc = await this.ctx.backend().getDocument(documentId);
        if (info) info.title = doc.title;
        const held = await this.heldBack(job, doc);
        if (held) return this.hold(doc, held);
      }
      if (info) info.stage = 'analyzing';
      // A prompt sent with the request (webhook, API) wins; then the "analyze" action that queued the
      // job; otherwise the workflows before the analysis (prompt rules).
      let shaping: AnalysisPlan | null = null;
      if (job.analysis) shaping = planFromAction(this.ctx, job.analysis.prompt, job.analysis.overrides, job.analysis.workflow);
      else if (!job.prompt) shaping = await planAnalysis(this.ctx, doc, { record: true, intake: job.intake });
      if (shaping?.skip) {
        repo.markSkipped(documentId, doc.title, shaping.skip, doc.modified ?? null);
        log.info(`Document ${documentId}: ${shaping.skip}`);
        return 'skipped';
      }
      const processing = shaping?.processing ?? this.ctx.cfg.processing;
      this.modelsUsed.add(shaping?.model ?? null);
      log.info(`Analyzing document ${documentId} "${doc.title}"${shaping?.source ? ` with ${shaping.prompt ? `the prompt "${shaping.prompt.name}"` : 'the system prompt'} (workflow "${shaping.source.name}")` : ''}`);
      const analysis = await analyzeContent(this.ctx, content, {
        feature: 'process',
        documentId,
        customPrompt: job.prompt ?? shaping?.prompt?.prompt,
        filename: doc.original_file_name,
        processing: shaping?.processing,
        model: shaping?.model ?? undefined,
        libraryId: doc.library_id ?? null,
      });
      // The analysis model is loaded now: did the vision model stay? (OCR and analysis in rounds, #1103)
      void this.checkBothLoaded();
      if (info) info.stage = 'saving';
      const plan = await planAutomaticUpdate(this.ctx, doc, analysis.suggestion, processing);
      const updated = await applyPlannedUpdate(this.ctx, doc, plan, {
        source: job.source,
        analysis,
        prompt: shaping?.prompt ? { id: shaping.prompt.id, name: shaping.prompt.name } : null,
      });
      // Our own change must not make the OCR text look outdated; the OCR page shows the new title.
      this.ctx.repos.ocr.followVersion(documentId, doc.modified ?? null, updated.modified ?? null);
      if (processing.functions.events) {
        const found = this.ctx.repos.calendar.replaceForDocument(documentId, updated.title ?? null, analysis.suggestion.events ?? []);
        if (found) log.info(`Found ${found} date(s) for the calendar in document ${documentId}`);
      }
      this.ocr?.assess({ ...updated, content: updated.content ?? doc.content });
      log.info(
        `Processed document ${documentId} → "${updated.title}" (${analysis.usage.totalTokens} tokens, ${(analysis.durationMs / 1000).toFixed(1)}s${analysis.truncated ? ', content truncated' : ''})`,
      );
      return 'processed';
    } catch (err) {
      return this.failed(documentId, doc, err);
    }
  }

  /** The outcome of an error: a pause when the AI provider or the archive cannot serve, else a failed attempt. */
  private failed(documentId: number, doc: ArchiveDocument | undefined, err: unknown): JobOutcome {
    if (err instanceof OcrServiceBusyError) {
      const pause = this.startCooldown(err.retryAfterMs, 'ocr_unavailable');
      log.warn(`${err.message} (document ${documentId}): pausing processing for ${Math.round(pause / 1000)}s`);
      return 'deferred';
    }
    if (err instanceof AiError && err.rateLimited) {
      const pause = this.startCooldown(err.info.retryAfterMs, 'rate_limit');
      log.warn(`The AI provider rate-limited the request for document ${documentId} – pausing processing for ${Math.round(pause / 1000)}s`);
      return 'deferred';
    }
    // Not the document's fault: the AI provider or Paperless-ngx cannot be reached. Every document
    // would fail the same way and lose an attempt, so the queue waits instead (#1091).
    const unreachable = unreachableService(err);
    if (unreachable) {
      const pause = this.startCooldown(unreachable.retryAfterMs, unreachable.reason);
      log.warn(
        `${unreachable.reason === 'ai_unavailable' ? 'The AI provider' : 'Paperless-ngx'} cannot be reached (${describeError(err)}): ` +
          `pausing processing for ${Math.round(pause / 1000)}s, document ${documentId} stays queued`,
      );
      return 'deferred';
    }
    const reason = describeError(err);
    const attempts = this.ctx.repos.documents.markFailed(documentId, doc?.title ?? null, reason, doc?.modified ?? null);
    const maxAttempts = this.ctx.cfg.processing.maxAttempts;
    log.error(`Processing document ${documentId} failed (attempt ${attempts}/${maxAttempts}): ${reason}`);
    this.lastError = `Document ${documentId}: ${reason}`;
    this.ctx.events.emitSignal({ type: 'analysis.failed', id: documentId, libraryId: doc?.library_id ?? null, reason, attempts, maxAttempts, final: attempts >= maxAttempts });
    return 'failed';
  }

  private startCooldown(retryAfter: number | undefined, reason: NonNullable<ProcessingStatus['pauseReason']>): number {
    this.rateLimitStreak++;
    const backoff = RATE_LIMIT_PAUSE_MS * 2 ** (this.rateLimitStreak - 1);
    // A Retry-After of the provider wins (the HTTP layer already waited for short ones a few times).
    const pause = Math.min(retryAfter !== undefined ? Math.max(retryAfter, 1000 * 2 ** (this.rateLimitStreak - 1)) : backoff, MAX_RATE_LIMIT_PAUSE_MS);
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + pause);
    this.cooldownReason = reason;
    return pause;
  }

  /** The text of a document as the analysis gets it, when OCR read a better one than the archive has. */
  textOf(doc: ArchiveDocument): string | null {
    return this.ocr?.storedText(doc) ?? null;
  }

  /** Wait until the queue is empty (used by tests and the synchronous scan endpoint). */
  async drain(timeoutMs = 600_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while ((this.queue.length || this.active.size || this.parked.length) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

/**
 * The AI provider or Paperless-ngx could not be reached (network, DNS, 502/503/504), not our own
 * time limit: waiting helps, and the document is not at fault (#1091).
 */
export function unreachableService(err: unknown): { reason: 'ai_unavailable' | 'archive_unavailable'; retryAfterMs?: number } | null {
  if (err instanceof AiError) return err.unavailable ? { reason: 'ai_unavailable', retryAfterMs: err.info.retryAfterMs } : null;
  if (err instanceof PaperlessError && err.cause instanceof HttpError && err.cause.unreachable) {
    return { reason: 'archive_unavailable', retryAfterMs: err.cause.retryAfterMs };
  }
  return null;
}
