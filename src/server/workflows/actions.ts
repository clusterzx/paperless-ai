/**
 * Actions of workflows (docs/standalone/workflows.md §5). Field changes are collected and written
 * with one `updateDocument` call per stretch of field actions (one change log entry, one
 * `modified`); other actions (notifications, OCR, trash …) run in between, in order. A failing
 * action stops the run; what was written stays and is attributed to the run (`ref = run:<id>`).
 */
import type { AppContext } from '../context.js';
import type { AccessScope, LibraryRole } from '../access/scope.js';
import type { ArchiveDocument, ChangeOrigin, DocumentPatch } from '../backend/types.js';
import type { PromptRow } from '../db/promptsRepo.js';
import { convertCustomFieldValue, snapshotOf, truncateTitle } from '../processing/applier.js';
import { rulePrompt } from '../processing/promptRules.js';
import { normalizeName } from '../backend/metadata.js';
import { datePart } from '../processing/dates.js';
import { codeCandidates, runSandboxed } from '../processing/externalApi.js';
import { extractWithAi, forgetFacts, type EvalEnv } from './evaluate.js';
import { notifyInApp, notifyWebhook, sendMail, userAddresses, type NotifySubject } from './notify.js';
import { absoluteLink, asText, documentView, renderNames, renderTemplate, renderValue, type RunContext } from './templates.js';
import { callHttp, HttpCallError, shownUrl, type HttpResponse } from './http.js';
import { checkUrl, type NetPolicy } from '../util/netGuard.js';
import { addToPlan, planFromAction, type AnalysisPlan } from './analysis.js';
import { CredentialStore } from './credentials.js';
import { GRAPH_LIMITS, IRREVERSIBLE_ACTIONS, type Action, type RunStep, type Workflow } from '../../shared/workflows.js';
import { emptyOverrides, type PromptRuleOverrides } from '../../shared/promptRules.js';

/** What the engine lets actions do outside the archive. */
export interface ActionHooks {
  /** Queue an AI analysis (with a library prompt and overrides) or an OCR run. */
  enqueue?: (documentId: number, opts: { ocr?: boolean; analysis?: { prompt: PromptRow | null; overrides: PromptRuleOverrides; workflow: string } }) => void;
  /** Start another workflow for a document (returns the id of its run). */
  runWorkflow?: (workflowId: number, documentId: number, input: unknown, parentRunId: number | null) => Promise<number>;
  /** skip_analysis outside `analysis.before`: the pending analysis of a new document is skipped. */
  skipAnalysis?: (documentId: number, reason: string) => void;
}

export interface ActionEnv extends EvalEnv {
  workflow: Pick<Workflow, 'id' | 'name' | 'libraryId' | 'allowedLibraries'>;
  runId: number | null;
  dryRun: boolean;
  hooks: ActionHooks;
  /** Field changes (before → after) – shown by the dry run and the run log. */
  changes: { field: string; before: unknown; after: unknown }[];
  /** What the run collected: trigger data, outputs of the steps, variables. */
  run: RunContext;
  /** Requests made so far (limit per run). */
  counters: { http: number };
  /**
   * Dry run: the analysis the workflow asks for. Made once at the end, like the job it would queue
   * (the last "analyze" action wins; before the analysis they add up, and "skip" is final).
   */
  analysis?: { plan: AnalysisPlan; steps: RunStep[] } | null;
  /** Dry run: send HTTP requests other than GET and HEAD as well. */
  liveHttp?: boolean;
  signal?: AbortSignal;
}

/** The scope a workflow acts with: its library (and the allowed targets), or everything (global). */
export function workflowScope(ctx: AppContext, wf: Pick<Workflow, 'id' | 'libraryId' | 'allowedLibraries'>): AccessScope {
  const libraries =
    wf.libraryId === null || !ctx.archive().capabilities.libraries
      ? null
      : new Map<number, LibraryRole>(
          // Deleted libraries are no targets any more (moving into one would hide the documents).
          [wf.libraryId, ...wf.allowedLibraries].filter((l) => !ctx.repos.libraries.get(l)?.deleted_at).map((l) => [l, 'editor'] as [number, LibraryRole]),
        );
  return { principal: { kind: 'workflow', workflowId: wf.id, libraryId: wf.libraryId }, libraries, scopes: null };
}

export function originOf(env: Pick<ActionEnv, 'workflow' | 'runId'>): ChangeOrigin {
  return { actor: 'workflow', actorId: env.workflow.id, ref: env.runId ? `run:${env.runId}` : null };
}

export const isFieldAction = (type: Action['type']) => FIELD_ACTIONS.has(type);

const FIELD_ACTIONS = new Set<Action['type']>(['set_title', 'add_tags', 'remove_tags', 'set_correspondent', 'set_document_type', 'set_storage_path', 'set_custom_field', 'assign_asn', 'set_owner', 'move_to_library', 'ai_extract']);

export function actionLabel(a: Action): string {
  switch (a.type) {
    case 'set_title':
      return `Set the title to “${a.template}”`;
    case 'add_tags':
      return `Add tags ${a.names.join(', ')}`;
    case 'remove_tags':
      return `Remove tags ${a.names.join(', ')}`;
    case 'set_correspondent':
      return a.name ? `Set the correspondent to ${a.name}` : 'Remove the correspondent';
    case 'set_document_type':
      return a.name ? `Set the document type to ${a.name}` : 'Remove the document type';
    case 'set_storage_path':
      return a.name ? `Set the storage path to ${a.name}` : 'Remove the storage path';
    case 'set_custom_field':
      return `Set “${a.name}” to ${a.value}`;
    case 'assign_asn':
      return 'Assign the next archive serial number';
    case 'set_owner':
      return a.username ? `Set the owner to ${a.username}` : 'Remove the owner';
    case 'move_to_library':
      return `Move to library #${a.libraryId}`;
    case 'analyze':
      return `Analyse with ${a.prompt === null ? 'the system prompt' : `the prompt ${typeof a.prompt === 'number' ? `#${a.prompt}` : `“${a.prompt}”`}`}`;
    case 'skip_analysis':
      return 'Skip the AI analysis';
    case 'run_ocr':
      return 'Read with OCR';
    case 'ai_extract':
      return `AI: ${a.question} → “${a.field}”`;
    case 'add_calendar_event':
      return `Calendar: ${a.title}`;
    case 'notify_email':
      return `E-mail: ${a.subject}`;
    case 'notify_webhook':
      return `Webhook ${safeHost(a.url)}`;
    case 'notify_inapp':
      return `Notification: ${a.title}`;
    case 'move_to_trash':
      return 'Move to the trash';
    case 'http_request':
      return `${a.method} ${safeHost(a.url)}`;
    case 'run_code':
      return 'Run code';
    case 'set_variable':
      return `Set ${a.values.map((v) => v.name).join(', ')}`;
    case 'run_workflow':
      return `Start workflow #${a.workflowId}`;
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    // A template: what is shown up to the first placeholder.
    return url.split('{{')[0].replace(/^https?:\/\//, '').split('/')[0] || url.slice(0, 60);
  }
}

// ---------------------------------------------------------------- the actions

export function notifySubject(env: EvalEnv): NotifySubject {
  const { doc, meta } = env.subject;
  return {
    documentId: doc.id,
    libraryId: doc.library_id ?? null,
    title: doc.title ?? `Document ${doc.id}`,
    correspondent: meta.correspondentName(doc.correspondent),
    documentType: meta.documentTypeName(doc.document_type),
    created: datePart(doc.created_date ?? doc.created),
    tags: (doc.tags ?? []).map((t) => meta.tagName(t)).filter((t): t is string => Boolean(t)),
    url: absoluteLink(env.ctx, doc.id),
  };
}

interface Pending {
  patch: DocumentPatch;
  steps: RunStep[];
}

/** Largest output of a step kept in the run log (as JSON text). */
const STEP_OUTPUT_CHARS = 4000;
/** Largest output of a code step. */
const MAX_CODE_OUTPUT = 1024 * 1024;

/** The output of a step as the run log keeps it: small values as they are, large ones cut. */
export function outputPreview(v: unknown): Record<string, unknown> {
  if (v === undefined) return {};
  const text = typeof v === 'string' ? v : (JSON.stringify(v) ?? '');
  if (text.length <= STEP_OUTPUT_CHARS) return { output: v };
  return { output: `${text.slice(0, STEP_OUTPUT_CHARS)}…`, outputTruncated: true };
}

/**
 * Runs actions one by one: field changes are collected and written with one update until an action
 * of another kind (or the end, or `flush()`); every action gives an output (`{{nodes.<id>}}`).
 */
export class ActionRunner {
  private readonly pending: Pending = { patch: {}, steps: [] };

  constructor(readonly env: ActionEnv) {}

  /** Run one action. Returns its output; throws (after recording the failed step) when it fails. */
  async run(action: Action, node?: { id: string; name: string }): Promise<unknown> {
    const env = this.env;
    const step: RunStep = {
      idx: env.steps.length,
      ...(node ? { node: node.id } : {}),
      kind: 'action',
      name: node && node.name !== actionLabel(action) ? `${node.name}: ${actionLabel(action)}` : actionLabel(action),
      status: env.dryRun ? 'planned' : 'done',
      details: IRREVERSIBLE_ACTIONS.includes(action.type) ? { irreversible: true } : {},
      durationMs: null,
    };
    env.steps.push(step);
    const started = Date.now();
    try {
      if (FIELD_ACTIONS.has(action.type)) {
        await planField(action, this.pending.patch, step, env);
        this.pending.steps.push(step);
        const { irreversible: _i, ...output } = step.details;
        return output;
      }
      await this.flush();
      return await sideEffect(action, step, env);
    } catch (err) {
      step.status = 'failed';
      step.details = { ...step.details, error: err instanceof Error ? err.message : String(err) };
      throw err;
    } finally {
      step.durationMs = Date.now() - started;
    }
  }

  /** Write the collected field changes now. */
  flush(): Promise<void> {
    return flush(this.pending, this.env);
  }
}

/** Run (or, in a dry run, plan) the actions. Throws when one fails (after recording its step). */
export async function runActions(actions: Action[], env: ActionEnv): Promise<void> {
  const runner = new ActionRunner(env);
  for (const action of actions) await runner.run(action);
  await runner.flush();
}

/** Current tags of the document, with the changes planned so far. */
function workingTags(patch: DocumentPatch, doc: ArchiveDocument): number[] {
  return patch.tags ?? [...(doc.tags ?? [])];
}

async function planField(action: Action, patch: DocumentPatch, step: RunStep, env: ActionEnv): Promise<void> {
  const { doc, meta } = env.subject;
  await meta.snapshot();
  const create = !env.dryRun;
  const note = (field: string, before: unknown, after: unknown) => {
    step.details = { ...step.details, [field]: after };
    env.changes.push({ field, before, after });
  };
  switch (action.type) {
    case 'set_title': {
      const title = truncateTitle(await renderTemplate(action.template, env));
      if (!title) throw new Error('The title template gives an empty title');
      patch.title = title;
      note('title', doc.title, title);
      return;
    }
    case 'add_tags':
    case 'remove_tags': {
      const current = workingTags(patch, doc);
      const names = await renderNames(action.names, env);
      if (action.type === 'add_tags') {
        const res = await meta.resolveTags(names, create);
        const next = [...new Set([...current, ...res.ids])];
        if (next.length !== current.length) patch.tags = next;
        note('tags', current.map((t) => meta.tagName(t)), [...current.map((t) => meta.tagName(t)), ...res.missing, ...res.ids.filter((i) => !current.includes(i)).map((t) => meta.tagName(t))].filter(Boolean));
      } else {
        const remove = new Set(names.map(normalizeName));
        const next = current.filter((t) => !remove.has(normalizeName(meta.tagName(t) ?? '')));
        if (next.length !== current.length) patch.tags = next;
        note('tags', current.map((t) => meta.tagName(t)), next.map((t) => meta.tagName(t)));
      }
      return;
    }
    case 'set_correspondent': {
      const name = await nameOf(action.name, env);
      const id = name ? (await meta.resolveCorrespondent(name, create)).id : null;
      if (name && id === null && create) throw new Error(`The correspondent “${name}” could not be created`);
      patch.correspondent = id;
      note('correspondent', meta.correspondentName(doc.correspondent), name);
      return;
    }
    case 'set_document_type': {
      const name = await nameOf(action.name, env);
      const id = name ? (await meta.resolveDocumentType(name, create)).id : null;
      if (name && id === null && create) throw new Error(`The document type “${name}” could not be created`);
      patch.document_type = id;
      note('document_type', meta.documentTypeName(doc.document_type), name);
      return;
    }
    case 'set_storage_path': {
      const name = await nameOf(action.name, env);
      let id: number | null = null;
      if (name) {
        const wanted = normalizeName(name);
        id = (await meta.extras()).storagePaths.find((p) => normalizeName(p.name) === wanted)?.id ?? null;
        if (id === null) throw new Error(`The storage path “${name}” does not exist`);
      }
      patch.storage_path = id;
      note('storage_path', doc.storage_path ?? null, name);
      return;
    }
    case 'set_custom_field':
    case 'ai_extract': {
      const def = meta.customFieldByName(action.type === 'set_custom_field' ? action.name : action.field);
      const name = action.type === 'set_custom_field' ? action.name : action.field;
      if (!def) throw new Error(`The custom field “${name}” does not exist`);
      let text: string | null;
      if (action.type === 'set_custom_field') text = await renderTemplate(action.value, env);
      else {
        const res = await extractWithAi(env, action.question);
        step.details = { ...step.details, answer: res.value, reason: res.reason, cached: res.cached };
        text = res.value;
        if (text === null) return; // nothing found: no change
      }
      const value = text === '' ? null : convertCustomFieldValue(def, text);
      // Written as it is, the field would lose the value it has (#1215).
      if (value === undefined) {
        const problem = `“${text.length > 80 ? `${text.slice(0, 80)}…` : text}” is not a valid value for “${def.name}” (${def.data_type})`;
        if (action.type === 'set_custom_field') throw new Error(problem);
        // Models write “unknown” instead of null: like nothing found, the other steps go on.
        step.status = 'skipped';
        step.details = { ...step.details, unchanged: problem };
        return;
      }
      const fields = (patch.custom_fields ?? (doc.custom_fields ?? []).map((f) => ({ field: f.field, value: f.value }))).filter((f) => f.field !== def.id);
      fields.push({ field: def.id, value });
      patch.custom_fields = fields;
      note(`field:${def.name}`, (doc.custom_fields ?? []).find((f) => f.field === def.id)?.value ?? null, value);
      return;
    }
    case 'assign_asn': {
      if (doc.archive_serial_number != null || patch.archive_serial_number != null) {
        step.details = { kept: doc.archive_serial_number };
        return;
      }
      const next = env.ctx.archive().nextAsn ? await env.ctx.archive().nextAsn!(doc.library_id ?? null) : null;
      if (next === null) throw new Error('This archive cannot assign archive serial numbers');
      patch.archive_serial_number = next;
      note('archive_serial_number', null, next);
      return;
    }
    case 'set_owner': {
      const username = await nameOf(action.username, env);
      let id: number | null = null;
      if (username) {
        const wanted = normalizeName(username);
        if (env.ctx.archive().capabilities.libraries) id = env.ctx.repos.users.list().find((u) => normalizeName(u.username) === wanted)?.id ?? null;
        else id = (await meta.extras()).users.find((u) => normalizeName(u.username) === wanted)?.id ?? null;
        if (id === null) throw new Error(`The user “${username}” does not exist`);
      }
      patch.owner = id;
      note('owner', doc.owner ?? null, username);
      return;
    }
    case 'move_to_library': {
      if (!env.ctx.archive().capabilities.libraries) throw new Error('Libraries exist only in the built-in archive');
      if (!env.workflow.allowedLibraries.includes(action.libraryId)) throw new Error('The library is not among the allowed targets of the workflow');
      if (doc.library_id === action.libraryId) {
        step.details = { kept: true };
        return;
      }
      patch.library_id = action.libraryId;
      note('library', env.ctx.repos.libraries.get(doc.library_id ?? -1)?.name ?? doc.library_id, env.ctx.repos.libraries.get(action.libraryId)?.name ?? action.libraryId);
      return;
    }
    default:
      return;
  }
}

/** A name that may be a `{{…}}` template (null stays null: remove). */
async function nameOf(name: string | null, env: ActionEnv): Promise<string | null> {
  if (name === null) return null;
  return (await renderNames([name], env))[0] ?? null;
}

/** Write the collected field changes in one update. */
async function flush(pending: Pending, env: ActionEnv): Promise<void> {
  if (!Object.keys(pending.patch).length) {
    pending.steps = [];
    return;
  }
  const patch = pending.patch;
  pending.patch = {};
  const steps = pending.steps;
  pending.steps = [];
  if (env.dryRun) {
    // Later templates and conditions see the planned values.
    env.subject.doc = { ...env.subject.doc, ...(patch as Partial<ArchiveDocument>) };
    forgetFacts(env.subject);
    return;
  }
  const { ctx } = env;
  const before = env.subject.doc;
  const origin = originOf(env);
  try {
    const updated = await ctx.backend(workflowScope(ctx, env.workflow)).updateDocument(before.id, patch, origin);
    // Companion mode: the change appears in the history (with undo) like other changes made here.
    if (!ctx.archive().capabilities.fullChangeLog) {
      ctx.repos.history.add({
        documentId: before.id,
        source: 'workflow',
        model: env.workflow.name,
        title: updated.title ?? null,
        correspondent: env.subject.meta.correspondentName(updated.correspondent),
        documentType: env.subject.meta.documentTypeName(updated.document_type),
        tags: updated.tags ?? [],
        before: snapshotOf(before),
        after: patch as Record<string, unknown>,
      });
    }
    env.subject.doc = updated;
    forgetFacts(env.subject);
    ctx.events.emit({ type: 'document.updated', id: before.id, fields: Object.keys(patch), origin, libraryId: updated.library_id ?? null });
  } catch (err) {
    for (const s of steps) s.status = 'failed';
    throw err;
  }
}

/** Actions other than field changes. Returns the output of the step (default: its details). */
async function sideEffect(action: Action, step: RunStep, env: ActionEnv): Promise<unknown> {
  await sideEffectSteps(action, step, env);
  if (action.type === 'http_request' || action.type === 'run_code' || action.type === 'set_variable' || action.type === 'run_workflow') return step.details.__output;
  const { irreversible: _i, ...output } = step.details;
  return output;
}

async function sideEffectSteps(action: Action, step: RunStep, env: ActionEnv): Promise<void> {
  const { ctx } = env;
  const { doc } = env.subject;
  switch (action.type) {
    case 'analyze': {
      const prompt = action.prompt === null ? null : (rulePrompt(ctx, { prompt: action.prompt }) ?? null);
      if (action.prompt !== null && !prompt) throw new Error(`The prompt ${typeof action.prompt === 'number' ? `#${action.prompt}` : `“${action.prompt}”`} is not in the prompt library`);
      step.details = { prompt: prompt?.name ?? 'system prompt' };
      if (env.dryRun) {
        const before = env.run.trigger.type === 'analysis.before' ? env.analysis : null;
        if (before?.plan.skip) return;
        const plan = before ? addToPlan(before.plan, prompt, action.overrides) : planFromAction(ctx, prompt, action.overrides, env.workflow.name);
        env.analysis = { plan, steps: [...(before?.steps ?? []), step] };
      } else {
        if (!env.hooks.enqueue) throw new Error('The analysis cannot be queued here');
        env.hooks.enqueue(doc.id, { analysis: { prompt, overrides: action.overrides, workflow: env.workflow.name } });
      }
      return;
    }
    case 'skip_analysis':
      if (env.dryRun) env.analysis = { plan: { ...planFromAction(ctx, null, emptyOverrides(), env.workflow.name), skip: env.workflow.name }, steps: [] };
      else env.hooks.skipAnalysis?.(doc.id, `Not analysed (workflow “${env.workflow.name}”)`);
      return;
    case 'run_ocr':
      if (!env.dryRun) {
        if (!env.hooks.enqueue) throw new Error('OCR cannot be queued here');
        env.hooks.enqueue(doc.id, { ocr: true });
      }
      return;
    case 'add_calendar_event': {
      let base: string | null;
      if (action.source === 'created') base = datePart(doc.created_date ?? doc.created);
      else {
        const def = env.subject.meta.customFieldByName(action.field ?? '');
        const v = def ? (doc.custom_fields ?? []).find((f) => f.field === def.id)?.value : null;
        base = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
      }
      if (!base) throw new Error('The document has no such date');
      const d = new Date(`${base}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + action.offsetDays);
      const date = d.toISOString().slice(0, 10);
      const title = await renderTemplate(action.title, env);
      step.details = { date, title };
      if (!env.dryRun) ctx.repos.calendar.addEvent(doc.id, doc.title ?? null, { title, date, time: null, kind: action.kind });
      return;
    }
    case 'notify_inapp': {
      const subject = notifySubject(env);
      const title = await renderTemplate(action.title, env);
      const body = await renderTemplate(action.body, env);
      if (env.dryRun) {
        step.details = { title, recipients: action.users.length + action.groups.length };
        return;
      }
      const to = notifyInApp(ctx, subject, action.users, action.groups, title, body);
      step.details = { title, delivered: to.length };
      return;
    }
    case 'notify_email': {
      const subject = notifySubject(env);
      const to = [...action.to, ...userAddresses(ctx, subject, action.users, action.groups)];
      const mailSubject = await renderTemplate(action.subject, env);
      const body = `${await renderTemplate(action.body, env)}\n\n${subject.url}`;
      if (env.dryRun) {
        step.details = { subject: mailSubject, to };
        return;
      }
      const res = await sendMail(ctx, [...new Set(to)], mailSubject, body);
      step.details = { subject: mailSubject, to: to.length, accepted: res.accepted, attempts: res.attempts };
      return;
    }
    case 'notify_webhook': {
      if (env.dryRun) {
        step.details = { url: action.previewHost ?? safeHost(action.url), preset: action.preset };
        return;
      }
      const res = await notifyWebhook(action.url, action.preset, action.secret, {
        event: 'workflow',
        workflow: { id: env.workflow.id, name: env.workflow.name },
        document: notifySubject(env),
        changes: env.changes,
      });
      step.details = { host: safeHost(action.url), status: res.status, attempts: res.attempts };
      return;
    }
    case 'move_to_trash': {
      if (!action.confirm) throw new Error('Moving to the trash was not confirmed in the workflow');
      if (env.dryRun) return;
      const origin = originOf(env);
      await ctx.backend(workflowScope(ctx, env.workflow)).deleteDocument(doc.id, origin);
      ctx.events.emit({ type: 'document.deleted', id: doc.id, origin, libraryId: doc.library_id ?? null });
      return;
    }
    case 'http_request':
      return httpStep(action, step, env);
    case 'run_code':
      return codeStep(action, step, env);
    case 'run_workflow': {
      const target = ctx.repos.workflows.get(action.workflowId);
      if (!target) throw new Error(`The workflow #${action.workflowId} does not exist any more`);
      const raw = action.documentId.trim() ? await renderValue(action.documentId, env) : doc.id;
      const documentId = Number(raw);
      if (!Number.isInteger(documentId) || documentId <= 0) throw new Error(`“${asText(raw)}” is not a document id`);
      // The input: JSON when it is JSON, else the text (a single placeholder keeps its value).
      let input: unknown = action.input.trim() ? await renderValue(action.input, env) : null;
      if (typeof input === 'string' && /^\s*[[{]/.test(input)) {
        try {
          input = JSON.parse(input);
        } catch {
          /* text */
        }
      }
      step.details = { ...step.details, workflow: target.name, documentId };
      if (env.dryRun) {
        setOutput(step, null, false);
        return;
      }
      if (!env.hooks.runWorkflow) throw new Error('Workflows cannot be started here');
      const runId = await env.hooks.runWorkflow(target.id, documentId, input, env.runId);
      step.details = { ...step.details, runId };
      setOutput(step, { runId, workflow: target.name, documentId }, false);
      return;
    }
    case 'set_variable': {
      const values: Record<string, unknown> = {};
      for (const v of action.values) {
        values[v.name] = await renderValue(v.value, env);
        env.run.vars[v.name] = values[v.name];
      }
      setOutput(step, values, false);
      return;
    }
    default:
      return;
  }
}

/** The output of a step: kept for later steps (hidden field) and, unless sensitive, in the run log. */
function setOutput(step: RunStep, output: unknown, hidden: boolean): void {
  Object.defineProperty(step.details, '__output', { value: output, enumerable: false, configurable: true, writable: true });
  if (hidden) step.details.output = '(not kept: sensitive)';
  else Object.assign(step.details, outputPreview(output));
}

export function netPolicy(ctx: AppContext): NetPolicy {
  return { access: ctx.cfg.workflows.httpAccess, allowedHosts: ctx.cfg.workflows.httpAllowedHosts };
}

type HttpAction = Extract<Action, { type: 'http_request' }>;

async function httpStep(action: HttpAction, step: RunStep, env: ActionEnv): Promise<void> {
  const policy = netPolicy(env.ctx);
  const raw = await renderTemplate(action.url, env);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Not a valid address: ${raw.slice(0, 200)}`);
  }
  for (const q of action.query) url.searchParams.append(await renderTemplate(q.name, env), await renderTemplate(q.value, env, { keepSpace: true }));
  const headers: Record<string, string> = {};
  for (const h of action.headers) headers[h.name] = (await renderTemplate(h.value, env)).replace(/[\r\n]+/g, ' ');
  // A stored credential: its secret goes into the request here, nowhere else.
  const credentialHeaders: string[] = [];
  if (action.credentialId) {
    const c = new CredentialStore(env.ctx).resolve(action.credentialId);
    if (c.kind === 'bearer') headers.Authorization = `Bearer ${c.secret}`;
    else if (c.kind === 'basic') headers.Authorization = `Basic ${Buffer.from(`${c.username ?? ''}:${c.secret}`).toString('base64')}`;
    else if (c.kind === 'header' && c.field) headers[c.field] = c.secret;
    else if (c.kind === 'query' && c.field) url.searchParams.set(c.field, c.secret);
    credentialHeaders.push(c.kind === 'header' && c.field ? c.field.toLowerCase() : 'authorization');
  }
  let body: string | undefined;
  if (action.bodyType !== 'none' && action.method !== 'GET' && action.method !== 'HEAD') {
    body = await renderTemplate(action.body, env, action.bodyType === 'json' ? { escape: 'json' } : {});
    if (action.bodyType === 'json') {
      try {
        JSON.parse(body);
      } catch {
        throw new Error('The body is not valid JSON once the placeholders are filled in');
      }
    }
    if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = action.bodyType === 'json' ? 'application/json' : 'text/plain; charset=utf-8';
  }
  step.details = { ...step.details, method: action.method, url: shownUrl(url) };
  checkUrl(url, policy);
  // A dry run reads (GET, HEAD) but changes nothing elsewhere, unless asked to.
  if (env.dryRun && action.method !== 'GET' && action.method !== 'HEAD' && !env.liveHttp) {
    step.details = { ...step.details, notSent: true };
    setOutput(step, null, false);
    return;
  }
  if (++env.counters.http > GRAPH_LIMITS.httpPerRun) throw new Error(`More than ${GRAPH_LIMITS.httpPerRun} HTTP requests in one run`);
  const secretHeaders = [...action.headers.filter((h) => h.secret).map((h) => h.name.toLowerCase()), ...credentialHeaders];
  const res: HttpResponse = await callHttp(
    { method: action.method, url: url.toString(), headers, body, timeoutMs: action.timeoutSeconds * 1000, responseFormat: action.responseFormat, secretHeaders },
    policy,
    env.signal,
  );
  step.details = { ...step.details, status: res.status };
  setOutput(step, res, action.sensitive);
  if (!res.ok && action.failOnError) {
    // The start of a text answer explains most errors, unless the response is sensitive.
    const hint = !action.sensitive && typeof res.body === 'string' && res.body ? `: ${res.body.slice(0, 200)}` : '';
    throw new HttpCallError(`HTTP ${res.status}${hint}`, res);
  }
}

type CodeAction = Extract<Action, { type: 'run_code' }>;

async function codeStep(action: CodeAction, step: RunStep, env: ActionEnv): Promise<void> {
  const input = { document: await documentView(env, true), trigger: env.run.trigger, nodes: env.run.nodes, vars: env.run.vars };
  const src = action.code.trim();
  const fn = codeCandidates(src, `(async function (input) { const { document, trigger, nodes, vars } = input;\n${src}\n})`);
  const result = await runSandboxed(fn, input, action.timeoutSeconds * 1000, 'Code');
  const size = (JSON.stringify(result) ?? '').length;
  if (size > MAX_CODE_OUTPUT) throw new Error(`The code returned more than ${MAX_CODE_OUTPUT / 1024 / 1024} MB`);
  setOutput(step, result ?? null, false);
}
