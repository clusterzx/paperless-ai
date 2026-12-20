/**
 * Templates of workflows (docs/standalone/workflows.md §5): the short placeholders of the first
 * version (`{title}`, `{field:Betrag}`) and paths into the data of a run:
 *
 *   {{document.title}}  {{document.custom_fields.Betrag}}  {{trigger.outcome}}
 *   {{nodes.lookup.body.items[0].name}}  {{vars.total}}  {{loop.item}}  {{workflow.name}}  {{now}}  {{today}}
 *
 * A path that leads nowhere gives an empty text. Values are inserted as text (objects as JSON);
 * there are no expressions - computing is done by a code step.
 */
import type { AppContext } from '../context.js';
import type { ArchiveDocument } from '../backend/types.js';
import { datePart } from '../processing/dates.js';
import { localDay } from '../../shared/dates.js';
import type { RunSubject } from './evaluate.js';

/** The data a run collects: the trigger, the outputs of its steps and its variables. */
export interface RunContext {
  trigger: Record<string, unknown>;
  nodes: Record<string, unknown>;
  vars: Record<string, unknown>;
  /** Inside "for each": the element, its index (from 0) and the number of elements. */
  loop?: { item: unknown; index: number; count: number };
}

export function newRunContext(trigger: Record<string, unknown> = {}): RunContext {
  return { trigger, nodes: {}, vars: {} };
}

/** What a template needs: the document of the run and (in a run) the data it collected. */
export interface TemplateEnv {
  ctx: AppContext;
  subject: RunSubject;
  run?: RunContext;
  workflow?: { id: number; name: string };
  runId?: number | null;
}

/** Longest document text a template or a code step gets. */
const MAX_CONTENT = 200_000;

/** Text of the document the conditions and AI questions see (local OCR text wins, like the analysis). */
export function documentText(ctx: AppContext, doc: ArchiveDocument): string {
  return ctx.repos.ocr.localText(doc.id, doc.modified ?? null) ?? doc.content ?? '';
}

/** Link for e-mails and webhooks: absolute with the public address of Paperless-AI when it is set. */
export function absoluteLink(ctx: AppContext, id: number): string {
  const link = ctx.documentLink(id);
  return /^https?:\/\//.test(link) ? link : `${ctx.cfg.auth.publicUrl}${link}`;
}

// ---------------------------------------------------------------- the short placeholders

export async function templateValues(env: TemplateEnv): Promise<Record<string, string>> {
  const { doc, meta, intake } = env.subject;
  await meta.snapshot();
  const created = datePart(doc.created_date ?? doc.created) ?? '';
  const lib = doc.library_id != null ? env.ctx.repos.libraries.get(doc.library_id)?.name : undefined;
  return {
    title: doc.title ?? '',
    correspondent: meta.correspondentName(doc.correspondent) ?? '',
    document_type: meta.documentTypeName(doc.document_type) ?? '',
    created,
    created_year: created.slice(0, 4),
    created_month: created.slice(5, 7),
    added: (doc.added ?? '').slice(0, 10),
    library: lib ?? '',
    asn: doc.archive_serial_number != null ? String(doc.archive_serial_number) : '',
    mail_from: intake.mailFrom ?? '',
    mail_subject: intake.mailSubject ?? '',
    filename: intake.filename ?? doc.original_file_name ?? '',
  };
}

// ---------------------------------------------------------------- the document as data

/**
 * The document as code steps and `{{document…}}` see it: names instead of ids, custom fields by
 * name. `withContent`: the text (capped) is included.
 */
export async function documentView(env: TemplateEnv, withContent: boolean): Promise<Record<string, unknown>> {
  const { doc, meta, intake } = env.subject;
  await meta.snapshot();
  const fields: Record<string, unknown> = {};
  for (const f of doc.custom_fields ?? []) {
    const def = meta.customField(f.field);
    fields[def?.name ?? String(f.field)] = f.value ?? null;
  }
  let storagePath: string | null = null;
  if (doc.storage_path != null) {
    try {
      storagePath = (await meta.extras()).storagePaths.find((p) => p.id === doc.storage_path)?.name ?? null;
    } catch {
      storagePath = null;
    }
  }
  const view: Record<string, unknown> = {
    id: doc.id,
    title: doc.title ?? '',
    correspondent: meta.correspondentName(doc.correspondent) ?? null,
    document_type: meta.documentTypeName(doc.document_type) ?? null,
    storage_path: storagePath,
    tags: (doc.tags ?? []).map((t) => meta.tagName(t)).filter((t): t is string => Boolean(t)),
    created: datePart(doc.created_date ?? doc.created) ?? null,
    added: doc.added ?? null,
    modified: doc.modified ?? null,
    asn: doc.archive_serial_number ?? null,
    library_id: doc.library_id ?? null,
    library: doc.library_id != null ? (env.ctx.repos.libraries.get(doc.library_id)?.name ?? null) : null,
    mime_type: doc.mime_type ?? null,
    page_count: doc.page_count ?? null,
    original_file_name: doc.original_file_name ?? null,
    custom_fields: fields,
    url: absoluteLink(env.ctx, doc.id),
    mail_from: intake.mailFrom ?? null,
    mail_subject: intake.mailSubject ?? null,
    channel: intake.channel ?? null,
  };
  if (withContent) view.content = documentText(env.ctx, doc).slice(0, MAX_CONTENT);
  return view;
}

// ---------------------------------------------------------------- paths

type Segment = string | number;

/** `nodes.lookup.body.items[0]["a b"]` → segments; null when it is not a path. */
export function parsePath(path: string): Segment[] | null {
  const segments: Segment[] = [];
  const token = /\s*(?:([A-Za-z_$][\w$-]*)|\[(\d{1,9})\]|\["((?:[^"\\]|\\.)*)"\]|\['((?:[^'\\]|\\.)*)'\])/y;
  let pos = 0;
  let first = true;
  while (pos < path.length) {
    if (!first) {
      if (path[pos] === '.') pos++;
      else if (path[pos] !== '[') return null;
    }
    token.lastIndex = pos;
    const m = token.exec(path);
    if (!m) return null;
    if (m[1] !== undefined) segments.push(m[1]);
    else if (m[2] !== undefined) segments.push(Number(m[2]));
    else segments.push((m[3] ?? m[4]).replace(/\\(.)/g, '$1'));
    pos = token.lastIndex;
    first = false;
    while (path[pos] === ' ') pos++;
  }
  return segments.length ? segments : null;
}

/** Own properties only: no way into prototypes. */
function step(value: unknown, key: Segment): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    if (typeof key === 'number') return value[key];
    if (key === 'length') return value.length;
    return undefined;
  }
  if (typeof value === 'object') return Object.hasOwn(value, key) ? (value as Record<string, unknown>)[String(key)] : undefined;
  if (typeof value === 'string' && key === 'length') return value.length;
  return undefined;
}

/** The value a path leads to (undefined when nothing). */
export async function resolvePath(segments: Segment[], env: TemplateEnv): Promise<unknown> {
  const [root, ...rest] = segments;
  let value: unknown;
  switch (root) {
    case 'document':
      value =
        rest[0] === 'content'
          ? { content: documentText(env.ctx, env.subject.doc).slice(0, MAX_CONTENT) }
          : await documentView(env, false);
      break;
    case 'trigger':
      value = env.run?.trigger ?? {};
      break;
    case 'nodes':
      value = env.run?.nodes ?? {};
      break;
    case 'vars':
      value = env.run?.vars ?? {};
      break;
    case 'loop':
      value = env.run?.loop ?? {};
      break;
    case 'workflow':
      value = env.workflow ? { id: env.workflow.id, name: env.workflow.name } : {};
      break;
    case 'run':
      value = { id: env.runId ?? null };
      break;
    case 'now':
      value = new Date().toISOString();
      break;
    case 'today':
      value = localDay();
      break;
    default: {
      // {{title}}, {{ correspondent }} …: the short placeholders (as in folder templates).
      if (rest.length || typeof root !== 'string') return undefined;
      const legacy = await templateValues(env);
      return Object.hasOwn(legacy, root) ? legacy[root] : undefined;
    }
  }
  for (const key of rest) value = step(value, key);
  return value;
}

// ---------------------------------------------------------------- rendering

const PLACEHOLDER = /\{\{\s*([^{}]{1,300}?)\s*\}\}|\{field:([^{}]{1,128})\}|\{([a-z_]+)\}/g;
const SINGLE = /^\s*\{\{\s*([^{}]{1,300}?)\s*\}\}\s*$/;

export interface RenderOptions {
  /**
   * `json`: values are inserted so that the text stays JSON (strings escaped inside quotes, quoted
   * outside them, objects as JSON).
   */
  escape?: 'json';
  /** Only `{{…}}` placeholders (names of tags, correspondents …): `{` in a name stays as it is. */
  pathsOnly?: boolean;
  /** Keep spaces at the start and end (default: trimmed). */
  keepSpace?: boolean;
}

export function asText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return '';
  }
}

function asJson(v: unknown, quoted: boolean): string {
  if (quoted) return JSON.stringify(asText(v)).slice(1, -1);
  return JSON.stringify(v === undefined ? null : v) ?? 'null';
}

/** Whether a JSON text ends inside a string, given whether it started in one. */
function endsInString(text: string, inString: boolean): boolean {
  let inside = inString;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inside && c === '\\') i++;
    else if (c === '"') inside = !inside;
  }
  return inside;
}

/**
 * Fill in a template. One pass: inserted values are never read as placeholders again (a title
 * containing `{asn}` stays as it is).
 */
export async function renderTemplate(template: string, env: TemplateEnv, opts: RenderOptions = {}): Promise<string> {
  const matches = [...template.matchAll(PLACEHOLDER)];
  if (!matches.length) return opts.keepSpace ? template : template.trim();
  let legacy: Record<string, string> | null = null;
  const { doc, meta } = env.subject;
  let out = '';
  let last = 0;
  // JSON: whether the text written so far is inside a string (only the template's own text counts).
  let inString = false;
  for (const m of matches) {
    const start = m.index;
    const end = start + m[0].length;
    if (opts.escape === 'json') inString = endsInString(template.slice(last, start), inString);
    out += template.slice(last, start);
    last = end;
    let replacement: string;
    if (m[1] !== undefined) {
      const segments = parsePath(m[1]);
      const value = segments ? await resolvePath(segments, env) : undefined;
      // Inside a string ("Title: {{document.title}}") escaped text, outside it a JSON value.
      if (opts.escape === 'json') replacement = asJson(value, inString);
      else replacement = asText(value);
    } else if (opts.pathsOnly) {
      replacement = m[0];
    } else if (m[2] !== undefined) {
      await meta.snapshot();
      const def = meta.customFieldByName(m[2].trim());
      const v = def ? (doc.custom_fields ?? []).find((f) => f.field === def.id)?.value : undefined;
      replacement = v === null || v === undefined ? '' : String(v);
      if (opts.escape === 'json') replacement = JSON.stringify(replacement).slice(1, -1);
    } else {
      legacy ??= await templateValues(env);
      const key = m[3];
      replacement = Object.hasOwn(legacy, key) ? legacy[key] : m[0];
      if (opts.escape === 'json' && Object.hasOwn(legacy, key)) replacement = JSON.stringify(replacement).slice(1, -1);
    }
    out += replacement;
  }
  out += template.slice(last);
  return opts.keepSpace ? out : out.trim();
}

/** A template that is one `{{path}}`: its value as it is (a number, a list …); else the text. */
export async function renderValue(template: string, env: TemplateEnv): Promise<unknown> {
  const single = SINGLE.exec(template);
  if (single) {
    const segments = parsePath(single[1]);
    return segments ? await resolvePath(segments, env) : undefined;
  }
  return renderTemplate(template, env);
}

/** Templates in the given strings are filled in only when they contain `{{`. */
export async function renderNames(names: string[], env: TemplateEnv): Promise<string[]> {
  const out: string[] = [];
  for (const n of names) {
    if (!n.includes('{{')) {
      out.push(n);
      continue;
    }
    const v = await renderValue(n, env);
    // A list (e.g. tags from a code step) becomes several names.
    for (const item of Array.isArray(v) ? v : [v]) {
      const s = asText(item).trim();
      if (s) out.push(s);
    }
  }
  return out;
}
