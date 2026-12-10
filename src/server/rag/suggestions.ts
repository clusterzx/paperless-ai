/**
 * Starter questions for "Ask your archive" (GET /api/rag/suggestions, #1059), written by the AI from
 * an overview of the archive: recent titles, frequent correspondents and document types, upcoming
 * dates.
 *
 * Requests never wait for the AI: they get the stored batch (or none) at once, and the batch is
 * written in the background. One batch per set of readable libraries and language – the key is the
 * access boundary, so users who read the same libraries share a batch and nothing crosses between
 * library sets. Batches are kept in the kv table and only written again when the overview changed
 * (at most every 6 hours per key, at least every 7 days for the upcoming dates), or on request of an
 * admin.
 */
import { createHash } from 'node:crypto';
import { RAG_SUGGESTION_CATEGORIES, type RagSuggestion, type RagSuggestionCategory } from '../../shared/api.js';
import { localDay } from '../../shared/dates.js';
import type { AppConfig } from '../config/schema.js';
import type { AppContext } from '../context.js';
import { extractJsonObject } from '../ai/json.js';
import { truncateToTokens } from '../ai/tokens.js';
import { logger } from '../logger.js';
import { describeError } from '../util/http.js';
import type { LibraryFilter, RagStore } from './store.js';

const log = logger.child({ module: 'rag-suggestions' });

/** Suggestions written per batch; a request takes the first `limit` of them. */
export const BATCH_SIZE = 10;
const MAX_TEXT = 200;
/** After the index changed, wait this long for more changes before the overviews are compared. */
const DEBOUNCE_MS = 10 * 60_000;
/** A changed overview is written again at most this often per key … */
const MIN_INTERVAL_MS = 6 * 3_600_000;
/** … and an unchanged one at least this often (upcoming dates move on). */
const MAX_AGE_MS = 7 * 24 * 3_600_000;
/** Every batch is checked (SQLite only) at least this often, so the maximum age holds without requests. */
const DAILY_MS = 24 * 3_600_000;
/** A request checks its batch (SQLite only) at most this often. */
const CHECK_INTERVAL_MS = 10 * 60_000;
/** Scopes that were asked for and are kept up to date; the oldest are forgotten beyond this. */
const MAX_SCOPES = 50;
/** kv: the ids of the scopes asked for, most recent first. */
const SCOPES_KEY = 'rag_suggestions_keys';
/** kv: the batch of a scope is stored under this prefix plus the scope id. */
const BATCH_KEY_PREFIX = 'rag_suggestions:';
/** Part of the overview hash: a new prompt writes every batch again. */
const PROMPT_VERSION = 1;

interface StoredBatch {
  suggestions: RagSuggestion[];
  /** Hash of the overview the batch was written from. */
  digestHash: string;
  generatedAt: number;
}

/** `deferred`: the overview changed within the minimum interval – checked again when it has passed. */
export type RefreshResult = 'generated' | 'unchanged' | 'deferred' | 'empty' | 'skipped' | 'failed';

/**
 * Whom a batch is for: the libraries the caller may read (`null`: all) and the language. It is the
 * access boundary – a batch is only ever served to callers with exactly these libraries.
 */
export interface SuggestionScope {
  /** Sorted library ids, `null` for all documents. */
  libraries: number[] | null;
  /** Two-letter ISO 639-1 code, lower case. */
  lang: string;
}

export function suggestionScope(libraries: LibraryFilter, lang: string): SuggestionScope {
  return { libraries: libraries ? [...libraries].sort((a, b) => a - b) : null, lang: lang.toLowerCase() };
}

const DEFAULT_SCOPE = suggestionScope(null, 'en');

/** The id of a scope in the kv table ("1,2,3:de", "all:en", "none:de" for no library). */
export function scopeId(scope: SuggestionScope): string {
  return `${scope.libraries ? scope.libraries.join(',') || 'none' : 'all'}:${scope.lang}`;
}

/** The scope of a stored id (null for one that is not valid). */
export function parseScopeId(id: string): SuggestionScope | null {
  const m = /^(all|none|\d+(?:,\d+)*):([a-z]{2})$/.exec(id);
  if (!m) return null;
  const libraries = m[1] === 'all' ? null : m[1] === 'none' ? [] : m[1].split(',').map(Number);
  return suggestionScope(libraries, m[2]);
}

/** Whether the chat has suggestions (the setting, and the chat itself). */
export function suggestionsEnabled(cfg: AppConfig): boolean {
  return cfg.rag.enabled && cfg.rag.suggestions;
}

/**
 * The language of a request: `?lang=` (already validated), else the preferred language of
 * Accept-Language when it has a two-letter code, else English.
 */
export function requestLanguage(lang: string | undefined, acceptLanguage: string | undefined): string {
  if (lang) return lang.toLowerCase();
  const preferred = (acceptLanguage ?? '')
    .split(',')
    .map((part, i) => {
      const [tag, ...params] = part.trim().split(';');
      const q = Number(
        params
          .find((p) => p.trim().startsWith('q='))
          ?.trim()
          .slice(2) ?? 1,
      );
      return { tag: tag.trim().toLowerCase(), q: Number.isFinite(q) ? q : 0, i };
    })
    .filter((e) => e.tag && e.tag !== '*' && e.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i)[0];
  const code = preferred?.tag.split('-')[0];
  return code && /^[a-z]{2}$/.test(code) ? code : 'en';
}

/** Name of a two-letter language code, for the prompt ("de" → "German"). */
export function languageName(code: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    if (name && name.toLowerCase() !== code.toLowerCase()) return name;
  } catch {
    // unknown code: the code itself
  }
  return `the language with the ISO 639-1 code "${code}"`;
}

/** The suggestions of an AI answer: trimmed, cut, without duplicates, with a known category. */
export function normalizeSuggestions(raw: unknown): RagSuggestion[] {
  const list = (raw as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: RagSuggestion[] = [];
  for (const item of list) {
    const value = typeof item === 'string' ? item : (item as { text?: unknown } | null)?.text;
    if (typeof value !== 'string') continue;
    const text = value
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^(?:\d+[.)]|[-*•])\s*/, '')
      .replace(/^["'„“”«»]+|["'„“”«»]+$/g, '')
      .trim()
      .slice(0, MAX_TEXT)
      .trim();
    if (text.length < 3 || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    const category = (item as { category?: unknown } | null)?.category;
    out.push({
      text,
      category: RAG_SUGGESTION_CATEGORIES.includes(category as RagSuggestionCategory)
        ? (category as RagSuggestionCategory)
        : 'general',
    });
    if (out.length >= BATCH_SIZE) break;
  }
  return out;
}

const SCHEMA = {
  name: 'chat_suggestions',
  schema: {
    type: 'object',
    properties: {
      suggestions: {
        type: 'array',
        items: {
          type: 'object',
          properties: { text: { type: 'string' }, category: { type: 'string', enum: [...RAG_SUGGESTION_CATEGORIES] } },
          required: ['text', 'category'],
          additionalProperties: false,
        },
      },
    },
    required: ['suggestions'],
    additionalProperties: false,
  },
};

export class RagSuggestions {
  /** Scopes to write (by id), with whether to write them whatever changed. */
  private readonly pending = new Map<string, { scope: SuggestionScope; force: boolean }>();
  private worker: Promise<void> | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private daily: NodeJS.Timeout | null = null;
  /** Scopes (by id) whose changed overview waits for the minimum interval to pass. */
  private readonly deferred = new Map<string, NodeJS.Timeout>();
  /** When a request last checked a scope (by id). */
  private readonly lastCheck = new Map<string, number>();
  private stopped = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly store: RagStore,
  ) {}

  get enabled(): boolean {
    return suggestionsEnabled(this.ctx.cfg);
  }

  /**
   * The stored suggestions of a scope – at once, never waiting for the AI. A missing or outdated
   * batch is written in the background; until then the list is empty (the client shows its own
   * examples).
   */
  get(scope: SuggestionScope, limit: number): RagSuggestion[] {
    if (!this.enabled) return [];
    const id = scopeId(scope);
    this.remember(id);
    const now = Date.now();
    if (now - (this.lastCheck.get(id) ?? 0) >= CHECK_INTERVAL_MS) {
      this.lastCheck.set(id, now);
      this.enqueue(scope);
    }
    const stored = this.stored(scope);
    if (!stored || !this.store.countDocuments(scope.libraries)) return [];
    return stored.suggestions.slice(0, limit);
  }

  /** The search index changed: new scopes at once, the others once the changes have settled. */
  indexChanged(): void {
    if (!this.enabled || this.stopped) return;
    for (const scope of this.scopes()) if (!this.stored(scope)) this.enqueue(scope);
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.enqueueAll();
    }, DEBOUNCE_MS);
    this.debounce.unref();
  }

  /** The feature was switched on: write the batches that are missing or outdated. */
  switchedOn(): void {
    if (this.enabled && !this.stopped) this.enqueueAll();
  }

  /** Write every known batch again now (admin), whatever changed. Returns the number of batches. */
  regenerate(): number {
    return this.enqueueAll(true);
  }

  /** Resolves once no batch is being written (tests). */
  async idle(): Promise<void> {
    while (this.worker) await this.worker;
  }

  start(): void {
    this.stopped = false;
    if (this.daily) clearInterval(this.daily);
    this.daily = setInterval(() => {
      if (this.enabled) this.enqueueAll();
    }, DAILY_MS);
    this.daily.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = null;
    if (this.daily) clearInterval(this.daily);
    this.daily = null;
    for (const timer of this.deferred.values()) clearTimeout(timer);
    this.deferred.clear();
    this.pending.clear();
  }

  // ------------------------------------------------------------------ scopes and storage

  /** The scopes kept up to date: the default (all libraries, English) and those asked for. */
  private scopes(): SuggestionScope[] {
    const asked = (this.ctx.repos.kv.get<string[]>(SCOPES_KEY) ?? [])
      .map(parseScopeId)
      .filter((s): s is SuggestionScope => s !== null);
    const defaultId = scopeId(DEFAULT_SCOPE);
    return [DEFAULT_SCOPE, ...asked.filter((s) => scopeId(s) !== defaultId)];
  }

  private remember(id: string): void {
    const ids = this.ctx.repos.kv.get<string[]>(SCOPES_KEY) ?? [];
    if (ids[0] === id) return;
    const next = [id, ...ids.filter((k) => k !== id)];
    const defaultId = scopeId(DEFAULT_SCOPE);
    for (const dropped of next.splice(MAX_SCOPES))
      if (dropped !== defaultId) this.ctx.repos.kv.delete(BATCH_KEY_PREFIX + dropped);
    this.ctx.repos.kv.set(SCOPES_KEY, next);
  }

  private stored(scope: SuggestionScope): StoredBatch | undefined {
    const batch = this.ctx.repos.kv.get<StoredBatch>(BATCH_KEY_PREFIX + scopeId(scope));
    return Array.isArray(batch?.suggestions) ? batch : undefined;
  }

  // ------------------------------------------------------------------ generation

  private enqueue(scope: SuggestionScope, force = false): void {
    if (this.stopped) return;
    const id = scopeId(scope);
    this.pending.set(id, { scope, force: force || (this.pending.get(id)?.force ?? false) });
    this.worker ??= this.work().finally(() => (this.worker = null));
  }

  private enqueueAll(force = false): number {
    const scopes = this.scopes();
    for (const scope of scopes) this.enqueue(scope, force);
    return scopes.length;
  }

  /** One batch after the other: never a burst of AI requests. */
  private async work(): Promise<void> {
    while (this.pending.size && !this.stopped) {
      const [id, { scope, force }] = this.pending.entries().next().value!;
      this.pending.delete(id);
      await this.refresh(scope, force);
    }
  }

  /**
   * Write the batch of a scope when its overview changed (or always with `force`). The overview is
   * built from the search index alone – comparing costs no tokens.
   */
  async refresh(scope: SuggestionScope, force = false): Promise<RefreshResult> {
    if (!this.enabled) return 'skipped';
    const id = scopeId(scope);
    const overview = this.overview(scope.libraries);
    // Nothing to write about (an empty archive, or an index being built again): a stored batch stays
    // (requests do not get it while the libraries hold no documents).
    if (!overview) return 'empty';
    const digestHash = createHash('sha256').update(`${PROMPT_VERSION}\n${overview}`).digest('hex');
    const stored = this.stored(scope);
    if (stored && !force) {
      const age = Date.now() - stored.generatedAt;
      if (stored.digestHash === digestHash && age < MAX_AGE_MS) return 'unchanged';
      if (age < MIN_INTERVAL_MS) {
        this.deferTo(scope, stored.generatedAt + MIN_INTERVAL_MS);
        return 'deferred';
      }
    }
    try {
      const suggestions = await this.generate(overview, scope.lang);
      if (!suggestions.length) throw new Error('the answer held no suggestions');
      if (!this.enabled) return 'skipped';
      this.ctx.repos.kv.set(BATCH_KEY_PREFIX + id, { suggestions, digestHash, generatedAt: Date.now() } satisfies StoredBatch);
      // A check waiting for the minimum interval of the old batch is not needed any more.
      clearTimeout(this.deferred.get(id));
      this.deferred.delete(id);
      log.debug(`Chat suggestions written for ${id}`);
      return 'generated';
    } catch (err) {
      log.warn(`Chat suggestions could not be written: ${describeError(err)}`);
      return 'failed';
    }
  }

  /** Check the scope again at `at` (once – a later change does not move the time). */
  private deferTo(scope: SuggestionScope, at: number): void {
    const id = scopeId(scope);
    if (this.deferred.has(id) || this.stopped) return;
    const timer = setTimeout(
      () => {
        this.deferred.delete(id);
        this.enqueue(scope);
      },
      Math.max(0, at - Date.now()),
    );
    timer.unref();
    this.deferred.set(id, timer);
  }

  /** What the AI learns about the archive (null when the libraries hold no documents). */
  overview(libs: LibraryFilter): string | null {
    const count = this.store.countDocuments(libs);
    if (!count) return null;
    const lines = [`Documents in the archive: ${count}`];
    const correspondents = this.store.topValues('correspondent', 30, libs);
    if (correspondents.length) lines.push(`Most frequent correspondents: ${correspondents.join('; ')}`);
    const types = this.store.topValues('document_type', 30, libs);
    if (types.length) lines.push(`Most frequent document types: ${types.join('; ')}`);
    lines.push('', 'Recent documents (date | title | from | type):');
    for (const d of this.store.recentDocuments(15, libs)) {
      lines.push(`- ${[d.created ?? 'no date', d.title, d.correspondent ?? '–', d.documentType ?? '–'].join(' | ')}`);
    }
    if (this.ctx.cfg.processing.functions.events) {
      const today = new Date();
      const until = new Date(today);
      until.setDate(until.getDate() + 90);
      const events = this.ctx.repos.calendar.list({
        from: localDay(today),
        to: localDay(until),
        libraryIds: libs ?? null,
        limit: 10,
      });
      if (events.length) {
        lines.push('', 'Upcoming dates from the documents (date | what | document):');
        for (const e of events) lines.push(`- ${e.date} | ${e.title} (${e.kind}) | ${e.document_title ?? '–'}`);
      }
    }
    return truncateToTokens(lines.join('\n'), 1500).text;
  }

  private async generate(overview: string, lang: string): Promise<RagSuggestion[]> {
    const llm = this.ctx.llm();
    const system = `You write starter questions for "Ask your archive", a chat that answers questions about a personal document archive (scanned letters, invoices, contracts …) from the text of its documents. Today is ${localDay()}.
Write ${BATCH_SIZE} questions in ${languageName(lang)} that the owner of the archive described below might want to ask.
- Each question must be answerable from the documents. Use only names, document types and dates that appear in the description; never invent any.
- Mix them: questions about a correspondent ("correspondent"), about a document or a kind of document ("document"), about upcoming dates and deadlines ("calendar", only if the description lists some) and about the archive in general ("general").
- Short and natural, at most 100 characters, worded as the user would type them. No numbering, no quotation marks.
Return JSON {"suggestions": [{"text": string, "category": "correspondent" | "document" | "calendar" | "general"}]}.`;
    const res = await llm.complete(
      [
        { role: 'system', content: system },
        { role: 'user', content: `The archive:\n${overview}` },
      ],
      { jsonSchema: SCHEMA, temperature: 0.7, maxTokens: 600, timeoutMs: 120_000 },
    );
    this.ctx.recordUsage('suggestions', res);
    return normalizeSuggestions(extractJsonObject(res.text));
  }
}
