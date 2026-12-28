/**
 * The workflow engine (docs/standalone/workflows.md §7): turns document events, schedules, dates
 * and manual requests into runs, works through the queue (durable in `workflow_runs`), evaluates
 * the conditions and runs the actions. `analysis.before` is not here – it runs synchronously in
 * the processing job (analysis.ts).
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Cron } from 'croner';
import type { AppContext } from '../context.js';
import type { DocumentEvent, WorkflowSignal } from '../events.js';
import type { ArchiveDocument, DocumentFilter } from '../backend/types.js';
import type { PromptRow } from '../db/promptsRepo.js';
import { isAdmin, roleIn, type AccessScope } from '../access/scope.js';
import { userScope } from '../access/context.js';
import { analyzeContent } from '../processing/analyzer.js';
import { describeUpdate, planAutomaticUpdate } from '../processing/applier.js';
import type { RunSubject } from './evaluate.js';
import { workflowScope, type ActionEnv, type ActionHooks } from './actions.js';
import { graphOf, mapActions, runGraph, type GraphRunResult, type GraphState } from './graph.js';
import { newRunContext } from './templates.js';
import type { QueuedRun } from './storage.js';
import type { PromptRuleOverrides } from '../../shared/promptRules.js';
import { GRAPH_LIMITS, type Action, type DryRunResult, type RunStep, type Trigger, type Workflow, type WorkflowDefinition } from '../../shared/workflows.js';
import { describeError } from '../util/http.js';
import { logger } from '../logger.js';
import { localDay } from '../../shared/dates.js';

/** The address webhook actions get in a dry run – never contacted. */
const DRY_RUN_URL = 'https://dry-run.invalid/';

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '(invalid address)';
  }
}

const log = logger.child({ module: 'workflows' });

/** Chains of workflow runs (A changes the document, B reacts …) end at this depth. */
export const MAX_CHAIN_DEPTH = 3;
/** Runs of one workflow for one document per hour. */
export const MAX_RUNS_PER_HOUR = 10;
/** How long the run that queued OCR or an analysis is remembered for the signal that follows. */
const REQUEST_MEMORY_MS = 6 * 3_600_000;
/** How often runs that wait are checked. */
const WAIT_CHECK_MS = 30_000;
/** A new document waits at most this long for its `document.added` workflows before the analysis. */
const SETTLE_TIMEOUT_MS = 60_000;

/** What the engine needs from the processing engine (queue an analysis or OCR). */
export interface ProcessingHooks {
  enqueue(documentId: number, opts: { source: 'workflow'; force: boolean; ocr?: boolean; analysis?: { prompt: PromptRow | null; overrides: PromptRuleOverrides; workflow: string } }): boolean;
  /** The text the analysis gets when a better one than the archive's is known (OCR), else null. */
  textOf(doc: ArchiveDocument): string | null;
}

/** What an incoming webhook brings: the documents it names and its data (`{{trigger.body…}}`). */
export interface WebhookCall {
  documentIds: number[];
  body: unknown;
  query: Record<string, string>;
  headers: Record<string, string>;
}

export class WebhookError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const tokenHash = (t: string) => createHash('sha256').update(t).digest();

export class WorkflowEngine {
  private unsubscribe: (() => void) | null = null;
  private unsubscribeSignals: (() => void) | null = null;
  private running = 0;
  private stopped = true;
  private readonly crons = new Map<number, Cron>();
  private timers: NodeJS.Timeout[] = [];
  /** document.added runs still to finish, per document (the analysis waits for them). */
  private readonly pending = new Map<number, Set<number>>();
  private readonly waiters = new Map<number, (() => void)[]>();
  /** skip_analysis of document.added workflows, per document. */
  private readonly skips = new Map<number, string>();
  /**
   * The run that queued OCR or an analysis of a document: the "OCR finished" / "analysis failed" that
   * follows belongs to its chain (depth limit, and that workflow is not started by it again).
   */
  private readonly requestedBy = new Map<number, { workflowId: number; runId: number; at: number }>();
  private idleWaiters: (() => void)[] = [];

  constructor(
    private readonly ctx: AppContext,
    private readonly processing?: ProcessingHooks,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const requeued = this.ctx.repos.workflows.requeueRunning();
    if (requeued) log.info(`${requeued} workflow run(s) interrupted by a restart are queued again`);
    this.unsubscribe = this.ctx.events.on((e) => this.onEvent(e));
    this.unsubscribeSignals = this.ctx.events.onSignal((e) => this.onSignal(e));
    this.reloadSchedules();
    // Dates are checked hourly (idempotent per workflow, document and date); old runs are pruned daily.
    this.timers.push(setInterval(() => void this.checkDates().catch((err) => log.error(`Date workflows failed: ${describeError(err)}`)), 3_600_000).unref());
    this.timers.push(setInterval(() => this.prune(), 86_400_000).unref());
    // Runs that waited go on when their time has come (also after a restart).
    this.timers.push(setInterval(() => this.pump(), WAIT_CHECK_MS).unref());
    setTimeout(() => void this.checkDates().catch(() => undefined), 5_000).unref();
    this.pump();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeSignals?.();
    this.unsubscribeSignals = null;
    for (const c of this.crons.values()) c.stop();
    this.crons.clear();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    const deadline = Date.now() + 10_000;
    while (this.running && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  }

  prune(): number {
    for (const [id, r] of this.requestedBy) if (Date.now() - r.at >= REQUEST_MEMORY_MS) this.requestedBy.delete(id);
    const c = this.ctx.cfg.workflows;
    return this.ctx.repos.workflows.prune(c.retentionDays, c.failedRetentionDays);
  }

  // ------------------------------------------------------------ events → runs

  private onEvent(e: DocumentEvent): void {
    if (this.stopped) return;
    try {
      switch (e.type) {
        case 'document.added': {
          const c = e.context ?? {};
          this.enqueueFor({ type: 'document.added', channels: undefined }, e.id, e.libraryId ?? null, {
            channel: e.source,
            mailFrom: c.mail_from,
            mailSubject: c.mail_subject,
            folder: c.folder,
            filename: c.filename,
          });
          break;
        }
        case 'document.processed':
          this.enqueueFor({ type: 'document.processed' }, e.id, e.libraryId ?? null, {});
          break;
        case 'document.version_added':
          this.enqueueFor({ type: 'document.version_added' }, e.id, e.libraryId ?? null, {});
          break;
        case 'document.updated': {
          const parent = e.origin.actor === 'workflow' && e.origin.ref?.startsWith('run:') ? Number(e.origin.ref.slice(4)) || null : null;
          this.enqueueFor({ type: 'document.updated', fields: e.fields }, e.id, e.libraryId ?? null, { fields: e.fields }, parent, e.origin.actor === 'workflow' ? (e.origin.actorId ?? null) : null);
          break;
        }
        default:
          break;
      }
    } catch (err) {
      log.error(`Workflows for ${e.type} of document ${e.id} could not be queued: ${describeError(err)}`);
    }
  }

  private onSignal(e: WorkflowSignal): void {
    if (this.stopped) return;
    try {
      // OCR or an analysis a workflow asked for: the workflows it starts belong to that run's chain.
      const by = this.requestedBy.get(e.id);
      this.requestedBy.delete(e.id);
      const cause = by && Date.now() - by.at < REQUEST_MEMORY_MS ? by : null;
      const parent = cause?.runId ?? null;
      const causedBy = cause?.workflowId ?? null;
      if (e.type === 'ocr.finished') this.enqueueFor({ type: 'ocr.finished' }, e.id, e.libraryId, { outcome: e.outcome, ...e.details }, parent, causedBy);
      else this.enqueueFor({ type: 'analysis.failed' }, e.id, e.libraryId, { reason: e.reason, attempts: e.attempts, maxAttempts: e.maxAttempts, final: e.final }, parent, causedBy);
    } catch (err) {
      log.error(`Workflows for ${e.type} of document ${e.id} could not be queued: ${describeError(err)}`);
    }
  }

  /** Queue the matching workflows of a trigger for a document. Returns the run ids. */
  enqueueFor(
    trigger: Trigger,
    documentId: number,
    libraryId: number | null,
    payload: Record<string, unknown>,
    parentRunId: number | null = null,
    /** The workflow whose own change caused the event (it is not triggered again). */
    causedBy: number | null = null,
    only?: number[],
    triggerKey?: (wf: Workflow) => string | null,
  ): number[] {
    const repo = this.ctx.repos.workflows;
    let workflows = repo.list({ trigger: trigger.type, enabledOnly: true, libraryIds: libraryId !== null ? [libraryId] : null });
    if (only) workflows = workflows.filter((w) => only.includes(w.id));
    workflows = workflows.filter((w) => this.triggerMatches(w.trigger, trigger, payload) && w.id !== causedBy);
    if (!workflows.length) return [];
    const depth = parentRunId ? repo.depth(parentRunId) : 0;
    const batch = randomUUID();
    const ids: number[] = [];
    const hourAgo = Date.now() - 3_600_000;
    for (const wf of workflows) {
      const base = { workflowId: wf.id, revision: wf.revision, documentId, trigger: trigger.type, parentRunId, payload: { ...payload, batch }, triggerKey: triggerKey?.(wf) ?? null };
      if (depth >= MAX_CHAIN_DEPTH) {
        repo.enqueue({ ...base, status: 'skipped', error: `Chain of workflow runs deeper than ${MAX_CHAIN_DEPTH} – stopped (loop protection)` });
        continue;
      }
      if (trigger.type !== 'manual' && repo.recentRuns(wf.id, documentId, hourAgo) >= MAX_RUNS_PER_HOUR) {
        repo.enqueue({ ...base, status: 'skipped', error: `Rate limit: more than ${MAX_RUNS_PER_HOUR} runs for this document in the last hour` });
        continue;
      }
      const id = repo.enqueue(base);
      if (id === null) continue; // idempotency key used already (schedule, date)
      ids.push(id);
      if (trigger.type === 'document.added') {
        const set = this.pending.get(documentId) ?? new Set<number>();
        set.add(id);
        this.pending.set(documentId, set);
      }
    }
    if (ids.length) queueMicrotask(() => this.pump());
    return ids;
  }

  private triggerMatches(configured: Trigger, actual: Trigger, payload: Record<string, unknown>): boolean {
    if (configured.type !== actual.type) return false;
    if (configured.type === 'document.added' && configured.channels?.length) return configured.channels.includes(payload.channel as never);
    if (configured.type === 'ocr.finished' && configured.outcomes?.length) return configured.outcomes.includes(payload.outcome as never);
    if (configured.type === 'analysis.failed' && configured.finalOnly) return payload.final === true;
    if (configured.type === 'document.updated' && configured.fields?.length) {
      const changed = (payload.fields as string[] | undefined) ?? [];
      return configured.fields.some((f) => changed.includes(f));
    }
    return configured.type === actual.type;
  }

  // ------------------------------------------------------------ the queue

  private pump(): void {
    if (this.stopped) return;
    const limit = this.ctx.cfg.workflows.concurrency;
    while (this.running < limit) {
      const run = this.claim();
      if (!run) break;
      this.running++;
      void this.execute(run)
        .catch((err) => log.error(`Workflow run ${run.id} failed: ${describeError(err)}`))
        .finally(() => {
          this.running--;
          this.done(run);
          this.pump();
          if (!this.running) {
            const w = this.idleWaiters;
            this.idleWaiters = [];
            for (const fn of w) fn();
          }
        });
    }
  }

  private claim(): QueuedRun | null {
    return this.ctx.repos.workflows.claim();
  }

  private done(run: QueuedRun): void {
    if (run.documentId === null) return;
    const set = this.pending.get(run.documentId);
    if (!set?.delete(run.id)) return;
    if (set.size) return;
    this.pending.delete(run.documentId);
    for (const fn of this.waiters.get(run.documentId) ?? []) fn();
    this.waiters.delete(run.documentId);
  }

  /** Wait until the `document.added` workflows of a document finished (bounded). */
  async settle(documentId: number, timeoutMs = SETTLE_TIMEOUT_MS): Promise<void> {
    if (!this.pending.get(documentId)?.size) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref();
      this.waiters.set(documentId, [...(this.waiters.get(documentId) ?? []), () => (clearTimeout(timer), resolve())]);
    });
  }

  /** skip_analysis of a document.added workflow – taken once by the processing job. */
  takeSkip(documentId: number): string | null {
    const r = this.skips.get(documentId) ?? null;
    this.skips.delete(documentId);
    return r;
  }

  /** Tests: wait until the queue is empty. */
  async drain(timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      this.pump();
      // Runs that wait for later do not count.
      const queued = this.ctx.repos.workflows.busy();
      if (!queued && !this.running) return;
      if (Date.now() > deadline) throw new Error('Workflow queue did not drain');
      await new Promise<void>((r) => {
        if (!this.running) setTimeout(r, 20);
        else this.idleWaiters.push(r);
      });
    }
  }

  private hooks(caller: Workflow, runId: number): ActionHooks {
    return {
      enqueue: this.processing
        ? (id, opts) => {
            this.requestedBy.set(id, { workflowId: caller.id, runId, at: Date.now() });
            void this.processing!.enqueue(id, { source: 'workflow', force: true, ...opts });
          }
        : undefined,
      skipAnalysis: (id, reason) => this.skips.set(id, reason),
      runWorkflow: (workflowId, documentId, input, parentRunId) => this.callWorkflow(caller, workflowId, documentId, input, parentRunId),
    };
  }

  /**
   * "Start a workflow": a run of another workflow (trigger `workflow.called`) for a document the
   * caller may see. Chains of calls end at the chain depth (also a workflow calling itself).
   */
  private async callWorkflow(caller: Workflow, workflowId: number, documentId: number, input: unknown, parentRunId: number | null): Promise<number> {
    const repo = this.ctx.repos.workflows;
    const target = repo.get(workflowId);
    if (!target) throw new Error(`The workflow #${workflowId} does not exist any more`);
    if (!target.enabled || target.suspendedReason) throw new Error(`The workflow “${target.name}” is ${target.enabled ? 'suspended' : 'disabled'}`);
    if (caller.libraryId !== null && target.libraryId !== caller.libraryId) throw new Error(`“${target.name}” belongs to another library`);
    if (parentRunId && repo.depth(parentRunId) >= MAX_CHAIN_DEPTH) throw new Error(`Chain of workflow runs deeper than ${MAX_CHAIN_DEPTH} - stopped (loop protection)`);
    // The caller must see the document (and the called workflow runs with its own rights).
    const doc = await this.ctx.backend(workflowScope(this.ctx, caller)).getDocument(documentId);
    if (repo.recentRuns(target.id, doc.id, Date.now() - 3_600_000) >= MAX_RUNS_PER_HOUR) {
      throw new Error(`Rate limit: more than ${MAX_RUNS_PER_HOUR} runs of “${target.name}” for this document in the last hour`);
    }
    const id = repo.enqueue({
      workflowId: target.id,
      revision: target.revision,
      documentId: doc.id,
      trigger: 'workflow.called',
      parentRunId,
      payload: { input: input ?? null, from: { workflowId: caller.id, workflow: caller.name, runId: parentRunId } },
    });
    if (id === null) throw new Error('The run could not be queued');
    queueMicrotask(() => this.pump());
    return id;
  }

  private async execute(run: QueuedRun): Promise<void> {
    const repo = this.ctx.repos.workflows;
    const wf = repo.get(run.workflowId);
    if (!wf) return repo.finish(run.id, 'skipped', 'The workflow was deleted');
    const def = repo.revision(wf.id, run.revision) ?? wf;
    // A run that waited goes on with the steps it had.
    const resume = run.state ? (run.state as unknown as GraphState) : null;
    const steps: RunStep[] = resume ? repo.steps(run.id) : [];
    const persist = () => steps.forEach((s) => repo.addStep(run.id, s));
    try {
      const suspended = this.checkOwner(wf);
      if (suspended) return repo.finish(run.id, 'skipped', suspended);
      // A run that waited does not go on once its workflow is switched off (a reminder stays unsent).
      if (resume && !wf.enabled) return repo.finish(run.id, 'skipped', 'The workflow was switched off while the run waited');
      if (run.documentId === null) return repo.finish(run.id, 'skipped', 'No document');
      // The batch of an event stops at the first match of a "stop after match" workflow.
      const batch = run.payload.batch as string | undefined;
      let doc: ArchiveDocument;
      try {
        doc = await this.ctx.backend(workflowScope(this.ctx, wf)).getDocument(run.documentId);
      } catch (err) {
        return repo.finish(run.id, 'skipped', `The document is not available to the workflow: ${describeError(err)}`);
      }
      const subject: RunSubject = {
        doc,
        meta: this.ctx.metadata(doc.library_id ?? null),
        intake: {
          channel: (run.payload.channel as string | undefined) ?? undefined,
          mailFrom: run.payload.mailFrom as string | undefined,
          mailSubject: run.payload.mailSubject as string | undefined,
          folder: run.payload.folder as string | undefined,
          filename: run.payload.filename as string | undefined,
        },
      };
      const { batch: _batch, ...trigger } = run.payload;
      // The time limit of a run (HTTP requests and AI questions stop with it).
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), GRAPH_LIMITS.runSeconds * 1000);
      timer.unref();
      const env: ActionEnv = {
        ctx: this.ctx,
        subject,
        steps,
        tokens: { used: 0 },
        workflow: wf,
        runId: run.id,
        dryRun: false,
        hooks: this.hooks(wf, run.id),
        changes: [],
        run: newRunContext({ type: run.trigger, ...trigger }),
        counters: { http: 0 },
        signal: abort.signal,
      };
      let result: GraphRunResult;
      try {
        result = await runGraph(graphOf(def), env, {
          resume,
          onMatch: () => {
            if (!def.stopAfterMatch || !batch) return;
            this.ctx.db
              .prepare("UPDATE workflow_runs SET status = 'skipped', error = ?, finished_at = ? WHERE status = 'queued' AND resume_at IS NULL AND state IS NULL AND document_id = ? AND json_extract(payload, '$.batch') = ?")
              .run(`“${wf.name}” matched before and stops later workflows`, Date.now(), run.documentId, batch);
          },
        });
      } finally {
        clearTimeout(timer);
      }
      persist();
      if (result.wait) {
        repo.waitUntil(run.id, result.wait.until, result.wait.state);
        log.info(`Workflow "${wf.name}" waits until ${new Date(result.wait.until).toISOString()} (document ${doc.id})`);
        return;
      }
      if (!result.matched) return repo.finish(run.id, 'not_matched');
      repo.finish(run.id, 'succeeded');
      log.info(`Workflow "${wf.name}" ran for document ${doc.id}`);
    } catch (err) {
      persist();
      const message = describeError(err);
      repo.finish(run.id, 'failed', message);
      log.warn(`Workflow "${wf.name}" failed for document ${run.documentId}: ${message}`);
    }
  }

  /**
   * A library workflow runs with the rights of its library. If its creator is no longer an owner
   * (or admin), it is suspended instead of acting with rights nobody holds (access-control.md §6).
   */
  private checkOwner(wf: Workflow): string | null {
    if (wf.libraryId === null || !this.ctx.archive().capabilities.libraries) return null;
    const creator = this.ctx.db.prepare('SELECT created_by FROM workflows WHERE id = ?').get(wf.id) as { created_by: number | null } | undefined;
    const scope = creator?.created_by ? userScope(this.ctx, creator.created_by) : null;
    if (scope && (isAdmin(scope) || roleIn(scope, wf.libraryId) === 'owner')) return null;
    const reason = 'The person who created it is no longer an owner of the library';
    this.ctx.repos.workflows.suspend(wf.id, reason);
    log.warn(`Workflow "${wf.name}" suspended: ${reason}`);
    return `Suspended: ${reason}`;
  }

  // ------------------------------------------------------------ manual, schedule, dates

  /**
   * Manual trigger (button, bulk action, API) – of any workflow, whatever its own trigger. Only
   * documents the caller may read and that belong to the workflow's library.
   */
  async runManually(workflowId: number, documentIds: number[], scope: AccessScope): Promise<{ queued: number[]; skipped: { id: number; error: string }[] }> {
    const wf = this.ctx.repos.workflows.get(workflowId);
    if (!wf) return { queued: [], skipped: [] };
    const queued: number[] = [];
    const skipped: { id: number; error: string }[] = [];
    for (const id of documentIds) {
      try {
        const doc = await this.ctx.backend(scope).getDocument(id);
        if (wf.libraryId !== null && doc.library_id != null && doc.library_id !== wf.libraryId) throw new Error('The document is in another library');
        const runId = this.ctx.repos.workflows.enqueue({ workflowId: wf.id, revision: wf.revision, documentId: doc.id, trigger: 'manual', payload: {} });
        if (runId) queued.push(runId);
      } catch (err) {
        skipped.push({ id, error: describeError(err) });
      }
    }
    if (queued.length) queueMicrotask(() => this.pump());
    return { queued, skipped };
  }

  /** Re-run a finished run with the current revision. */
  rerun(runId: number): number | null {
    const run = this.ctx.repos.workflows.run(runId);
    if (!run) return null;
    const wf = this.ctx.repos.workflows.get(run.workflowId);
    if (!wf) return null;
    const id = this.ctx.repos.workflows.enqueue({ workflowId: wf.id, revision: wf.revision, documentId: run.documentId, trigger: run.trigger, payload: { ...run.payload, batch: undefined } });
    queueMicrotask(() => this.pump());
    return id;
  }

  /** (Re)start the cron jobs of the enabled `schedule` workflows. */
  reloadSchedules(): void {
    for (const c of this.crons.values()) c.stop();
    this.crons.clear();
    if (this.stopped) return;
    for (const wf of this.ctx.repos.workflows.list({ trigger: 'schedule', enabledOnly: true })) {
      if (wf.trigger.type !== 'schedule') continue;
      try {
        const cron = new Cron(wf.trigger.cron, { protect: true }, () => void this.fireSchedule(wf.id).catch((err) => log.error(`Scheduled workflow "${wf.name}" failed: ${describeError(err)}`)));
        this.crons.set(wf.id, cron);
      } catch (err) {
        log.warn(`Workflow "${wf.name}": invalid schedule – ${describeError(err)}`);
      }
    }
  }

  /** Run a scheduled workflow now: every document of its filter (capped) gets a run. */
  async fireSchedule(workflowId: number, at = new Date()): Promise<number[]> {
    const wf = this.ctx.repos.workflows.get(workflowId);
    if (!wf || wf.trigger.type !== 'schedule' || !wf.enabled) return [];
    const trigger = wf.trigger;
    const key = at.toISOString().slice(0, 16);
    const ids: number[] = [];
    await this.eachDocument(wf, trigger, (d) => ids.push(...this.enqueueFor(trigger, d.id, d.library_id ?? null, {}, null, null, [wf.id], () => `schedule:${key}`)));
    if (ids.length) log.info(`Scheduled workflow "${wf.name}": ${ids.length} document(s)`);
    return ids;
  }

  /** The documents of a filter (search, tags; at most `limit`) the workflow may see. */
  private async eachDocument(wf: Workflow, f: { query?: string; tags?: string[]; limit?: number }, fn: (d: { id: number; library_id?: number | null }) => void): Promise<void> {
    const scope = workflowScope(this.ctx, wf);
    const filter: DocumentFilter = {};
    if (f.query) filter.query = f.query;
    if (f.tags?.length) {
      const meta = this.ctx.metadata(wf.libraryId);
      const res = await meta.resolveTags(f.tags, false);
      if (res.missing.length) return; // a tag that does not exist matches nothing
      filter.tagsAll = res.ids;
    }
    const limit = f.limit ?? 500;
    let cursor: string | null = null;
    let seen = 0;
    do {
      const page = await this.ctx.backend(scope).queryDocuments({ filter, sort: '-created', limit: Math.min(250, limit - seen), cursor });
      for (const d of page.results) fn(d);
      seen += page.results.length;
      cursor = page.nextCursor;
    } while (cursor && seen < limit);
  }

  /** The enabled webhook workflow of a token (compared in constant time), or null. */
  webhookWorkflow(token: string): Workflow | null {
    if (token.length < 32) return null;
    const given = tokenHash(token);
    let found: Workflow | null = null;
    for (const wf of this.ctx.repos.workflows.webhooks()) {
      if (wf.trigger.type !== 'webhook.incoming' || !wf.trigger.token) continue;
      if (timingSafeEqual(given, tokenHash(wf.trigger.token))) found = wf;
    }
    return found;
  }

  /**
   * An incoming webhook: the documents it names (that the workflow may see), or the documents of the
   * workflow's filter. Each gets a run with the data of the call.
   */
  async fireWebhook(wf: Workflow, call: WebhookCall): Promise<{ queued: number[]; skipped: { id: number; error: string }[] }> {
    if (wf.trigger.type !== 'webhook.incoming') throw new WebhookError(404, 'Not found');
    const trigger = wf.trigger;
    const payload = { body: call.body, query: call.query, headers: call.headers };
    const queued: number[] = [];
    const skipped: { id: number; error: string }[] = [];
    if (call.documentIds.length) {
      for (const id of call.documentIds) {
        try {
          const doc = await this.ctx.backend(workflowScope(this.ctx, wf)).getDocument(id);
          const runs = this.enqueueFor(trigger, doc.id, doc.library_id ?? null, payload, null, null, [wf.id]);
          if (runs.length) queued.push(...runs);
          else skipped.push({ id, error: 'Not queued (rate limit or loop protection, see the run log)' });
        } catch {
          skipped.push({ id, error: 'The workflow cannot see this document' });
        }
      }
    } else if (trigger.query || trigger.tags?.length) {
      await this.eachDocument(wf, trigger, (d) => queued.push(...this.enqueueFor(trigger, d.id, d.library_id ?? null, payload, null, null, [wf.id])));
    } else {
      throw new WebhookError(400, 'Name the document: documentId or documentIds (this workflow has no document filter)');
    }
    if (queued.length) log.info(`Webhook of workflow "${wf.name}": ${queued.length} run(s) queued`);
    return { queued, skipped };
  }

  /** `date.reached`: documents whose date plus the offset is today (once per workflow, document and date). */
  async checkDates(today = localDay()): Promise<number> {
    let queued = 0;
    for (const wf of this.ctx.repos.workflows.list({ trigger: 'date.reached', enabledOnly: true })) {
      if (wf.trigger.type !== 'date.reached') continue;
      const t = wf.trigger;
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() - t.offsetDays);
      const day = d.toISOString().slice(0, 10);
      const scope = workflowScope(this.ctx, wf);
      let docs: { id: number; library_id?: number | null }[];
      if (t.source === 'calendar') {
        const events = this.ctx.repos.calendar.list({ from: day, to: day, libraryIds: scope.libraries ? [...scope.libraries.keys()] : null });
        docs = [...new Set(events.map((e) => e.document_id))].map((id) => ({ id }));
      } else {
        const filter: DocumentFilter = {};
        if (t.source === 'created') {
          filter.createdFrom = day;
          filter.createdTo = day;
        } else {
          const meta = this.ctx.metadata(wf.libraryId);
          await meta.snapshot();
          const field = meta.customFieldByName(t.field ?? '');
          if (!field) continue;
          filter.customFields = [{ field: field.id, op: 'eq', value: day }];
        }
        docs = (await this.ctx.backend(scope).queryDocuments({ filter, limit: 250 })).results;
      }
      for (const doc of docs) queued += this.enqueueFor(t, doc.id, doc.library_id ?? null, { date: day }, null, null, [wf.id], () => `date:${today}`).length;
    }
    return queued;
  }

  // ------------------------------------------------------------ dry run

  /** The analysis a tested workflow asks for (#1190): really made, its changes are only shown. */
  private async testAnalysis(env: ActionEnv): Promise<void> {
    if (!env.analysis || env.analysis.plan.skip) return;
    const { plan, steps } = env.analysis;
    const { doc } = env.subject;
    const step = steps.at(-1)!;
    const started = Date.now();
    try {
      const result = await analyzeContent(this.ctx, this.processing?.textOf(doc) ?? doc.content ?? '', {
        feature: 'playground',
        documentId: doc.id,
        customPrompt: plan.prompt?.prompt,
        filename: doc.original_file_name,
        processing: plan.processing,
        model: plan.model ?? undefined,
        libraryId: doc.library_id ?? null,
      });
      env.tokens.used += result.usage.totalTokens;
      const update = await planAutomaticUpdate(this.ctx, doc, result.suggestion, plan.processing, true);
      env.changes.push(...describeUpdate(this.ctx, doc, update));
      for (const s of steps) s.status = 'done';
      step.details = {
        ...step.details,
        model: result.model,
        tokens: result.usage.totalTokens,
        ...(plan.processing.functions.events && result.suggestion.events?.length ? { events: result.suggestion.events } : {}),
        ...(update.notes.length ? { notes: update.notes } : {}),
      };
    } catch (err) {
      step.status = 'failed';
      step.details = { ...step.details, error: describeError(err) };
    }
    step.durationMs = Date.now() - started;
  }

  /** Evaluate a (saved or unsaved) workflow against a document without writing anything. */
  async dryRun(
    def: WorkflowDefinition & { id?: number },
    documentId: number,
    scope: AccessScope,
    opts: { liveHttp?: boolean; trigger?: Record<string, unknown> } = {},
  ): Promise<DryRunResult> {
    const doc = await this.ctx.backend(scope).getDocument(documentId);
    const steps: RunStep[] = [];
    const tokens = { used: 0 };
    const subject: RunSubject = { doc, meta: this.ctx.metadata(doc.library_id ?? null), intake: { channel: undefined, filename: doc.original_file_name ?? undefined } };
    const changes: DryRunResult['changes'] = [];
    // A dry run sends nothing: webhook actions get an inert address (the plan shows the real host).
    const inert = mapActions(def, (a): Action => (a.type === 'notify_webhook' ? { type: 'notify_webhook', preset: a.preset, url: DRY_RUN_URL, previewHost: hostOf(a.url) } : a));
    const env: ActionEnv = {
      ctx: this.ctx,
      subject,
      steps,
      tokens,
      workflow: { id: def.id ?? 0, name: def.name, libraryId: def.libraryId, allowedLibraries: def.allowedLibraries },
      runId: null,
      dryRun: true,
      hooks: {},
      changes,
      run: newRunContext({ type: def.trigger.type, ...(opts.trigger ?? {}) }),
      counters: { http: 0 },
      liveHttp: opts.liveHttp,
      signal: AbortSignal.timeout(GRAPH_LIMITS.runSeconds * 1000),
    };
    let matched: boolean;
    try {
      matched = (await runGraph(graphOf(inert), env)).matched;
    } catch {
      // The failing step is in the list; whatever ran before it matched.
      matched = steps.some((s) => s.kind === 'action');
    }
    await this.testAnalysis(env);
    return { matched, steps, changes, tokens: tokens.used, outputs: env.run.nodes, vars: env.run.vars };
  }
}
