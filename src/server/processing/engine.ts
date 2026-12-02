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
import { describeError } from '../util/http.js';
import { logger } from '../logger.js';
import type { OcrService } from '../ocr/service.js';
import { unloadVisionModel } from '../ocr/vision.js';
import { insideQueue, setQueueBusy } from '../ai/gate.js';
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
/** Imported from Paperless-ngx with its metadata (new ids, no AI analysis chosen). */
export const IMPORTED_REASON = 'Imported from Paperless-ngx – not analysed';

interface Job extends EnqueueOptions {
  documentId: number;
}

/** What the read stage of a job hands to its analysis. */
interface JobState {
  doc?: ArchiveDocument;
  content: string;
  /** OCR was run for the document (successfully or not). */
  ocrTried: boolean;
  ocrError: string | null;
}

/** Whether two Ollama addresses point to the same server (and so most likely to the same GPU). */
export function sameOllamaServer(a: string, b: string): boolean {
  try {
    const host = (u: string) => {
      const url = new URL(u.trim());
      return `${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
    };
    return host(a) === host(b);
  } catch {
    return false;
  }
}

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
  private cooldownTimer: NodeJS.Timeout | null = null;
  private rateLimitStreak = 0;
  private lastPruneAt = 0;
  /** A batch (all documents read first, then all analysed) is running. */
  private batching = false;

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
    setQueueBusy(false);
    const deadline = Date.now() + 15_000;
    while (this.active.size && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  }

  private onConfigChange(next: AppConfig, prev: AppConfig): void {
    const relevant = (c: AppConfig) => JSON.stringify([c.processing.automatic, c.processing.scanInterval, c.setupCompleted]);
    if (relevant(next) !== relevant(prev)) this.reschedule();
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
    if (!this.active.size) setQueueBusy(false);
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
      queued: this.queue.length,
      lastScanAt: this.lastScanAt,
      nextScanAt: this.cron?.nextRun()?.getTime() ?? null,
      lastError: this.lastError,
      rateLimitedUntil: this.cooldownUntil > Date.now() ? this.cooldownUntil : null,
      lastProcessed: last ? { documentId: last.id, title: last.title, processedAt: last.processed_at ?? last.updated_at } : null,
      processedToday: this.ctx.repos.documents.processedSince(startOfDay.getTime(), libs),
      counts: this.ctx.repos.documents.counts(libs),
    };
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
        return state.reason !== 'reverted' && state.reason !== ANALYSIS_SKIPPED_REASON && state.reason !== IMPORTED_REASON && changed;
      default:
        return true;
    }
  }

  /** The first exclude tag (Settings → Processing) the document carries, if any. */
  private async excludeTag(doc: Pick<ArchiveDocument, 'tags' | 'library_id'>): Promise<string | null> {
    const names = this.ctx.cfg.processing.excludeTags;
    if (!names.length || !doc.tags?.length) return null;
    const meta = this.ctx.metadata(doc.library_id ?? null);
    for (const name of names) {
      const [id] = (await meta.resolveTags([name], false)).ids;
      if (id !== undefined && doc.tags.includes(id)) return name;
    }
    return null;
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
      running: new Set([...this.running.values()].filter((j) => j.ocr).map((j) => j.documentId)),
    };
  }

  /** Queue a document. Returns false if it is already queued or being processed. */
  enqueue(documentId: number, opts: EnqueueOptions): boolean {
    if (this.active.has(documentId)) return false;
    if (this.queued.has(documentId)) {
      // Already waiting: an OCR request upgrades the queued job instead of being dropped.
      const job = this.queue.find((j) => j.documentId === documentId);
      if (job && opts.ocr && !job.ocr) Object.assign(job, { ocr: true, force: true, source: opts.source });
      return false;
    }
    this.queue.push({ documentId, ...opts });
    this.queued.add(documentId);
    queueMicrotask(() => this.pump());
    return true;
  }

  get queueLength(): number {
    return this.queue.length;
  }

  /**
   * OCR and analysis by two models of the same Ollama server: one GPU, so every switch between the
   * models unloads one and loads the other. In batches, all queued documents are read first and
   * analysed after that – one switch per batch instead of two per document.
   */
  private batchMode(): boolean {
    const o = this.ctx.cfg.ocr;
    const ai = this.ctx.cfg.ai;
    if (!this.ocr || !o.enabled || o.engine !== 'vision' || o.vision.provider !== 'ollama' || ai.provider !== 'ollama') return false;
    return sameOllamaServer(o.vision.url, ai.ollama.url);
  }

  private pump(): void {
    if (this.paused || this.stopped || this.batching) return;
    const wait = this.cooldownUntil - Date.now();
    if (wait > 0) {
      this.cooldownTimer ??= setTimeout(() => {
        this.cooldownTimer = null;
        this.pump();
      }, wait);
      this.cooldownTimer.unref?.();
      return;
    }
    if (this.queue.length && this.batchMode()) {
      if (!this.active.size) void this.runBatch();
      return;
    }
    const limit = this.ctx.cfg.processing.concurrency;
    while (this.active.size < limit && this.queue.length) {
      const job = this.queue.shift()!;
      this.queued.delete(job.documentId);
      const info = this.startJob(job);
      setQueueBusy(true);
      void this.run(job, info)
        .then((outcome) => this.settleJob(job, outcome))
        .finally(() => this.endJob(job));
    }
  }

  private startJob(job: Job): ProcessingJob {
    const info: ProcessingJob = { documentId: job.documentId, title: null, source: job.source, startedAt: Date.now(), stage: 'loading' };
    this.active.set(job.documentId, info);
    this.running.set(job.documentId, job);
    return info;
  }

  private settleJob(job: Job, outcome: JobOutcome): void {
    if (outcome === 'deferred') {
      // Back to the front of the queue – it is retried after the pause, without counting an attempt.
      if (!this.queued.has(job.documentId)) {
        this.queue.unshift(job);
        this.queued.add(job.documentId);
      }
      return;
    }
    if (outcome !== 'failed') this.rateLimitStreak = 0;
    this.emit('job', job.documentId, outcome);
  }

  private endJob(job: Job, pump = true): void {
    this.active.delete(job.documentId);
    this.running.delete(job.documentId);
    if (!this.active.size && (!this.queue.length || this.paused || this.stopped)) {
      setQueueBusy(false);
      if (!this.queue.length) this.onIdle();
    }
    if (pump) this.pump();
  }

  /** Read all queued documents, unload the OCR model, then analyse them (see batchMode). */
  private async runBatch(): Promise<void> {
    this.batching = true;
    setQueueBusy(true);
    const entries = this.queue.splice(0).map((job) => {
      this.queued.delete(job.documentId);
      const info = this.startJob(job);
      info.stage = 'queued';
      return { job, info, state: { content: '', ocrTried: false, ocrError: null } as JobState, outcome: null as JobOutcome | null, done: false };
    });
    const finish = (e: (typeof entries)[number], outcome: JobOutcome) => {
      e.done = true;
      this.settleJob(e.job, outcome);
      this.endJob(e.job, false);
    };
    const halted = () => this.paused || this.stopped || this.cooldownUntil > Date.now();
    try {
      await insideQueue(async () => {
        let read = 0;
        for (const e of entries) {
          if (halted()) break;
          const outcome = await this.guarded(e.job, e.state, () => this.read(e.job, e.info, e.state));
          if (e.state.ocrTried) read++;
          if (outcome !== null) finish(e, outcome);
          else e.info.stage = 'waiting for analysis';
        }
        const vision = this.ctx.cfg.ocr.vision;
        if (read && entries.some((e) => !e.done) && !halted()) {
          log.info(`Read ${read} document(s) with ${vision.model} – unloading it from Ollama before the analysis`);
          await unloadVisionModel(vision);
        }
        for (const e of entries) {
          if (e.done || halted()) continue;
          finish(e, await this.guarded(e.job, e.state, () => this.analyze(e.job, e.info, e.state)) ?? 'failed');
        }
      });
    } finally {
      // Paused, stopped or rate limited: what was not done goes back to the front of the queue.
      const rest = entries.filter((e) => !e.done).reverse();
      for (const e of rest) {
        this.endJob(e.job, false);
        if (!this.stopped && !this.queued.has(e.job.documentId)) {
          this.queue.unshift(e.job);
          this.queued.add(e.job.documentId);
        }
      }
      this.batching = false;
      if (!this.active.size && (!this.queue.length || this.paused || this.stopped)) setQueueBusy(false);
      this.pump();
    }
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

  /** Process a single document. Never throws. */
  async run(job: Job, info?: ProcessingJob): Promise<JobOutcome> {
    return insideQueue(async () => {
      const state: JobState = { content: '', ocrTried: false, ocrError: null };
      const early = await this.guarded(job, state, () => this.read(job, info, state));
      if (early !== null) return early;
      return (await this.guarded(job, state, () => this.analyze(job, info, state))) ?? 'failed';
    });
  }

  /** Run a stage of a job; a failure is recorded (or the job deferred) instead of thrown. */
  private async guarded(job: Job, state: JobState, stage: () => Promise<JobOutcome | null>): Promise<JobOutcome | null> {
    const { documentId } = job;
    try {
      return await stage();
    } catch (err) {
      if (err instanceof AiError && err.rateLimited) {
        const pause = this.startCooldown(err);
        log.warn(`The AI provider rate-limited the request for document ${documentId} – pausing processing for ${Math.round(pause / 1000)}s`);
        return 'deferred';
      }
      const reason = describeError(err);
      const attempts = this.ctx.repos.documents.markFailed(documentId, state.doc?.title ?? null, reason, state.doc?.modified ?? null);
      log.error(`Processing document ${documentId} failed (attempt ${attempts}/${this.ctx.cfg.processing.maxAttempts}): ${reason}`);
      this.lastError = `Document ${documentId}: ${reason}`;
      return 'failed';
    }
  }

  /**
   * First stage: load the document and read it with OCR when needed. Returns the outcome when the
   * job ends here (skipped, unchanged), null when the document goes on to the analysis.
   */
  private async read(job: Job, info: ProcessingJob | undefined, state: JobState): Promise<JobOutcome | null> {
    const { documentId } = job;
    const repo = this.ctx.repos.documents;
    // A new document: its document.added workflows may move it or skip the analysis first.
    if (this.workflows && job.source === 'ingest') {
      if (info) info.stage = 'workflows';
      await this.workflows.settle(documentId);
    }
    if (!job.force) {
      const current = repo.get(documentId);
      if (current?.status === 'processed') return 'unchanged';
    }
    let doc = await this.ctx.backend().getDocument(documentId);
    state.doc = doc;
    if (info) info.title = doc.title;
    // Exclude tags guard automatic processing (scan and Paperless workflow webhook). Documents
    // requested explicitly – manual review, OCR page, API queue – are still processed.
    if (job.source === 'scan' || job.source === 'webhook') {
      const excluded = await this.excludeTag(doc);
      if (excluded) {
        repo.markSkipped(documentId, doc.title, `Has the exclude tag "${excluded}"`, doc.modified ?? null);
        log.info(`Skipping document ${documentId}: exclude tag "${excluded}"`);
        return 'skipped';
      }
    }
    if (doc.user_can_change === false) {
      repo.markSkipped(documentId, doc.title, 'The Paperless user of Paperless-AI has no permission to change this document', doc.modified ?? null);
      log.info(`Skipping document ${documentId}: no change permission`);
      return 'skipped';
    }
    state.content = doc.content ?? '';
    if (this.ocr && (job.ocr || this.ocr.autoNeeded(doc))) {
      // OCR first, so the AI sees the text it produces.
      state.ocrTried = true;
      if (info) info.stage = 'ocr';
      try {
        const read = await this.ocr.read(doc, {
          onProgress: (page, pages) => {
            if (info) info.stage = `ocr ${page}/${pages}`;
          },
        });
        // A worse OCR text (e.g. of handwriting) does not replace a usable Paperless text for the AI either.
        if (read.better && read.text.trim().length >= 10) state.content = read.text;
        doc = read.doc;
        state.doc = doc;
      } catch (err) {
        // The Paperless text (if any) is still worth an analysis.
        state.ocrError = describeError(err);
        log.warn(`OCR of document ${documentId} failed – continuing with the text from Paperless: ${state.ocrError}`);
      }
    } else if (this.ocr) {
      state.content = this.ocr.storedText(doc) ?? state.content;
      if (this.ctx.cfg.ocr.enabled) this.ocr.assess(doc);
    }
    const skippedBy = this.workflows?.takeSkip(documentId) ?? null;
    if (skippedBy && !job.force) {
      repo.markSkipped(documentId, doc.title, skippedBy, doc.modified ?? null);
      log.info(`Document ${documentId}: ${skippedBy}`);
      return 'skipped';
    }
    if (job.analyze === false) {
      // A new version of an analysed document keeps its analysis; new documents wait for one.
      if (repo.get(documentId)?.status === 'processed') repo.markProcessed(documentId, doc.title, doc.modified ?? null);
      else repo.markSkipped(documentId, doc.title, ANALYSIS_SKIPPED_REASON, doc.modified ?? null);
      log.info(`Document ${documentId} stored without AI analysis (intake option)`);
      return 'skipped';
    }
    if (state.content.trim().length < 10) {
      // A failed OCR run is an error (retried up to maxAttempts), not a document without text.
      if (state.ocrError) throw new Error(`OCR failed: ${state.ocrError}`);
      const reason = state.ocrTried ? NO_TEXT_AFTER_OCR : NO_TEXT_REASON;
      repo.markSkipped(documentId, doc.title, reason, doc.modified ?? null);
      log.info(`Skipping document ${documentId}: ${reason.toLowerCase()}`);
      return 'skipped';
    }
    return null;
  }

  /** Second stage: analyse the text with the AI and apply the result. */
  private async analyze(job: Job, info: ProcessingJob | undefined, state: JobState): Promise<JobOutcome> {
    const { documentId } = job;
    const repo = this.ctx.repos.documents;
    const doc = state.doc!;
    const content = state.content;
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
  }

  private startCooldown(err: AiError): number {
    this.rateLimitStreak++;
    const backoff = RATE_LIMIT_PAUSE_MS * 2 ** (this.rateLimitStreak - 1);
    // A Retry-After of the provider wins (the HTTP layer already waited for short ones a few times).
    const retryAfter = err.info.retryAfterMs;
    const pause = Math.min(retryAfter !== undefined ? Math.max(retryAfter, 1000 * 2 ** (this.rateLimitStreak - 1)) : backoff, MAX_RATE_LIMIT_PAUSE_MS);
    this.cooldownUntil = Math.max(this.cooldownUntil, Date.now() + pause);
    return pause;
  }

  /** Wait until the queue is empty (used by tests and the synchronous scan endpoint). */
  async drain(timeoutMs = 600_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while ((this.queue.length || this.active.size) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
