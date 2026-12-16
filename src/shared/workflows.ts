/**
 * Workflows: when something happens (trigger), if the document matches (conditions), then do
 * something (actions). Shared by the server and the web interface. See docs/standalone/workflows.md.
 */
import type { PromptRuleOverrides } from './promptRules.js';
import type { EventKind } from './api.js';

export const INTAKE_CHANNELS = ['upload', 'api', 'folder', 'mail', 'webdav', 'import', 'share', 'scan', 'webhook'] as const;
export type IntakeChannelName = (typeof INTAKE_CHANNELS)[number];

/** How an OCR run ended: its text replaced a worse one, the existing text was better, or it failed. */
export const OCR_OUTCOMES = ['improved', 'kept', 'failed'] as const;
export type OcrOutcome = (typeof OCR_OUTCOMES)[number];

/** Comparisons of the value condition and the switch node (text, case-insensitive; numbers for gt…lte). */
export const VALUE_OPS = ['equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with', 'matches', 'gt', 'gte', 'lt', 'lte', 'empty', 'not_empty'] as const;
export type ValueOp = (typeof VALUE_OPS)[number];

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

/** A query parameter or header of an HTTP request. `secret`: never shown to others or stored in the run log. */
export interface HttpPair {
  name: string;
  value: string;
  secret?: boolean;
}

export type Trigger =
  | { type: 'document.added'; channels?: IntakeChannelName[] }
  | { type: 'analysis.before' }
  | { type: 'document.processed' }
  /** Fields: title, tags, correspondent, document_type, created, custom_fields, library_id … (empty = any). */
  | { type: 'document.updated'; fields?: string[] }
  | { type: 'document.version_added' }
  /** Cron expression; the documents matching the filter (at most `limit`) get a run each time. */
  | { type: 'schedule'; cron: string; query?: string; tags?: string[]; limit?: number }
  /** A date of the document plus `offsetDays` is today. */
  | { type: 'date.reached'; source: 'created' | 'custom_field' | 'calendar'; field?: string; offsetDays: number }
  | { type: 'manual' }
  /** OCR of a document finished (empty outcomes = any). */
  | { type: 'ocr.finished'; outcomes?: OcrOutcome[] }
  /** The AI analysis of a document failed; `finalOnly`: only when no attempt is left. */
  | { type: 'analysis.failed'; finalOnly?: boolean }
  /**
   * A call of /api/hooks/workflows/<token>. The documents come from the call (`documentId`,
   * `documentIds`) or, without them, from the filter (like a schedule). The token is made by the server.
   */
  | { type: 'webhook.incoming'; token: string; query?: string; tags?: string[]; limit?: number }
  /** Started by the step "Start a workflow" of another workflow (data: `{{trigger.input}}`, `{{trigger.from}}`). */
  | { type: 'workflow.called' };

export type TriggerType = Trigger['type'];

export type Condition =
  | { type: 'tags'; mode: 'any' | 'all' | 'none'; names: string[] }
  | { type: 'correspondent'; names: string[] }
  | { type: 'document_type'; names: string[] }
  | { type: 'storage_path'; names: string[] }
  | { type: 'owner'; names: string[] }
  | { type: 'custom_field'; name: string; op: 'set' | 'equals' | 'gte' | 'lte'; value?: string }
  | { type: 'library'; ids: number[] }
  | { type: 'channel'; channels: IntakeChannelName[] }
  | { type: 'mail_from'; contains: string }
  | { type: 'mail_subject'; contains: string }
  | { type: 'folder_path'; contains: string }
  /** Glob pattern (`*`, `?`), case-insensitive. */
  | { type: 'filename'; pattern: string }
  | { type: 'mime_type'; types: string[] }
  | { type: 'page_count'; min?: number; max?: number }
  | { type: 'text'; contains?: string; regex?: string }
  | { type: 'created'; from?: string; to?: string }
  | { type: 'added_within'; days: number }
  | { type: 'processed'; value: boolean }
  | { type: 'analysis_failed'; value: boolean }
  /** One short AI call: the answer must be `expect`. */
  | { type: 'ai_question'; question: string; expect: boolean }
  /** Compare a value of the run (`{{nodes.http.body.status}}`, `{{trigger.outcome}}` …) with another. */
  | { type: 'value'; left: string; op: ValueOp; right?: string };

export type ConditionType = Condition['type'];

export interface ConditionGroup {
  op: 'all' | 'any';
  items: (Condition | ConditionGroup)[];
}

export type Action =
  | { type: 'set_title'; template: string }
  | { type: 'add_tags'; names: string[] }
  | { type: 'remove_tags'; names: string[] }
  | { type: 'set_correspondent'; name: string | null }
  | { type: 'set_document_type'; name: string | null }
  | { type: 'set_storage_path'; name: string | null }
  | { type: 'set_custom_field'; name: string; value: string }
  | { type: 'assign_asn' }
  | { type: 'set_owner'; username: string | null }
  | { type: 'move_to_library'; libraryId: number }
  /** The prompt rule action: a library prompt (null = the system prompt) and processing overrides. */
  | { type: 'analyze'; prompt: number | string | null; overrides: PromptRuleOverrides }
  | { type: 'skip_analysis' }
  | { type: 'run_ocr' }
  | { type: 'ai_extract'; question: string; field: string }
  | { type: 'add_calendar_event'; source: 'created' | 'custom_field'; field?: string; offsetDays: number; title: string; kind: EventKind }
  | { type: 'notify_email'; to: string[]; users: number[]; groups: number[]; subject: string; body: string }
  | { type: 'notify_webhook'; url: string; preset: 'generic' | 'ntfy' | 'gotify'; secret?: string; /** Dry runs only: the host of the real address (the action gets an inert one). */ previewHost?: string }
  | { type: 'notify_inapp'; users: number[]; groups: number[]; title: string; body: string }
  /** Needs `confirm: true` – set explicitly in the editor. */
  | { type: 'move_to_trash'; confirm: boolean }
  /**
   * Call an HTTP API. The response (status, headers, body) is the output of the step. Addresses are
   * checked against the network access of workflows (Settings). `sensitive`: the response is not kept in the run log.
   */
  | {
      type: 'http_request';
      method: HttpMethod;
      url: string;
      query: HttpPair[];
      headers: HttpPair[];
      bodyType: 'none' | 'json' | 'text';
      body: string;
      timeoutSeconds: number;
      failOnError: boolean;
      responseFormat: 'auto' | 'json' | 'text';
      sensitive: boolean;
      /** A stored credential (Settings → Workflows): its secret is added to the request on the server. */
      credentialId?: number | null;
    }
  /** JavaScript in a sandbox (no network, no files): gets `{ document, trigger, nodes, vars }`, its return value is the output. */
  | { type: 'run_code'; code: string; timeoutSeconds: number }
  /** Set variables of the run (`{{vars.<name>}}`). */
  | { type: 'set_variable'; values: { name: string; value: string }[] }
  /**
   * Start another workflow (its trigger is "called by another workflow"): for this document or the
   * one `documentId` names, with `input` (a template, JSON or text) as `{{trigger.input}}`.
   */
  | { type: 'run_workflow'; workflowId: number; documentId: string; input: string };

export type ActionType = Action['type'];

export interface WorkflowDefinition {
  name: string;
  enabled: boolean;
  /** null = global (administrators only). */
  libraryId: number | null;
  trigger: Trigger;
  conditions: ConditionGroup;
  actions: Action[];
  /** Do not evaluate later workflows of the same trigger for this document (prompt rule semantics). */
  stopAfterMatch: boolean;
  /** Libraries `move_to_library` may target. */
  allowedLibraries: number[];
  /**
   * The workflow as a graph of nodes (the canvas). Without one, `conditions` and `actions` are the
   * workflow (and run as the graph trigger → condition → actions). With one, both are empty.
   */
  graph?: WorkflowGraph | null;
}

// ---------------------------------------------------------------- graphs

/** A case of a switch node: its port is `case:<id>`. */
export interface SwitchCase {
  id: string;
  op: ValueOp;
  value: string;
}

interface NodeBase {
  /** Unique in the workflow; the name of its output in templates (`{{nodes.<id>…}}`). */
  id: string;
  name: string;
  position: { x: number; y: number };
}

export type GraphNode =
  | (NodeBase & { kind: 'trigger' })
  /** If/else: port `true` or `false`. */
  | (NodeBase & { kind: 'condition'; conditions: ConditionGroup })
  /** The first case that matches the value (`case:<id>`), else `default`. */
  | (NodeBase & { kind: 'switch'; value: string; cases: SwitchCase[] })
  /** One action: port `next`, or `error` when it failed (without an `error` edge the run fails). */
  | (NodeBase & { kind: 'action'; action: Action })
  /**
   * For each element of a list (`items`, a template giving a list): the steps after `each` run once
   * per element (`{{loop.item}}`, `{{loop.index}}`), then the run goes on at `done`.
   */
  | (NodeBase & { kind: 'loop'; items: string; max: number })
  /** Wait some minutes or until a date and time (a template); the run is kept and goes on after a restart. */
  | (NodeBase & { kind: 'wait'; mode: 'duration' | 'until'; minutes: number; until: string });

export type NodeKind = GraphNode['kind'];

export interface GraphEdge {
  from: string;
  /** `next`, `true`, `false`, `error`, `default` or `case:<id>`. */
  port: string;
  to: string;
}

export interface WorkflowGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export const NODE_ID = /^[a-z][a-z0-9_]{0,39}$/;
export const SWITCH_CASE_ID = /^[a-z0-9_-]{1,40}$/;

/** Limits of graphs and their runs (loop protection, run time). */
export const GRAPH_LIMITS = {
  nodes: 100,
  edges: 300,
  stepsPerRun: 1000,
  httpPerRun: 100,
  runSeconds: 300,
  loopItems: 500,
  waitDays: 30,
} as const;

/** The ports a node has. */
export function portsOf(node: GraphNode): string[] {
  switch (node.kind) {
    case 'trigger':
      return ['next'];
    case 'condition':
      return ['true', 'false'];
    case 'switch':
      return [...node.cases.map((c) => `case:${c.id}`), 'default'];
    case 'action':
      return ['next', 'error'];
    case 'loop':
      return ['each', 'done'];
    case 'wait':
      return ['next'];
  }
}

/** The nodes an output leads to, directly or further on. */
export function reachable(g: WorkflowGraph, from: string, port?: string): Set<string> {
  const seen = new Set<string>();
  const queue = g.edges.filter((e) => e.from === from && (port === undefined || e.port === port)).map((e) => e.to);
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of g.edges) if (e.from === id) queue.push(e.to);
  }
  return seen;
}

/** What is wrong with a graph (empty when nothing): ids, ports, one trigger, no cycles. */
export function graphProblems(g: WorkflowGraph): string[] {
  const problems: string[] = [];
  const nodes = new Map<string, GraphNode>();
  for (const n of g.nodes) {
    if (!NODE_ID.test(n.id)) problems.push(`Node id “${n.id}” must start with a letter and use only a-z, 0-9 and _`);
    if (nodes.has(n.id)) problems.push(`Node id “${n.id}” is used twice`);
    nodes.set(n.id, n);
    if (n.kind === 'switch') {
      const ids = new Set<string>();
      for (const c of n.cases) {
        if (ids.has(c.id)) problems.push(`Case “${c.id}” of “${n.name}” is used twice`);
        ids.add(c.id);
      }
    }
  }
  const triggers = g.nodes.filter((n) => n.kind === 'trigger');
  if (triggers.length !== 1) problems.push('A workflow has exactly one trigger node');
  const seen = new Set<string>();
  for (const e of g.edges) {
    const from = nodes.get(e.from);
    const to = nodes.get(e.to);
    if (!from || !to) {
      problems.push(`A connection refers to a node that does not exist (${e.from} → ${e.to})`);
      continue;
    }
    if (!portsOf(from).includes(e.port)) problems.push(`“${from.name}” has no output “${e.port}”`);
    if (to.kind === 'trigger') problems.push('Nothing can lead into the trigger');
    if (e.from === e.to) problems.push(`“${from.name}” cannot lead to itself`);
    const key = `${e.from}|${e.port}|${e.to}`;
    if (seen.has(key)) problems.push(`The connection ${e.from} → ${e.to} exists twice`);
    seen.add(key);
  }
  if (!problems.length && hasCycle(g)) problems.push('The connections form a loop - a workflow runs from the trigger forward only');
  // A waiting run is kept between two steps; inside "for each" it would lose its place in the list.
  if (!problems.length) {
    for (const loop of g.nodes.filter((n) => n.kind === 'loop')) {
      const body = reachable(g, loop.id, 'each');
      const wait = g.nodes.find((n) => n.kind === 'wait' && body.has(n.id));
      if (wait) problems.push(`“${wait.name}” waits inside “${loop.name}” - waiting is not possible for each element`);
    }
  }
  return problems;
}

function hasCycle(g: WorkflowGraph): boolean {
  const indegree = new Map(g.nodes.map((n) => [n.id, 0]));
  for (const e of g.edges) indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  const ready = [...indegree].filter(([, d]) => d === 0).map(([id]) => id);
  let visited = 0;
  while (ready.length) {
    const id = ready.pop()!;
    visited++;
    for (const e of g.edges) {
      if (e.from !== id) continue;
      const d = (indegree.get(e.to) ?? 0) - 1;
      indegree.set(e.to, d);
      if (d === 0) ready.push(e.to);
    }
  }
  return visited !== g.nodes.length;
}

const STEP_X = 280;

/**
 * The graph of a workflow of the list kind: trigger → conditions (if any) → actions in order, from
 * left to right. `label` names the action nodes.
 */
export function listToGraph(
  def: Pick<WorkflowDefinition, 'conditions' | 'actions'>,
  label: (a: Action) => string,
  names: { trigger: string; conditions: string } = { trigger: 'Trigger', conditions: 'Conditions' },
): WorkflowGraph {
  const nodes: GraphNode[] = [{ id: 'trigger', kind: 'trigger', name: names.trigger, position: { x: 0, y: 0 } }];
  const edges: GraphEdge[] = [];
  let prev = 'trigger';
  let port = 'next';
  let x = STEP_X;
  if (def.conditions.items.length) {
    nodes.push({ id: 'conditions', kind: 'condition', name: names.conditions, conditions: def.conditions, position: { x, y: 0 } });
    edges.push({ from: prev, port, to: 'conditions' });
    prev = 'conditions';
    port = 'true';
    x += STEP_X;
  }
  def.actions.forEach((action, i) => {
    const id = `a${i + 1}`;
    nodes.push({ id, kind: 'action', name: label(action), action, position: { x, y: 0 } });
    edges.push({ from: prev, port, to: id });
    prev = id;
    port = 'next';
    x += STEP_X;
  });
  return { nodes, edges };
}

/**
 * The list a graph is, when it is one: trigger → one condition node (only its `true` output used)
 * → actions in a row, without branches or error paths. Null otherwise.
 */
export function graphToList(g: WorkflowGraph): Pick<WorkflowDefinition, 'conditions' | 'actions'> | null {
  const trigger = g.nodes.find((n) => n.kind === 'trigger');
  if (!trigger) return null;
  const out = (id: string) => g.edges.filter((e) => e.from === id);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  let conditions: ConditionGroup = { op: 'all', items: [] };
  const actions: Action[] = [];
  let edges = out(trigger.id);
  const seen = new Set<string>([trigger.id]);
  while (edges.length) {
    if (edges.length !== 1) return null;
    const node = byId.get(edges[0].to);
    if (!node || seen.has(node.id)) return null;
    seen.add(node.id);
    if (node.kind === 'condition') {
      if (actions.length || conditions.items.length || edges[0].port !== 'next') return null;
      conditions = node.conditions;
      edges = out(node.id);
      if (edges.some((e) => e.port !== 'true')) return null;
    } else if (node.kind === 'action') {
      actions.push(node.action);
      edges = out(node.id);
      if (edges.some((e) => e.port !== 'next')) return null;
    } else return null;
  }
  // Nodes that are not connected would be lost.
  if (seen.size !== g.nodes.length) return null;
  return { conditions, actions };
}

/** All actions of a workflow (its list, or the action nodes of its graph). */
export function workflowActions(def: Pick<WorkflowDefinition, 'actions' | 'graph'>): Action[] {
  return def.graph ? def.graph.nodes.flatMap((n) => (n.kind === 'action' ? [n.action] : [])) : def.actions;
}

export interface Workflow extends WorkflowDefinition {
  id: number;
  position: number;
  revision: number;
  suspendedReason: string | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  /** Read-only (prompt rules from the environment variable). */
  locked?: boolean;
  stats?: { runs7d: number; failed7d: number; lastRun: { status: RunStatus; at: number } | null; rateLimited: boolean };
}

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'not_matched';

export interface RunStep {
  idx: number;
  /** The graph node of the step. */
  node?: string;
  kind: 'condition' | 'action';
  name: string;
  status: 'matched' | 'not_matched' | 'done' | 'failed' | 'skipped' | 'planned';
  details: Record<string, unknown>;
  durationMs: number | null;
}

export interface WorkflowRun {
  id: number;
  workflowId: number;
  workflowName: string;
  revision: number;
  documentId: number | null;
  documentTitle?: string | null;
  trigger: TriggerType;
  status: RunStatus;
  dryRun: boolean;
  error: string | null;
  queuedAt: number;
  finishedAt: number | null;
  /** A run that waits (a wait step): when it goes on. */
  resumeAt?: number | null;
  steps?: RunStep[];
}

/** POST /api/workflows/dry-run */
export interface DryRunResult {
  matched: boolean;
  steps: RunStep[];
  /** Field changes the actions would make (before → after). */
  changes: { field: string; before: unknown; after: unknown }[];
  tokens: number;
  /** Output of each node that ran (`{{nodes.<id>}}`). */
  outputs?: Record<string, unknown>;
  /** Variables at the end of the run. */
  vars?: Record<string, unknown>;
}

export function emptyGroup(op: 'all' | 'any' = 'all'): ConditionGroup {
  return { op, items: [] };
}

export function isGroup(c: Condition | ConditionGroup): c is ConditionGroup {
  return 'items' in c && 'op' in c;
}

/** Triggers that exist only with the built-in archive. */
export const BUILTIN_ONLY_TRIGGERS: TriggerType[] = ['document.version_added'];
export const BUILTIN_ONLY_ACTIONS: ActionType[] = ['move_to_library'];

/** Actions that shape the analysis – the only ones allowed for `analysis.before`. */
export const ANALYSIS_ACTIONS: ActionType[] = ['analyze', 'skip_analysis'];

/** Actions whose effect outside Paperless-AI cannot be undone (marked in the editor and the run log). */
export const IRREVERSIBLE_ACTIONS: ActionType[] = ['notify_email', 'notify_webhook', 'http_request'];

/** Roots of `{{…}}` placeholders. */
export const TEMPLATE_ROOTS = ['document', 'trigger', 'nodes', 'vars', 'loop', 'workflow', 'run', 'now', 'today'] as const;

// ---------------------------------------------------------------- credentials

/** How a stored credential goes into a request. */
export const CREDENTIAL_KINDS = ['bearer', 'basic', 'header', 'query'] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

/** A stored credential as the API shows it: never its secret. */
export interface WorkflowCredential {
  id: number;
  name: string;
  kind: CredentialKind;
  /** The header (kind header) or query parameter (kind query). */
  field: string | null;
  /** The user name of HTTP Basic authentication. */
  username: string | null;
  /** False when the secret cannot be read any more (the instance secret changed). */
  readable: boolean;
  /** Workflows whose HTTP requests use it. */
  usedBy: { id: number; name: string }[];
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowCredentialInput {
  name: string;
  kind: CredentialKind;
  field?: string | null;
  username?: string | null;
  /** Left out when changing: the stored secret stays. */
  secret?: string;
}

export const TEMPLATE_FIELDS = ['title', 'correspondent', 'document_type', 'created', 'created_year', 'created_month', 'added', 'library', 'asn', 'mail_from', 'mail_subject', 'filename'] as const;
