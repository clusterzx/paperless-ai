/**
 * Validation of workflow definitions (API input and stored JSON). The types are the shared ones in
 * src/shared/workflows.ts; the checks at the end keep both in step.
 */
import { z } from 'zod';
import { Cron } from 'croner';
import { promptRuleSchema } from '../config/schema.js';
import { EVENT_KINDS } from '../../shared/api.js';
import {
  GRAPH_LIMITS,
  HTTP_METHODS,
  INTAKE_CHANNELS,
  OCR_OUTCOMES,
  SWITCH_CASE_ID,
  VALUE_OPS,
  graphProblems,
  workflowActions,
  type Action,
  type Condition,
  type ConditionGroup,
  type GraphNode,
  type Trigger,
  type WorkflowDefinition,
  type WorkflowGraph,
} from '../../shared/workflows.js';

const names = z.array(z.string().trim().min(1).max(200)).max(200).default([]);
const text = (max = 2000) => z.string().max(max);
const channel = z.enum(INTAKE_CHANNELS);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ids = z.array(z.number().int().positive()).max(200).default([]);

const cron = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine(
    (v) => {
      try {
        new Cron(v, { paused: true }).stop();
        return true;
      } catch {
        return false;
      }
    },
    { message: 'Not a valid cron expression' },
  );

export const triggerSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('document.added'), channels: z.array(channel).max(20).optional() }),
  z.object({ type: z.literal('analysis.before') }),
  z.object({ type: z.literal('document.processed') }),
  z.object({ type: z.literal('document.updated'), fields: z.array(z.string().max(64)).max(30).optional() }),
  z.object({ type: z.literal('document.version_added') }),
  z.object({ type: z.literal('schedule'), cron, query: text(500).optional(), tags: z.array(z.string().max(200)).max(50).optional(), limit: z.number().int().min(1).max(5000).optional() }),
  z.object({ type: z.literal('date.reached'), source: z.enum(['created', 'custom_field', 'calendar']), field: z.string().max(200).optional(), offsetDays: z.number().int().min(-3650).max(3650) }),
  z.object({ type: z.literal('manual') }),
  z.object({ type: z.literal('workflow.called') }),
  z.object({ type: z.literal('ocr.finished'), outcomes: z.array(z.enum(OCR_OUTCOMES)).max(3).optional() }),
  z.object({ type: z.literal('analysis.failed'), finalOnly: z.boolean().optional() }),
  z.object({
    type: z.literal('webhook.incoming'),
    // Made by the server when empty (a new workflow, or a new address asked for).
    token: z.string().trim().max(128).regex(/^[A-Za-z0-9_-]*$/).default(''),
    query: text(500).optional(),
    tags: z.array(z.string().max(200)).max(50).optional(),
    limit: z.number().int().min(1).max(5000).optional(),
  }),
]);

const regexOk = (pattern: string) => {
  // A pattern with placeholders is checked when it runs.
  if (pattern.includes('{{')) return true;
  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
};

export const conditionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('tags'), mode: z.enum(['any', 'all', 'none']), names }),
  z.object({ type: z.literal('correspondent'), names }),
  z.object({ type: z.literal('document_type'), names }),
  z.object({ type: z.literal('storage_path'), names }),
  z.object({ type: z.literal('owner'), names }),
  z.object({ type: z.literal('custom_field'), name: z.string().trim().min(1).max(200), op: z.enum(['set', 'equals', 'gte', 'lte']), value: text(500).optional() }),
  z.object({ type: z.literal('library'), ids }),
  z.object({ type: z.literal('channel'), channels: z.array(channel).max(20) }),
  z.object({ type: z.literal('mail_from'), contains: text(500) }),
  z.object({ type: z.literal('mail_subject'), contains: text(500) }),
  z.object({ type: z.literal('folder_path'), contains: text(1000) }),
  z.object({ type: z.literal('filename'), pattern: text(500) }),
  z.object({ type: z.literal('mime_type'), types: z.array(z.string().max(100)).max(50) }),
  z.object({ type: z.literal('page_count'), min: z.number().int().min(0).optional(), max: z.number().int().min(0).optional() }),
  z
    .object({ type: z.literal('text'), contains: text(1000).optional(), regex: text(500).optional() })
    .refine((c) => {
      if (!c.regex) return true;
      try {
        new RegExp(c.regex, 'iu');
        return true;
      } catch {
        return false;
      }
    }, 'Not a valid regular expression'),
  z.object({ type: z.literal('created'), from: day.optional(), to: day.optional() }),
  z.object({ type: z.literal('added_within'), days: z.number().int().min(0).max(36500) }),
  z.object({ type: z.literal('processed'), value: z.boolean() }),
  z.object({ type: z.literal('analysis_failed'), value: z.boolean() }),
  z.object({ type: z.literal('ai_question'), question: z.string().trim().min(3).max(1000), expect: z.boolean() }),
  z
    .object({ type: z.literal('value'), left: z.string().max(2000), op: z.enum(VALUE_OPS), right: z.string().max(2000).optional() })
    .refine((c) => c.op !== 'matches' || regexOk(c.right ?? ''), 'Not a valid regular expression'),
]);

export const conditionGroupSchema: z.ZodType<ConditionGroup> = z.lazy(() =>
  z.object({ op: z.enum(['all', 'any']), items: z.array(z.union([conditionSchema, conditionGroupSchema])).max(50) }),
);

const template = text(1000);

/** Header names (RFC 9110 token); the connection headers are set by the request itself. */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,200}$/;
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'keep-alive', 'proxy-authorization', 'proxy-connection']);
const pair = (name: z.ZodString) => z.object({ name, value: z.string().max(4000), secret: z.boolean().optional() });
const headerName = z
  .string()
  .trim()
  .regex(HEADER_NAME, 'Not a valid header name')
  .refine((n) => !RESERVED_HEADERS.has(n.toLowerCase()), 'This header is set by the request itself');
export const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('set_title'), template: z.string().trim().min(1).max(500) }),
  z.object({ type: z.literal('add_tags'), names: names.refine((n) => n.length > 0, 'At least one tag') }),
  z.object({ type: z.literal('remove_tags'), names: names.refine((n) => n.length > 0, 'At least one tag') }),
  z.object({ type: z.literal('set_correspondent'), name: z.string().trim().max(200).nullable() }),
  z.object({ type: z.literal('set_document_type'), name: z.string().trim().max(200).nullable() }),
  z.object({ type: z.literal('set_storage_path'), name: z.string().trim().max(200).nullable() }),
  z.object({ type: z.literal('set_custom_field'), name: z.string().trim().min(1).max(200), value: template }),
  z.object({ type: z.literal('assign_asn') }),
  z.object({ type: z.literal('set_owner'), username: z.string().trim().max(200).nullable() }),
  z.object({ type: z.literal('move_to_library'), libraryId: z.number().int().positive() }),
  z.object({ type: z.literal('analyze'), prompt: z.union([z.number().int().positive(), z.string().trim().min(1).max(200)]).nullable(), overrides: promptRuleSchema.shape.overrides }),
  z.object({ type: z.literal('skip_analysis') }),
  z.object({ type: z.literal('run_ocr') }),
  z.object({ type: z.literal('ai_extract'), question: z.string().trim().min(3).max(1000), field: z.string().trim().min(1).max(200) }),
  z.object({
    type: z.literal('add_calendar_event'),
    source: z.enum(['created', 'custom_field']),
    field: z.string().max(200).optional(),
    offsetDays: z.number().int().min(-3650).max(3650),
    title: z.string().trim().min(1).max(300),
    kind: z.enum(EVENT_KINDS),
  }),
  z.object({
    type: z.literal('notify_email'),
    to: z.array(z.email().max(300)).max(50).default([]),
    users: ids,
    groups: ids,
    subject: z.string().trim().min(1).max(300),
    body: template,
  }),
  z.object({ type: z.literal('notify_webhook'), url: z.url({ protocol: /^https?$/ }).max(2000), preset: z.enum(['generic', 'ntfy', 'gotify']).default('generic'), secret: z.string().max(500).optional() }),
  z.object({ type: z.literal('notify_inapp'), users: ids, groups: ids, title: z.string().trim().min(1).max(300), body: template }),
  z.object({ type: z.literal('move_to_trash'), confirm: z.boolean() }),
  z.object({
    type: z.literal('http_request'),
    method: z.enum(HTTP_METHODS).default('GET'),
    url: z.string().trim().min(1).max(2000),
    query: z.array(pair(z.string().trim().min(1).max(200))).max(30).default([]),
    headers: z.array(pair(headerName)).max(30).default([]),
    bodyType: z.enum(['none', 'json', 'text']).default('none'),
    body: z.string().max(100_000).default(''),
    timeoutSeconds: z.number().int().min(1).max(60).default(15),
    failOnError: z.boolean().default(true),
    responseFormat: z.enum(['auto', 'json', 'text']).default('auto'),
    sensitive: z.boolean().default(false),
    credentialId: z.number().int().positive().nullable().optional(),
  }),
  z.object({
    type: z.literal('run_workflow'),
    workflowId: z.number().int().positive(),
    // Empty: the document of the run.
    documentId: z.string().trim().max(500).default(''),
    input: z.string().max(10_000).default(''),
  }),
  z.object({ type: z.literal('run_code'), code: z.string().trim().min(1).max(50_000), timeoutSeconds: z.number().int().min(1).max(30).default(5) }),
  z.object({
    type: z.literal('set_variable'),
    values: z
      .array(z.object({ name: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'Names use letters, digits and _'), value: z.string().max(10_000) }))
      .min(1)
      .max(30),
  }),
]);

const position = z.object({ x: z.number().finite().min(-1e6).max(1e6), y: z.number().finite().min(-1e6).max(1e6) });
const nodeBase = { id: z.string().max(40), name: z.string().trim().min(1).max(200), position };
export const graphNodeSchema = z.discriminatedUnion('kind', [
  z.object({ ...nodeBase, kind: z.literal('trigger') }),
  z.object({ ...nodeBase, kind: z.literal('condition'), conditions: conditionGroupSchema }),
  z.object({
    ...nodeBase,
    kind: z.literal('switch'),
    value: z.string().max(2000),
    cases: z
      .array(
        z
          .object({ id: z.string().regex(SWITCH_CASE_ID, 'Case ids use a-z, 0-9, _ and -'), op: z.enum(VALUE_OPS), value: z.string().max(2000) })
          .refine((c) => c.op !== 'matches' || regexOk(c.value), 'Not a valid regular expression'),
      )
      .max(30),
  }),
  z.object({ ...nodeBase, kind: z.literal('action'), action: actionSchema }),
  z.object({ ...nodeBase, kind: z.literal('loop'), items: z.string().trim().min(1, 'Name the list').max(2000), max: z.number().int().min(1).max(GRAPH_LIMITS.loopItems).default(100) }),
  z
    .object({
      ...nodeBase,
      kind: z.literal('wait'),
      mode: z.enum(['duration', 'until']),
      minutes: z.number().int().min(1).max(GRAPH_LIMITS.waitDays * 1440).default(60),
      until: z.string().max(500).default(''),
    })
    .refine((n) => n.mode === 'duration' || n.until.trim() !== '', 'Name the date to wait for'),
]);

export const graphSchema = z
  .object({
    nodes: z.array(graphNodeSchema).min(1).max(GRAPH_LIMITS.nodes),
    edges: z.array(z.object({ from: z.string().max(40), port: z.string().max(50), to: z.string().max(40) })).max(GRAPH_LIMITS.edges),
  })
  .superRefine((g, ctx) => {
    for (const message of graphProblems(g)) ctx.addIssue({ code: 'custom', message });
  });

export const workflowDefinitionSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    enabled: z.boolean().default(true),
    libraryId: z.number().int().positive().nullable().default(null),
    trigger: triggerSchema,
    conditions: conditionGroupSchema.default({ op: 'all', items: [] }),
    actions: z.array(actionSchema).max(30).default([]),
    stopAfterMatch: z.boolean().default(false),
    allowedLibraries: z.array(z.number().int().positive()).max(200).default([]),
    graph: graphSchema.nullable().default(null),
  })
  .superRefine((w, ctx) => {
    if (w.trigger.type === 'analysis.before') {
      if (w.graph) ctx.addIssue({ code: 'custom', path: ['graph'], message: 'Workflows before the analysis are lists of actions, not graphs' });
      const bad = w.actions.filter((a) => a.type !== 'analyze' && a.type !== 'skip_analysis');
      if (bad.length) ctx.addIssue({ code: 'custom', path: ['actions'], message: `Before the analysis only "analyze" and "skip analysis" are possible (not ${bad.map((a) => a.type).join(', ')})` });
    }
    if (w.graph && (w.actions.length || w.conditions.items.length)) {
      ctx.addIssue({ code: 'custom', path: ['graph'], message: 'A workflow with a graph keeps its conditions and actions in the graph (send them empty)' });
    }
    const path = (i: number): (string | number)[] => (w.graph ? ['graph', 'nodes', i, 'action'] : ['actions', i]);
    const actions = w.graph ? w.graph.nodes.map((n: GraphNode) => (n.kind === 'action' ? n.action : null)) : w.actions;
    actions.forEach((a, i) => {
      if (!a) return;
      if (a.type === 'move_to_trash' && !a.confirm) ctx.addIssue({ code: 'custom', path: [...path(i), 'confirm'], message: 'Moving to the trash needs the confirmation' });
      if (a.type === 'move_to_library' && !w.allowedLibraries.includes(a.libraryId)) {
        ctx.addIssue({ code: 'custom', path: [...path(i), 'libraryId'], message: 'The target library must be in the allowed libraries of the workflow' });
      }
    });
    if (workflowActions(w).filter((a) => a.type === 'http_request').length > GRAPH_LIMITS.httpPerRun) {
      ctx.addIssue({ code: 'custom', path: ['graph'], message: `At most ${GRAPH_LIMITS.httpPerRun} HTTP requests per workflow` });
    }
  });

// The schemas describe the shared types.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const checks: [Same<z.output<typeof triggerSchema>, Trigger>, Same<z.output<typeof conditionSchema>, Condition>] = [true, true];
void checks;
const actionCheck = (a: z.output<typeof actionSchema>): Action => a;
const definitionCheck = (w: z.output<typeof workflowDefinitionSchema>): WorkflowDefinition => w;
const graphCheck = (g: z.output<typeof graphSchema>): WorkflowGraph => g;
void graphCheck;
void actionCheck;
void definitionCheck;
