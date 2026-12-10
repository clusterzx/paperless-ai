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
import type { AppContext } from '../context.js';
import { extractJsonObject } from '../ai/json.js';
import { truncateToTokens } from '../ai/tokens.js';
import { logger } from '../logger.js';
import { describeError } from '../util/http.js';
import type { LibraryFilter, RagStore } from './store.js';

const log = logger.child({ module: 'rag-suggestions' });

/** Suggestions written per batch; a request takes the first `limit` of them. */
export const SUGGESTION_BATCH = 10;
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
/** Keys that were asked for and are kept up to date; the oldest are forgotten beyond this. */
const MAX_KEYS = 50;
const DEFAULT_KEY = 'all:en';
const KEYS_KV = 'rag_suggestions_keys';
const BATCH_KV = 'rag_suggestions:';
/** Part of the overview hash: a new prompt writes every batch again. */
const PROMPT_VERSION = 1;

interface StoredBatch {
  suggestions: RagSuggestion[];
  digestHash: string;
  generatedAt: number;
}

/** `deferred`: the overview changed within the minimum interval – checked again when it has passed. */
export type RefreshResult = 'generated' | 'unchanged' | 'deferred' | 'empty' | 'skipped' | 'failed';

/** Cache key of a set of readable libraries (`null`: all) and a language. */
export function suggestionKey(libs: LibraryFilter, lang: string): string {
  return `${libs ? [...libs].sort((a, b) => a - b).join(',') || 'none' : 'all'}:${lang}`;
}

function parseKey(key: string): { libs: number[] | null; lang: string } {
  const i = key.lastIndexOf(':');
  const libs = key.slice(0, i);
  return { libs: libs === 'all' ? null : libs === 'none' ? [] : libs.split(',').map(Number), lang: key.slice(i + 1) };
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
    if (out.length >= SUGGESTION_BATCH) break;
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
  /** Keys to write, with whether to write them whatever changed. */
  private readonly pending = new Map<string, { force: boolean }>();
  private worker: Promise<void> | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private daily: NodeJS.Timeout | null = null;
  /** Keys whose changed overview waits for the minimum interval to pass. */
  private readonly deferred = new Map<string, NodeJS.Timeout>();
  private readonly lastCheck = new Map<string, number>();
  private stopped = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly store: RagStore,
  ) {}

  get enabled(): boolean {
    return this.ctx.cfg.rag.enabled && this.ctx.cfg.rag.suggestions;
  }

  /**
   * The stored suggestions for the libraries and the language – at once, never waiting for the AI.
   * A missing or outdated batch is written in the background; until then the list is empty (the
   * client shows its own examples).
   */
  get(libs: LibraryFilter, lang: string, limit: number): RagSuggestion[] {
    if (!this.enabled) return [];
    const key = suggestionKey(libs, lang);
    this.remember(key);
    const stored = this.stored(key);
    const now = Date.now();
    if (now - (this.lastCheck.get(key) ?? 0) >= CHECK_INTERVAL_MS) {
      this.lastCheck.set(key, now);
      this.enqueue(key);
    }
    if (!stored || !this.store.countDocuments(libs)) return [];
    return stored.suggestions.slice(0, limit);
  }

  /** The search index changed: new keys at once, the others once the changes have settled. */
  indexChanged(): void {
    if (!this.enabled || this.stopped) return;
    for (const key of this.keys()) if (!this.stored(key)) this.enqueue(key);
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      for (const key of this.keys()) this.enqueue(key);
    }, DEBOUNCE_MS);
    this.debounce.unref();
  }

  /** The feature was switched on: write the batches that are missing or outdated. */
  switchedOn(): void {
    if (!this.enabled || this.stopped) return;
    for (const key of this.keys()) this.enqueue(key);
  }

  /** Write every known batch again now (admin), whatever changed. Returns the number of batches. */
  regenerate(): number {
    const keys = this.keys();
    for (const key of keys) this.enqueue(key, true);
    return keys.length;
  }

  /** Resolves once no batch is being written (tests). */
  async idle(): Promise<void> {
    while (this.worker) await this.worker;
  }

  start(): void {
    this.stopped = false;
    if (this.daily) clearInterval(this.daily);
    this.daily = setInterval(() => {
      if (this.enabled) for (const key of this.keys()) this.enqueue(key);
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

  // ------------------------------------------------------------------ keys and storage

  /** The keys kept up to date: the default (all libraries, English) and those asked for. */
  private keys(): string[] {
    const asked = this.ctx.repos.kv.get<string[]>(KEYS_KV) ?? [];
    return [DEFAULT_KEY, ...asked.filter((k) => k !== DEFAULT_KEY)];
  }

  private remember(key: string): void {
    const keys = this.ctx.repos.kv.get<string[]>(KEYS_KV) ?? [];
    if (keys[0] === key) return;
    const next = [key, ...keys.filter((k) => k !== key)];
    for (const dropped of next.splice(MAX_KEYS)) if (dropped !== DEFAULT_KEY) this.ctx.repos.kv.delete(BATCH_KV + dropped);
    this.ctx.repos.kv.set(KEYS_KV, next);
  }

  private stored(key: string): StoredBatch | undefined {
    const batch = this.ctx.repos.kv.get<StoredBatch>(BATCH_KV + key);
    return Array.isArray(batch?.suggestions) ? batch : undefined;
  }

  // ------------------------------------------------------------------ generation

  private enqueue(key: string, force = false): void {
    if (this.stopped) return;
    this.pending.set(key, { force: force || (this.pending.get(key)?.force ?? false) });
    this.worker ??= this.work().finally(() => (this.worker = null));
  }

  /** One batch after the other: never a burst of AI requests. */
  private async work(): Promise<void> {
    while (this.pending.size && !this.stopped) {
      const [key, { force }] = this.pending.entries().next().value!;
      this.pending.delete(key);
      await this.refresh(key, force);
    }
  }

  /**
   * Write the batch of a key when its overview changed (or always with `force`). The overview is
   * built from the search index alone – comparing costs no tokens.
   */
  async refresh(key: string, force = false): Promise<RefreshResult> {
    if (!this.enabled) return 'skipped';
    const { libs, lang } = parseKey(key);
    const digest = this.digest(libs);
    // Nothing to write about (an empty archive, or an index being built again): a stored batch stays
    // (requests do not get it while the libraries hold no documents).
    if (!digest) return 'empty';
    const digestHash = createHash('sha256').update(`${PROMPT_VERSION}\n${digest}`).digest('hex');
    const stored = this.stored(key);
    if (stored && !force) {
      const age = Date.now() - stored.generatedAt;
      if (stored.digestHash === digestHash && age < MAX_AGE_MS) return 'unchanged';
      if (age < MIN_INTERVAL_MS) {
        this.deferTo(key, stored.generatedAt + MIN_INTERVAL_MS);
        return 'deferred';
      }
    }
    try {
      const suggestions = await this.generate(digest, lang);
      if (!suggestions.length) throw new Error('the answer held no suggestions');
      if (!this.enabled) return 'skipped';
      this.ctx.repos.kv.set(BATCH_KV + key, { suggestions, digestHash, generatedAt: Date.now() } satisfies StoredBatch);
      // A check waiting for the minimum interval of the old batch is not needed any more.
      clearTimeout(this.deferred.get(key));
      this.deferred.delete(key);
      log.debug(`Chat suggestions written for ${key}`);
      return 'generated';
    } catch (err) {
      log.warn(`Chat suggestions could not be written: ${describeError(err)}`);
      return 'failed';
    }
  }

  /** Check the key again at `at` (once – a later change does not move the time). */
  private deferTo(key: string, at: number): void {
    if (this.deferred.has(key) || this.stopped) return;
    const timer = setTimeout(
      () => {
        this.deferred.delete(key);
        this.enqueue(key);
      },
      Math.max(0, at - Date.now()),
    );
    timer.unref();
    this.deferred.set(key, timer);
  }

  /** What the AI learns about the archive (null when the libraries hold no documents). */
  digest(libs: LibraryFilter): string | null {
    const count = this.store.countDocuments(libs);
    if (!count) return null;
    const lines = [`Documents in the archive: ${count}`];
    const correspondents = this.store.topValues('correspondent', 30, libs);
    if (correspondents.length) lines.push(`Most frequent correspondents: ${correspondents.join('; ')}`);
    const types = this.store.topValues('document_type', 30, libs);
    if (types.length) lines.push(`Most frequent document types: ${types.join('; ')}`);
    lines.push('', 'Recent documents (date | title | from | type):');
    for (const d of this.store.recentDocumentsMeta(15, libs)) {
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

  private async generate(digest: string, lang: string): Promise<RagSuggestion[]> {
    const llm = this.ctx.llm();
    const system = `You write starter questions for "Ask your archive", a chat that answers questions about a personal document archive (scanned letters, invoices, contracts …) from the text of its documents. Today is ${localDay()}.
Write ${SUGGESTION_BATCH} questions in ${languageName(lang)} that the owner of the archive described below might want to ask.
- Each question must be answerable from the documents. Use only names, document types and dates that appear in the description; never invent any.
- Mix them: questions about a correspondent ("correspondent"), about a document or a kind of document ("document"), about upcoming dates and deadlines ("calendar", only if the description lists some) and about the archive in general ("general").
- Short and natural, at most 100 characters, worded as the user would type them. No numbering, no quotation marks.
Return JSON {"suggestions": [{"text": string, "category": "correspondent" | "document" | "calendar" | "general"}]}.`;
    const res = await llm.complete(
      [
        { role: 'system', content: system },
        { role: 'user', content: `The archive:\n${digest}` },
      ],
      { jsonSchema: SCHEMA, temperature: 0.7, maxTokens: 600, timeoutMs: 120_000 },
    );
    this.ctx.recordUsage('suggestions', res);
    return normalizeSuggestions(extractJsonObject(res.text));
  }
}
