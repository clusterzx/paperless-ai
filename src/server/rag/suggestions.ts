/**
 * Starter questions for "Ask your archive" (GET /api/rag/suggestions, #1059).
 *
 * 1. Filter: the documents a user wants suggestions for – their own filters (period, document types,
 *    tags, correspondents …) within the libraries they may read.
 * 2. Read: the AI gets short excerpts of these documents (not just their titles) and the upcoming
 *    deadlines of the calendar.
 * 3. Check: it writes about 20 questions and names the source document of each. The search of the
 *    chat (not the chat model) then looks for each question; a question whose source document it does
 *    not find is dropped.
 * 4. Show: the best five at most (by the rank of the source document), at most `maxPerCorrespondent`
 *    per correspondent – fewer when fewer pass.
 *
 * Requests never wait for the AI: they get the stored questions (or none) at once, and the questions
 * are written in the background. Questions are stored per audience – the readable libraries, the
 * filters and the language – so users with the same filters and the same library access share them,
 * and nothing crosses between library sets. An audience is kept up to date while someone of it opened
 * the chat in the last 14 days, and is written again only when the documents its filters match changed,
 * at most every 6 hours, with one AI request.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  DEFAULT_RAG_SUGGESTION_FILTERS,
  RAG_SUGGESTION_CATEGORIES,
  RAG_SUGGESTION_DEADLINE_PERIODS,
  RAG_SUGGESTION_PERIODS,
  type RagSuggestion,
  type RagSuggestionCategory,
  type RagSuggestionFilters,
  type RagSuggestionPreview,
  type RagSuggestionSettings,
} from '../../shared/api.js';
import { localDay } from '../../shared/dates.js';
import type { AppConfig } from '../config/schema.js';
import type { AppContext } from '../context.js';
import { extractJsonObject } from '../ai/json.js';
import { estimateTokens, truncateToTokens } from '../ai/tokens.js';
import { logger } from '../logger.js';
import { describeError } from '../util/http.js';
import type { DocumentSelection, LibraryFilter, MatchingDocument, RagStore } from './store.js';

const log = logger.child({ module: 'rag-suggestions' });

/** Questions the AI is asked for per update. */
export const CANDIDATES = 20;
/** Questions shown at most. */
export const MAX_SHOWN = 5;
/** A question passes when the search ranks its source document among this many. */
const VERIFY_TOP = 5;
const MAX_TEXT = 200;
/** Documents (with an excerpt) the AI reads per update, and the token budget of all excerpts. */
const PROMPT_DOCUMENTS = 20;
const EXCERPT_TOKENS = 150;
const PROMPT_TOKENS = 4000;
/** Upcoming deadlines the AI reads at most. */
const PROMPT_DEADLINES = 10;
/** Matching documents that make up the fingerprint of an audience (the most recently added). */
const FINGERPRINT_DOCUMENTS = 2000;
/** After the index changed, wait this long for more changes before the audiences are checked. */
const DEBOUNCE_MS = 10 * 60_000;
/** An audience is written again at most this often. */
const MIN_INTERVAL_MS = 6 * 3_600_000;
/** Every audience is checked (SQLite only) at least this often: periods and deadlines move on. */
const DAILY_MS = 24 * 3_600_000;
/** A request checks its audience (SQLite only) at most this often. */
const CHECK_INTERVAL_MS = 10 * 60_000;
/** An audience nobody opened the chat for this long is no longer written – and forgotten. */
const ACTIVE_MS = 14 * 24 * 3_600_000;
/** When someone opened the chat is stored at most this often per audience. */
const SEEN_WRITE_MS = 3_600_000;
/** A user starts the questions of a new audience (other filters) at most this often. */
const NEW_AUDIENCE_MS = 10 * 60_000;
/** Audiences kept at most; the least recently seen are forgotten beyond this. */
const MAX_AUDIENCES = 200;
/** kv: the audiences by id. */
const AUDIENCES_KEY = 'rag_suggestions_audiences';
/** kv: the questions of an audience are stored under this prefix plus its id. */
const BATCH_KEY_PREFIX = 'rag_suggestions:';
/** kv: the filters of a user are stored under this prefix plus the user id. */
const FILTERS_KEY_PREFIX = 'rag_suggestion_filters:';
/** Part of the fingerprint: a new prompt writes every audience again. */
const PROMPT_VERSION = 2;

const nameFilter = z.object({
  mode: z.enum(['only', 'except']),
  values: z.array(z.string().trim().min(1).max(200)).max(200),
});

/** The filters of a user as the API takes them (normalised by `normalizeFilters`). */
export const filtersSchema = z.object({
  addedWithinDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.literal(365), z.null()]) satisfies z.ZodType<(typeof RAG_SUGGESTION_PERIODS)[number]>,
  documentTypes: nameFilter,
  tags: nameFilter,
  correspondents: nameFilter,
  minDocumentsPerCorrespondent: z.number().int().min(1).max(50),
  maxPerCorrespondent: z.number().int().min(1).max(MAX_SHOWN),
  deadlinesWithinDays: z.union([z.literal(0), z.literal(7), z.literal(14), z.literal(30), z.literal(90)]) satisfies z.ZodType<
    (typeof RAG_SUGGESTION_DEADLINE_PERIODS)[number]
  >,
});

/** The same filters always look the same: names without duplicates, sorted (part of the audience id). */
export function normalizeFilters(f: RagSuggestionFilters): RagSuggestionFilters {
  const names = (n: RagSuggestionFilters['tags']) => ({
    mode: n.mode,
    values: [...new Set(n.values.map((v) => v.trim()).filter(Boolean))].sort(),
  });
  return {
    addedWithinDays: f.addedWithinDays,
    documentTypes: names(f.documentTypes),
    tags: names(f.tags),
    correspondents: names(f.correspondents),
    minDocumentsPerCorrespondent: f.minDocumentsPerCorrespondent,
    maxPerCorrespondent: f.maxPerCorrespondent,
    deadlinesWithinDays: f.deadlinesWithinDays,
  };
}

/** Whom stored questions are for. The access boundary: they are only served to exactly this audience. */
export interface Audience {
  /** Sorted library ids, `null` for all documents. */
  libraries: number[] | null;
  filters: RagSuggestionFilters;
  /** Two-letter ISO 639-1 code, lower case. */
  lang: string;
}

interface StoredAudience extends Audience {
  /** When someone of the audience last opened the chat. */
  seenAt: number;
}

export function audience(libraries: LibraryFilter, filters: RagSuggestionFilters, lang: string): Audience {
  return { libraries: libraries ? [...libraries].sort((a, b) => a - b) : null, filters: normalizeFilters(filters), lang: lang.toLowerCase() };
}

/** The id of an audience: a hash of libraries, filters and language. */
export function audienceId(a: Audience): string {
  return createHash('sha256').update(JSON.stringify([a.libraries, a.filters, a.lang])).digest('hex').slice(0, 20);
}

interface StoredBatch {
  suggestions: RagSuggestion[];
  /** Fingerprint of the documents the questions were written from. */
  fingerprint: string;
  generatedAt: number;
}

/** `deferred`: the documents changed within the minimum interval – checked again when it has passed. */
export type RefreshResult = 'generated' | 'unchanged' | 'deferred' | 'empty' | 'skipped' | 'failed';

/** Looks for a question like the chat does; the ids of the documents found, best first. */
export type SuggestionSearch = (question: string, libraries: number[] | null, limit: number) => Promise<number[]>;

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

/** A question of the AI before it is checked. */
export interface Candidate {
  text: string;
  category: RagSuggestionCategory;
  documentId: number;
}

/**
 * The questions of an AI answer: trimmed, cut, without duplicates, with a known category and a source
 * document the AI was shown (others are dropped).
 */
export function normalizeCandidates(raw: unknown, documentIds: ReadonlySet<number>): Candidate[] {
  const list = (raw as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const item of list) {
    const entry = item as { text?: unknown; category?: unknown; documentId?: unknown } | null;
    if (typeof entry?.text !== 'string') continue;
    const documentId = Number(entry.documentId);
    if (!documentIds.has(documentId)) continue;
    const text = entry.text
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^(?:\d+[.)]|[-*•])\s*/, '')
      .replace(/^["'„“”«»]+|["'„“”«»]+$/g, '')
      .trim()
      .slice(0, MAX_TEXT)
      .trim();
    if (text.length < 3 || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push({
      text,
      category: RAG_SUGGESTION_CATEGORIES.includes(entry.category as RagSuggestionCategory) ? (entry.category as RagSuggestionCategory) : 'general',
      documentId,
    });
    if (out.length >= CANDIDATES + 5) break;
  }
  return out;
}

/**
 * The questions to show from those that passed the check (each with the rank the search gave its
 * source document): best rank first, one per document, at most `maxPerCorrespondent` per
 * correspondent, at most `MAX_SHOWN`.
 */
export function pickSuggestions(
  passed: { candidate: Candidate; rank: number }[],
  correspondentOf: (documentId: number) => string | null,
  maxPerCorrespondent: number,
): Candidate[] {
  const perCorrespondent = new Map<string, number>();
  const documents = new Set<number>();
  const out: Candidate[] = [];
  for (const { candidate } of passed.map((p, i) => ({ ...p, i })).sort((a, b) => a.rank - b.rank || a.i - b.i)) {
    if (documents.has(candidate.documentId)) continue;
    const correspondent = correspondentOf(candidate.documentId);
    if (correspondent !== null && (perCorrespondent.get(correspondent) ?? 0) >= maxPerCorrespondent) continue;
    documents.add(candidate.documentId);
    if (correspondent !== null) perCorrespondent.set(correspondent, (perCorrespondent.get(correspondent) ?? 0) + 1);
    out.push(candidate);
    if (out.length >= MAX_SHOWN) break;
  }
  return out;
}

/** Up to `limit` documents, taking the newest of each correspondent in turn (no correspondent dominates). */
export function spreadByCorrespondent<T extends { correspondent: string | null }>(docs: T[], limit: number): T[] {
  const groups = new Map<string, T[]>();
  docs.forEach((d, i) => {
    const key = d.correspondent ?? `\u0000${i}`;
    const group = groups.get(key);
    if (group) group.push(d);
    else groups.set(key, [d]);
  });
  const out: T[] = [];
  for (let round = 0; out.length < limit; round++) {
    let any = false;
    for (const group of groups.values()) {
      if (group[round] === undefined) continue;
      any = true;
      out.push(group[round]);
      if (out.length >= limit) break;
    }
    if (!any) break;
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
          properties: {
            text: { type: 'string' },
            category: { type: 'string', enum: [...RAG_SUGGESTION_CATEGORIES] },
            documentId: { type: 'integer' },
          },
          required: ['text', 'category', 'documentId'],
          additionalProperties: false,
        },
      },
    },
    required: ['suggestions'],
    additionalProperties: false,
  },
};

interface Deadline {
  date: string;
  title: string;
  kind: string;
  documentId: number;
}

/** What the questions of an audience are written from. */
interface Material {
  /** The documents the AI reads, with an excerpt. */
  documents: (MatchingDocument & { excerpt: string })[];
  deadlines: Deadline[];
  /** Changes when the matching documents or the deadlines change. */
  fingerprint: string;
}

export class RagSuggestions {
  /** Audiences to write (by id), with whether to write them whatever changed. */
  private readonly pending = new Map<string, boolean>();
  private worker: Promise<void> | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private daily: NodeJS.Timeout | null = null;
  /** Audiences (by id) whose changed documents wait for the minimum interval to pass. */
  private readonly deferred = new Map<string, NodeJS.Timeout>();
  /** When a request last checked an audience (by id). */
  private readonly lastCheck = new Map<string, number>();
  /** When a user last started the questions of a new audience. */
  private readonly lastNewAudience = new Map<number, number>();
  private stopped = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly store: RagStore,
    private readonly search: SuggestionSearch,
  ) {}

  get enabled(): boolean {
    return suggestionsEnabled(this.ctx.cfg);
  }

  // ------------------------------------------------------------------ filters

  /** The filters of a user (the defaults for callers without an account and users who set none). */
  filtersOf(userId: number | null): RagSuggestionFilters {
    if (userId === null) return DEFAULT_RAG_SUGGESTION_FILTERS;
    const parsed = filtersSchema.safeParse(this.ctx.repos.kv.get(FILTERS_KEY_PREFIX + userId));
    return parsed.success ? normalizeFilters(parsed.data) : DEFAULT_RAG_SUGGESTION_FILTERS;
  }

  saveFilters(userId: number, filters: RagSuggestionFilters): RagSuggestionFilters {
    const next = normalizeFilters(filters);
    this.ctx.repos.kv.set(FILTERS_KEY_PREFIX + userId, next);
    return next;
  }

  /** The filters of a user and the names they can choose from (the readable libraries). */
  settings(userId: number | null, libs: LibraryFilter): RagSuggestionSettings {
    return {
      filters: this.filtersOf(userId),
      options: {
        documentTypes: [...this.store.distinctValues('document_type', libs)].sort((a, b) => a.localeCompare(b)),
        tags: this.store.distinctTags(libs),
        correspondents: [...this.store.distinctValues('correspondent', libs)].sort((a, b) => a.localeCompare(b)),
      },
      calendar: this.ctx.cfg.processing.functions.events,
    };
  }

  /** What filters match – from the index and the calendar alone, no tokens. */
  preview(libs: LibraryFilter, filters: RagSuggestionFilters): RagSuggestionPreview {
    const a = audience(libs, filters, 'en');
    return { documents: this.store.countMatching(this.selection(a)), deadlines: this.deadlines(a).length };
  }

  // ------------------------------------------------------------------ requests

  /**
   * The stored questions of the caller – at once, never waiting for the AI. Missing or outdated ones
   * are written in the background; until then the list is empty (the client shows its own examples).
   */
  get(caller: { userId: number | null; libraries: LibraryFilter; lang: string }, limit: number): RagSuggestion[] {
    if (!this.enabled) return [];
    const a = audience(caller.libraries, this.filtersOf(caller.userId), caller.lang);
    const id = audienceId(a);
    this.remember(id, a);
    const stored = this.stored(id);
    const now = Date.now();
    if (now - (this.lastCheck.get(id) ?? 0) >= CHECK_INTERVAL_MS) {
      this.lastCheck.set(id, now);
      if (stored || caller.userId === null) this.enqueue(id);
      else {
        // New filters: one new audience per user at a time, not one AI request per click.
        const last = this.lastNewAudience.get(caller.userId) ?? 0;
        if (now - last < NEW_AUDIENCE_MS) this.deferTo(id, last + NEW_AUDIENCE_MS);
        else {
          this.lastNewAudience.set(caller.userId, now);
          this.enqueue(id);
        }
      }
    }
    if (!stored?.suggestions.length) return [];
    // Only questions whose document is still there and readable.
    const present = this.store.existingDocuments(
      stored.suggestions.map((s) => s.source?.documentId ?? -1),
      a.libraries,
    );
    return stored.suggestions.filter((s) => s.source && present.has(s.source.documentId)).slice(0, limit);
  }

  /** The search index changed: new audiences at once, the others once the changes have settled. */
  indexChanged(): void {
    if (!this.enabled || this.stopped) return;
    for (const id of this.activeIds()) if (!this.stored(id)) this.enqueue(id);
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.enqueueAll();
    }, DEBOUNCE_MS);
    this.debounce.unref();
  }

  /** The feature was switched on: write the questions that are missing or outdated. */
  switchedOn(): void {
    if (this.enabled && !this.stopped) this.enqueueAll();
  }

  /** Write the questions of every active audience again now (admin), whatever changed. Returns their number. */
  regenerate(): number {
    return this.enqueueAll(true);
  }

  /** Resolves once nothing is being written (tests). */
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

  // ------------------------------------------------------------------ audiences and storage

  private audiences(): Record<string, StoredAudience> {
    return this.ctx.repos.kv.get<Record<string, StoredAudience>>(AUDIENCES_KEY) ?? {};
  }

  /** The ids of the audiences someone opened the chat for in the last 14 days. */
  private activeIds(): string[] {
    const since = Date.now() - ACTIVE_MS;
    return Object.entries(this.audiences())
      .filter(([, a]) => a.seenAt >= since)
      .map(([id]) => id);
  }

  /** Someone of the audience opened the chat; audiences inactive for 14 days are forgotten. */
  private remember(id: string, a: Audience): void {
    const all = this.audiences();
    const now = Date.now();
    if (all[id] && now - all[id].seenAt < SEEN_WRITE_MS) return;
    all[id] = { ...a, seenAt: now };
    const kept = Object.entries(all)
      .filter(([, x]) => x.seenAt >= now - ACTIVE_MS)
      .sort((x, y) => y[1].seenAt - x[1].seenAt)
      .slice(0, MAX_AUDIENCES);
    const keep = new Set(kept.map(([k]) => k));
    for (const k of Object.keys(all)) if (!keep.has(k)) this.ctx.repos.kv.delete(BATCH_KEY_PREFIX + k);
    this.ctx.repos.kv.set(AUDIENCES_KEY, Object.fromEntries(kept));
  }

  private stored(id: string): StoredBatch | undefined {
    const batch = this.ctx.repos.kv.get<StoredBatch>(BATCH_KEY_PREFIX + id);
    return Array.isArray(batch?.suggestions) ? batch : undefined;
  }

  // ------------------------------------------------------------------ generation

  private enqueue(id: string, force = false): void {
    if (this.stopped) return;
    this.pending.set(id, force || (this.pending.get(id) ?? false));
    this.worker ??= this.work().finally(() => (this.worker = null));
  }

  private enqueueAll(force = false): number {
    const ids = this.activeIds();
    for (const id of ids) this.enqueue(id, force);
    return ids.length;
  }

  /** One audience after the other: never a burst of AI requests. */
  private async work(): Promise<void> {
    while (this.pending.size && !this.stopped) {
      const [id, force] = this.pending.entries().next().value!;
      this.pending.delete(id);
      await this.refresh(id, force);
    }
  }

  /**
   * Write the questions of an audience when the documents its filters match changed (or always with
   * `force`). Comparing costs no tokens: the fingerprint comes from the index and the calendar.
   */
  async refresh(id: string, force = false): Promise<RefreshResult> {
    if (!this.enabled) return 'skipped';
    const a = this.audiences()[id];
    if (!a) return 'skipped';
    const material = this.material(a);
    // Nothing to write about (no matching document, or an index being built again): stored questions
    // stay – a request only gets those whose document is still there.
    if (!material) return 'empty';
    const stored = this.stored(id);
    if (stored && !force) {
      if (stored.fingerprint === material.fingerprint) return 'unchanged';
      if (Date.now() - stored.generatedAt < MIN_INTERVAL_MS) {
        this.deferTo(id, stored.generatedAt + MIN_INTERVAL_MS);
        return 'deferred';
      }
    }
    try {
      const suggestions = await this.generate(a, material);
      if (!this.enabled) return 'skipped';
      // Also when none passed: written again only when the documents change.
      this.ctx.repos.kv.set(BATCH_KEY_PREFIX + id, { suggestions, fingerprint: material.fingerprint, generatedAt: Date.now() } satisfies StoredBatch);
      clearTimeout(this.deferred.get(id));
      this.deferred.delete(id);
      log.debug(`Chat suggestions written for audience ${id}: ${suggestions.length} passed the check`);
      return 'generated';
    } catch (err) {
      log.warn(`Chat suggestions could not be written: ${describeError(err)}`);
      return 'failed';
    }
  }

  /** Check the audience again at `at` (once – a later change does not move the time). */
  private deferTo(id: string, at: number): void {
    if (this.deferred.has(id) || this.stopped) return;
    const timer = setTimeout(
      () => {
        this.deferred.delete(id);
        this.enqueue(id);
      },
      Math.max(0, at - Date.now()),
    );
    timer.unref();
    this.deferred.set(id, timer);
  }

  private selection(a: Audience): DocumentSelection {
    const f = a.filters;
    let addedFrom: string | null = null;
    if (f.addedWithinDays !== null) {
      const from = new Date();
      from.setDate(from.getDate() - f.addedWithinDays);
      addedFrom = localDay(from);
    }
    return {
      libs: a.libraries,
      addedFrom,
      documentTypes: f.documentTypes,
      tags: f.tags,
      correspondents: f.correspondents,
      minPerCorrespondent: f.minDocumentsPerCorrespondent,
    };
  }

  /** Upcoming deadlines of documents the filters match – their own period instead of "added within". */
  private deadlines(a: Audience): Deadline[] {
    const days = a.filters.deadlinesWithinDays;
    if (!days || !this.ctx.cfg.processing.functions.events) return [];
    const today = new Date();
    const until = new Date(today);
    until.setDate(until.getDate() + days);
    const events = this.ctx.repos.calendar.list({ from: localDay(today), to: localDay(until), libraryIds: a.libraries, limit: 200 });
    if (!events.length) return [];
    const allowed = new Set(
      this.store.matchingDocuments({ ...this.selection(a), addedFrom: null, ids: [...new Set(events.map((e) => e.document_id))] }).map((d) => d.id),
    );
    return events
      .filter((e) => allowed.has(e.document_id))
      .slice(0, PROMPT_DEADLINES)
      .map((e) => ({ date: e.date, title: e.title, kind: e.kind, documentId: e.document_id }));
  }

  /** What the AI reads for an audience (null when its filters match nothing). */
  private material(a: Audience): Material | null {
    const selection = this.selection(a);
    const matching = this.store.matchingDocuments(selection, FINGERPRINT_DOCUMENTS);
    const deadlines = this.deadlines(a);
    if (!matching.length && !deadlines.length) return null;
    const fingerprint = createHash('sha256')
      .update(`${PROMPT_VERSION}\n${matching.map((d) => `${d.id}:${d.contentHash}`).join(',')}\n${deadlines.map((d) => `${d.documentId}:${d.date}:${d.title}`).join(',')}`)
      .digest('hex');
    // The documents of the deadlines are read in any case, the others spread over the correspondents.
    const deadlineDocs = this.store.matchingDocuments({ ...selection, addedFrom: null, ids: [...new Set(deadlines.map((d) => d.documentId))] });
    const chosen = new Map<number, MatchingDocument>();
    for (const d of [...deadlineDocs, ...spreadByCorrespondent(matching.slice(0, 500), PROMPT_DOCUMENTS)]) {
      if (chosen.size >= PROMPT_DOCUMENTS + PROMPT_DEADLINES) break;
      chosen.set(d.id, d);
    }
    let budget = PROMPT_TOKENS;
    const documents: Material['documents'] = [];
    for (const d of chosen.values()) {
      const text = this.store
        .documentChunks(d.id)
        .slice(0, 2)
        .map((c) => c.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const excerpt = truncateToTokens(text, EXCERPT_TOKENS).text;
      budget -= estimateTokens(excerpt) + 30;
      if (budget < 0 && documents.length) break;
      documents.push({ ...d, excerpt });
    }
    return { documents, deadlines: deadlines.filter((e) => documents.some((d) => d.id === e.documentId)), fingerprint };
  }

  /** One AI request, then the check by the search. */
  private async generate(a: Audience, material: Material): Promise<RagSuggestion[]> {
    const llm = this.ctx.llm();
    const system = `You write starter questions for "Ask your archive", a chat that answers questions about a personal document archive (letters, invoices, contracts …) from the text of its documents. Today is ${localDay()}.
Below are excerpts of documents of the archive, each with its id${material.deadlines.length ? ', and upcoming deadlines found in them' : ''}. Write ${CANDIDATES} questions in ${languageName(a.lang)} that the owner of the archive might want to ask and that one of these documents answers.
- Name the id of that document as "documentId". Use only names, amounts and dates that appear in its excerpt; never invent any.
- Specific, not generic: ask about an amount, a reason, a condition or a deadline in the document (e.g. "Why do I have to pay €180 more for heating?"), not "Summarize my latest bill". Include a word that identifies the document (the sender or the subject).
- Spread the questions over many documents. Category: "correspondent" for a question about a sender, "document" for one about the content of a document, "calendar" for an upcoming deadline, "general" otherwise.
- Short and natural, at most 100 characters, worded as the user would type them. No numbering, no quotation marks.
Return JSON {"suggestions": [{"text": string, "category": "correspondent" | "document" | "calendar" | "general", "documentId": number}]}.`;
    const lines = ['Documents (id | added | title | from | type), each with an excerpt:'];
    for (const d of material.documents) {
      lines.push(`[${d.id}] ${[d.added ?? 'no date', d.title, d.correspondent ?? '–', d.documentType ?? '–'].join(' | ')}`, `"${d.excerpt}"`, '');
    }
    if (material.deadlines.length) {
      lines.push('Upcoming deadlines (date | what | document id):');
      for (const e of material.deadlines) lines.push(`- ${e.date} | ${e.title} (${e.kind}) | [${e.documentId}]`);
    }
    const res = await llm.complete(
      [
        { role: 'system', content: system },
        { role: 'user', content: lines.join('\n') },
      ],
      { jsonSchema: SCHEMA, temperature: 0.7, maxTokens: 2000, timeoutMs: 180_000 },
    );
    this.ctx.recordUsage('suggestions', res);
    const docs = new Map(material.documents.map((d) => [d.id, d]));
    const candidates = normalizeCandidates(extractJsonObject(res.text), new Set(docs.keys()));
    if (!candidates.length) throw new Error('the answer held no questions about the documents');

    // The check: does the search of the chat find the source document for the question?
    const passed: { candidate: Candidate; rank: number }[] = [];
    let errors = 0;
    for (const candidate of candidates) {
      if (this.stopped) break;
      try {
        const rank = (await this.search(candidate.text, a.libraries, VERIFY_TOP)).indexOf(candidate.documentId);
        if (rank >= 0) passed.push({ candidate, rank });
      } catch (err) {
        errors++;
        log.debug(`Checking a suggested question failed: ${describeError(err)}`);
      }
    }
    if (errors === candidates.length) throw new Error('the search could not check the questions');
    return pickSuggestions(passed, (id) => docs.get(id)?.correspondent ?? null, a.filters.maxPerCorrespondent).map((c) => {
      const d = docs.get(c.documentId)!;
      return { text: c.text, category: c.category, source: { documentId: d.id, title: d.title, correspondent: d.correspondent } };
    });
  }
}
