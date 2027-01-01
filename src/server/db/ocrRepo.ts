import { createHash } from 'node:crypto';
import type { Db } from './database.js';
import { inLibraries } from './scoped.js';
import { OCR_SORT_ORDER } from '../../shared/api.js';
import type { OcrFilter, OcrListFilters, OcrResultFilter, OcrResultInfo, OcrSort, TextQuality, TextQualityLevel } from '../../shared/api.js';

export interface OcrAssessment {
  id: number;
  title: string;
  modified: string | null;
  created: string | null;
  pages: number | null;
  quality: TextQuality;
  /** Metadata for the filters of the OCR page (#1124); left out: the stored values stay. */
  correspondent?: number | null;
  documentType?: number | null;
  tags?: number[];
}

/** Correspondent, document type and tags of a document, as the archive has them. */
export interface OcrDocumentMeta {
  id: number;
  correspondent: number | null;
  documentType: number | null;
  tags: number[];
}

export interface OcrResultRow {
  document_id: number;
  status: 'done' | 'failed';
  text: string | null;
  previous_text: string | null;
  chars: number | null;
  pages: number | null;
  total_pages: number | null;
  mean_score: number | null;
  provider: string | null;
  /** PaddleOCR model ("PP-OCRv6 small") or the vision model; null for results read before it was stored. */
  model: string | null;
  duration_ms: number | null;
  source_modified: string | null;
  written_modified: string | null;
  written_back: number;
  error: string | null;
  attempts: number;
  created_at: number;
  reverted_at: number | null;
  score_before: number | null;
  score_after: number | null;
  kept_original: number;
  /** Searchable PDF: 'archive' (built-in archive), 'version' (Paperless-ngx), 'failed'; null: none. */
  pdf: 'archive' | 'version' | 'failed' | null;
  /** archive: SHA-256 of the PDF; version: the Paperless-ngx task; failed: the error. */
  pdf_ref: string | null;
}

interface AssessmentRow {
  id: number;
  title: string;
  modified: string | null;
  created: string | null;
  pages: number | null;
  chars: number;
  score: number;
  level: TextQualityLevel;
  reasons: string;
  correspondent: number | null;
  document_type: number | null;
  tags: string;
}

export interface NewOcrResult {
  text: string;
  chars: number;
  pages: number;
  totalPages: number;
  meanScore: number | null;
  provider: string;
  model: string | null;
  durationMs: number;
  sourceModified: string | null;
  /** Text-quality scores of the Paperless text before the OCR and of the OCR text. */
  scoreBefore: number;
  scoreAfter: number;
  /** The OCR text did not score better – Paperless keeps its text. */
  keptOriginal: boolean;
}

export interface OcrListQuery extends OcrListFilters {
  filter?: OcrFilter;
  search?: string;
  page?: number;
  pageSize?: number;
  sort?: OcrSort;
  order?: 'asc' | 'desc';
  /** Built-in archive: only documents of these libraries (null = all). */
  libraryIds?: number[] | null;
}

/** What came of the OCR (#1124). */
const RESULTS: Record<OcrResultFilter, string> = {
  replaced: `r.status = 'done' AND r.reverted_at IS NULL AND r.kept_original = 0`,
  kept: `r.status = 'done' AND r.reverted_at IS NULL AND r.kept_original = 1`,
  failed: `r.status = 'failed'`,
  reverted: `r.status = 'done' AND r.reverted_at IS NOT NULL`,
  none: `r.document_id IS NULL`,
};

/** Sort keys; documents without the value (no OCR yet …) come last in both orders. */
const SORTS: Record<OcrSort, string> = {
  score: 'd.score',
  id: 'd.id',
  title: 'd.title COLLATE NOCASE',
  created: 'd.created',
  pages: 'd.pages',
  ocr: 'r.created_at',
  improvement: `CASE WHEN r.status = 'done' THEN r.score_after - r.score_before END`,
  confidence: `CASE WHEN r.status = 'done' THEN r.mean_score END`,
  chars: `CASE WHEN r.status = 'done' THEN r.chars END`,
  duration: `CASE WHEN r.status = 'done' THEN r.duration_ms END`,
};

/** Ids from "1,2,3" (anything else is left out). */
function idList(value: string | undefined): number[] {
  return (value ?? '')
    .split(',')
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Any filter of the list set (not the tab and the search). */
export function hasOcrFilters(q: OcrListFilters): boolean {
  return Boolean(
    q.result ||
      q.confidenceBelow !== undefined ||
      q.scoreMin !== undefined ||
      q.scoreMax !== undefined ||
      q.provider ||
      q.model ||
      q.pdf ||
      idList(q.correspondent).length ||
      idList(q.documentType).length ||
      idList(q.tag).length,
  );
}

const FILTERS: Record<OcrFilter, string> = {
  all: '1 = 1',
  needs: `d.level IN ('missing', 'poor') AND (r.status IS NULL OR r.status = 'failed' OR r.reverted_at IS NOT NULL)`,
  missing: `d.level = 'missing'`,
  poor: `d.level = 'poor'`,
  fair: `d.level = 'fair'`,
  good: `d.level = 'good'`,
  done: `r.status = 'done' AND r.reverted_at IS NULL`,
  failed: `r.status = 'failed'`,
};

/** Key of a text that does not change when white space does (Paperless-ngx may tidy it). */
function textKey(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('hex');
}

export function resultInfo(r: OcrResultRow | undefined | null): OcrResultInfo | null {
  if (!r) return null;
  return {
    status: r.status,
    at: r.created_at,
    chars: r.chars,
    meanScore: r.mean_score,
    pages: r.pages,
    totalPages: r.total_pages,
    provider: r.provider,
    model: r.model ?? null,
    durationMs: r.duration_ms,
    writtenBack: Boolean(r.written_back),
    revertedAt: r.reverted_at,
    error: r.error,
    scoreBefore: r.score_before,
    scoreAfter: r.score_after,
    keptOriginal: Boolean(r.kept_original),
    pdf: r.pdf === 'archive' || r.pdf === 'version' ? r.pdf : null,
    pdfError: r.pdf === 'failed' ? r.pdf_ref : null,
  };
}

function toAssessment(row: AssessmentRow): OcrAssessment {
  let reasons: string[] = [];
  try {
    reasons = JSON.parse(row.reasons) as string[];
  } catch {
    /* keep empty */
  }
  return {
    id: row.id,
    title: row.title,
    modified: row.modified,
    created: row.created,
    pages: row.pages,
    quality: { score: row.score, level: row.level, reasons, chars: row.chars, words: 0 },
    correspondent: row.correspondent ?? null,
    documentType: row.document_type ?? null,
    tags: parseIds(row.tags),
  };
}

function parseIds(json: string | null | undefined): number[] {
  try {
    const v = JSON.parse(json ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : [];
  } catch {
    return [];
  }
}

export class OcrRepo {
  constructor(private readonly db: Db) {}

  // ------------------------------------------------------------ assessments

  /** Paperless "modified" of every assessed document. */
  assessedVersions(): Map<number, string | null> {
    const rows = this.db.prepare('SELECT id, modified FROM ocr_documents').all() as { id: number; modified: string | null }[];
    return new Map(rows.map((r) => [r.id, r.modified]));
  }

  saveAssessments(items: OcrAssessment[]): void {
    const stmt = this.db.prepare(
      `INSERT INTO ocr_documents (id, title, modified, created, pages, chars, score, level, reasons, assessed_at, correspondent, document_type, tags)
       VALUES (@id, @title, @modified, @created, @pages, @chars, @score, @level, @reasons, @now, @correspondent, @documentType, COALESCE(@tags, '[]'))
       ON CONFLICT(id) DO UPDATE SET title = excluded.title, modified = excluded.modified, created = excluded.created,
         pages = excluded.pages, chars = excluded.chars, score = excluded.score, level = excluded.level,
         reasons = excluded.reasons, assessed_at = excluded.assessed_at,
         correspondent = CASE WHEN @hasMeta THEN excluded.correspondent ELSE ocr_documents.correspondent END,
         document_type = CASE WHEN @hasMeta THEN excluded.document_type ELSE ocr_documents.document_type END,
         tags = CASE WHEN @hasMeta THEN excluded.tags ELSE ocr_documents.tags END`,
    );
    const now = Date.now();
    this.db.transaction(() => {
      for (const a of items) {
        const hasMeta = a.tags !== undefined;
        stmt.run({
          id: a.id,
          title: a.title,
          modified: a.modified,
          created: a.created,
          pages: a.pages,
          chars: a.quality.chars,
          score: a.quality.score,
          level: a.quality.level,
          reasons: JSON.stringify(a.quality.reasons),
          now,
          hasMeta: hasMeta ? 1 : 0,
          correspondent: a.correspondent ?? null,
          documentType: a.documentType ?? null,
          tags: hasMeta ? JSON.stringify(a.tags) : null,
        });
      }
    })();
  }

  /** New correspondent, type or tags of assessed documents (others are left alone). */
  updateMeta(items: OcrDocumentMeta[]): void {
    const stmt = this.db.prepare('UPDATE ocr_documents SET correspondent = ?, document_type = ?, tags = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const m of items) stmt.run(m.correspondent, m.documentType, JSON.stringify(m.tags), m.id);
    })();
  }

  assessment(id: number): OcrAssessment | undefined {
    const row = this.db.prepare('SELECT * FROM ocr_documents WHERE id = ?').get(id) as AssessmentRow | undefined;
    return row ? toAssessment(row) : undefined;
  }

  /** Forget documents that no longer exist in Paperless. */
  removeMissing(existing: Set<number>): number {
    const ids = (this.db.prepare('SELECT id FROM ocr_documents').all() as { id: number }[]).map((r) => r.id).filter((id) => !existing.has(id));
    const del = this.db.prepare('DELETE FROM ocr_documents WHERE id = ?');
    const delResult = this.db.prepare('DELETE FROM ocr_results WHERE document_id = ?');
    const delPages = this.db.prepare('DELETE FROM ocr_page_texts WHERE document_id = ?');
    this.db.transaction(() => {
      for (const id of ids) {
        del.run(id);
        delResult.run(id);
        delPages.run(id);
      }
    })();
    return ids.length;
  }

  /** Documents per tab; with `filters` only those that match them (#1124). */
  counts(libs?: number[] | null, filters: OcrListFilters = {}): Record<OcrFilter, number> {
    const out = {} as Record<OcrFilter, number>;
    const { where, params } = this.conditions({ ...filters, libraryIds: libs });
    for (const [key, tab] of Object.entries(FILTERS) as [OcrFilter, string][]) {
      out[key] = (
        this.db
          .prepare(`SELECT COUNT(*) AS c FROM ocr_documents d LEFT JOIN ocr_results r ON r.document_id = d.id WHERE (${tab}) AND ${where.join(' AND ')}`)
          .get(params) as { c: number }
      ).c;
    }
    return out;
  }

  /**
   * The conditions of a list query: library scope, search and filters (#1124), and the tab when
   * `withTab` is set. Named parameters only.
   */
  private conditions(q: OcrListQuery, withTab = false): { where: string[]; params: Record<string, unknown> } {
    const where = ['1 = 1'];
    const params: Record<string, unknown> = {};
    if (withTab) where.push(`(${FILTERS[q.filter ?? 'all']})`);
    if (q.libraryIds) {
      where.push(inLibraries('d.id', '@libs'));
      params.libs = JSON.stringify(q.libraryIds);
    }
    if (q.search?.trim()) {
      const s = q.search.trim();
      params.search = `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      if (/^\d+$/.test(s)) {
        params.id = Number(s);
        where.push(`(d.id = @id OR d.title LIKE @search ESCAPE '\\')`);
      } else where.push(`d.title LIKE @search ESCAPE '\\'`);
    }
    if (q.result) where.push(`(${RESULTS[q.result]})`);
    if (q.confidenceBelow !== undefined) {
      where.push(`(r.status = 'done' AND r.mean_score IS NOT NULL AND r.mean_score < @confidence)`);
      params.confidence = q.confidenceBelow / 100;
    }
    if (q.scoreMin !== undefined) {
      where.push('d.score >= @scoreMin');
      params.scoreMin = q.scoreMin;
    }
    if (q.scoreMax !== undefined) {
      where.push('d.score <= @scoreMax');
      params.scoreMax = q.scoreMax;
    }
    if (q.provider) {
      where.push('r.provider = @provider COLLATE NOCASE');
      params.provider = q.provider;
    }
    if (q.model) {
      where.push('r.model = @model');
      params.model = q.model;
    }
    if (q.pdf === 'yes') where.push(`(r.reverted_at IS NULL AND r.pdf IN ('archive', 'version'))`);
    if (q.pdf === 'no') where.push(`(r.status = 'done' AND r.reverted_at IS NULL AND (r.pdf IS NULL OR r.pdf = 'failed'))`);
    const ids = (key: 'correspondent' | 'documentType' | 'tag') => {
      const list = idList(q[key]);
      if (list.length) params[key] = JSON.stringify(list);
      return list.length > 0;
    };
    if (ids('correspondent')) where.push('d.correspondent IN (SELECT value FROM json_each(@correspondent))');
    if (ids('documentType')) where.push('d.document_type IN (SELECT value FROM json_each(@documentType))');
    if (ids('tag')) where.push('EXISTS (SELECT 1 FROM json_each(d.tags) t WHERE t.value IN (SELECT value FROM json_each(@tag)))');
    return { where, params };
  }

  /** The values the filters can offer, within the library scope (#1124). */
  facets(libs?: number[] | null): {
    correspondents: { id: number; count: number }[];
    documentTypes: { id: number; count: number }[];
    tags: { id: number; count: number }[];
    providers: string[];
    models: string[];
  } {
    const scoped = libs ? ` AND ${inLibraries('d.id', '@libs')}` : '';
    const params = libs ? { libs: JSON.stringify(libs) } : {};
    const grouped = (column: string) =>
      this.db
        .prepare(`SELECT ${column} AS id, COUNT(*) AS count FROM ocr_documents d WHERE ${column} IS NOT NULL${scoped} GROUP BY ${column} ORDER BY count DESC`)
        .all(params) as { id: number; count: number }[];
    const distinct = (column: string) =>
      (
        this.db
          .prepare(
            `SELECT DISTINCT r.${column} AS v FROM ocr_results r JOIN ocr_documents d ON d.id = r.document_id WHERE r.${column} IS NOT NULL AND r.${column} != ''${scoped} ORDER BY v`,
          )
          .all(params) as { v: string }[]
      ).map((r) => r.v);
    return {
      correspondents: grouped('d.correspondent'),
      documentTypes: grouped('d.document_type'),
      tags: this.db
        .prepare(`SELECT t.value AS id, COUNT(*) AS count FROM ocr_documents d, json_each(d.tags) t WHERE 1 = 1${scoped} GROUP BY t.value ORDER BY count DESC`)
        .all(params) as { id: number; count: number }[],
      providers: distinct('provider'),
      models: distinct('model'),
    };
  }

  list(q: OcrListQuery): { items: (OcrAssessment & { result: OcrResultRow | null })[]; total: number; page: number; pageSize: number } {
    const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 500);
    const page = Math.max(q.page ?? 1, 1);
    const { where, params } = this.conditions(q, true);
    const sort = q.sort ?? 'score';
    const sortCol = SORTS[sort];
    const order = (q.order ?? OCR_SORT_ORDER[sort]) === 'asc' ? 'ASC' : 'DESC';
    const sql = `FROM ocr_documents d LEFT JOIN ocr_results r ON r.document_id = d.id WHERE ${where.join(' AND ')}`;
    const total = (this.db.prepare(`SELECT COUNT(*) AS c ${sql}`).get(params) as { c: number }).c;
    const rows = this.db
      .prepare(
        `SELECT d.*, r.document_id AS r_document_id ${sql} ORDER BY (${sortCol}) IS NULL, ${sortCol} ${order}, d.id DESC LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: pageSize, offset: (page - 1) * pageSize }) as (AssessmentRow & { r_document_id: number | null })[];
    const results = this.resultsFor(rows.filter((r) => r.r_document_id !== null).map((r) => r.id));
    return {
      items: rows.map((row) => ({ ...toAssessment(row), result: results.get(row.id) ?? null })),
      total,
      page,
      pageSize,
    };
  }

  /** IDs of documents matching a tab, or a whole list query (for "OCR all poor documents", "all N selected"). */
  ids(query: OcrFilter | OcrListQuery, limit = 100_000, libs?: number[] | null): number[] {
    const q: OcrListQuery = typeof query === 'string' ? { filter: query } : query;
    const { where, params } = this.conditions({ ...q, libraryIds: libs ?? q.libraryIds }, true);
    return (
      this.db
        .prepare(
          `SELECT d.id FROM ocr_documents d LEFT JOIN ocr_results r ON r.document_id = d.id WHERE ${where.join(' AND ')} ORDER BY d.score ASC, d.id LIMIT @limit`,
        )
        .all({ ...params, limit }) as { id: number }[]
    ).map((r) => r.id);
  }

  // ------------------------------------------------------------ results

  result(id: number): OcrResultRow | undefined {
    return this.db.prepare('SELECT * FROM ocr_results WHERE document_id = ?').get(id) as OcrResultRow | undefined;
  }

  private resultsFor(ids: number[]): Map<number, OcrResultRow> {
    if (!ids.length) return new Map();
    const rows = this.db
      .prepare(`SELECT * FROM ocr_results WHERE document_id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as OcrResultRow[];
    return new Map(rows.map((r) => [r.document_id, r]));
  }

  /** OCR text that replaces the Paperless text of this document version (kept only locally, not written back). */
  localText(id: number, modified: string | null): string | null {
    const r = this.result(id);
    if (!r || r.status !== 'done' || r.reverted_at || r.written_back || r.kept_original || !r.text) return null;
    return r.source_modified === modified ? r.text : null;
  }

  saveResult(id: number, r: NewOcrResult): void {
    this.db
      .prepare(
        `INSERT INTO ocr_results (document_id, status, text, previous_text, chars, pages, total_pages, mean_score, provider, model, duration_ms,
           source_modified, written_modified, written_back, error, attempts, created_at, reverted_at, score_before, score_after, kept_original)
         VALUES (@id, 'done', @text, NULL, @chars, @pages, @totalPages, @meanScore, @provider, @model, @durationMs, @sourceModified, NULL, 0, NULL,
           1, @now, NULL, @scoreBefore, @scoreAfter, @keptOriginal)
         ON CONFLICT(document_id) DO UPDATE SET status = 'done', text = excluded.text, previous_text = NULL, chars = excluded.chars,
           pages = excluded.pages, total_pages = excluded.total_pages, mean_score = excluded.mean_score, provider = excluded.provider,
           model = excluded.model,
           duration_ms = excluded.duration_ms, source_modified = excluded.source_modified, written_modified = NULL, written_back = 0,
           error = NULL, attempts = ocr_results.attempts + 1, created_at = excluded.created_at, reverted_at = NULL,
           score_before = excluded.score_before, score_after = excluded.score_after, kept_original = excluded.kept_original,
           pdf = NULL, pdf_ref = NULL`,
      )
      .run({ id, ...r, model: r.model ?? null, keptOriginal: r.keptOriginal ? 1 : 0, now: Date.now() });
  }

  /** The text of each page of this file as the OCR read it; null for a page it did not read, empty when nothing is known. */
  pageTexts(id: number, fileSha256: string): (string | null)[] {
    const row = this.db.prepare('SELECT pages FROM ocr_page_texts WHERE document_id = ? AND file_sha256 = ?').get(id, fileSha256) as
      { pages: string } | undefined;
    return row ? (JSON.parse(row.pages) as (string | null)[]) : [];
  }

  /** Keep the texts of pages that were read (by index); the other pages of the same file keep theirs. */
  savePageTexts(id: number, fileSha256: string, read: Map<number, string>): void {
    const pages = this.pageTexts(id, fileSha256);
    for (const [index, text] of read) {
      while (pages.length < index) pages.push(null);
      pages[index] = text;
    }
    this.db
      .prepare(
        `INSERT INTO ocr_page_texts (document_id, file_sha256, pages, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(document_id) DO UPDATE SET file_sha256 = excluded.file_sha256, pages = excluded.pages, updated_at = excluded.updated_at`,
      )
      .run(id, fileSha256, JSON.stringify(pages), Date.now());
  }

  saveFailure(id: number, error: string, sourceModified: string | null): void {
    this.db
      .prepare(
        `INSERT INTO ocr_results (document_id, status, error, source_modified, attempts, created_at)
         VALUES (@id, 'failed', @error, @sourceModified, 1, @now)
         ON CONFLICT(document_id) DO UPDATE SET status = 'failed', error = excluded.error, source_modified = excluded.source_modified,
           attempts = ocr_results.attempts + 1, created_at = excluded.created_at`,
      )
      .run({ id, error: error.slice(0, 2000), sourceModified, now: Date.now() });
  }

  /** The user saved an OCR text in Paperless that was kept back (or reverted) before. */
  markApplied(id: number, previousText: string, writtenModified: string | null): void {
    this.db
      .prepare(
        'UPDATE ocr_results SET written_back = 1, kept_original = 0, reverted_at = NULL, previous_text = ?, written_modified = ? WHERE document_id = ?',
      )
      .run(previousText, writtenModified, id);
  }

  markWrittenBack(id: number, previousText: string, writtenModified: string | null): void {
    this.db
      .prepare('UPDATE ocr_results SET written_back = 1, previous_text = ?, written_modified = ? WHERE document_id = ?')
      .run(previousText, writtenModified, id);
  }

  /**
   * Paperless-AI changed the document itself (title, tags, …): the stored OCR text still belongs to
   * it, only its `modified` moved on.
   */
  followVersion(id: number, from: string | null, to: string | null): void {
    if (from === to) return;
    this.db.prepare('UPDATE ocr_results SET source_modified = ? WHERE document_id = ? AND written_back = 0 AND source_modified IS ?').run(to, id, from);
    this.db.prepare('UPDATE ocr_results SET written_modified = ? WHERE document_id = ? AND written_back = 1 AND written_modified IS ?').run(to, id, from);
  }

  /** A text read for Paperless-ngx while it consumed a file (remote OCR). Entries older than 90 days go. */
  recordRemoteRead(text: string, info: { pages: number; durationMs: number }): void {
    const now = Date.now();
    this.db
      .prepare('INSERT OR REPLACE INTO ocr_remote_reads (text_hash, at, pages, chars, duration_ms) VALUES (?, ?, ?, ?, ?)')
      .run(textKey(text), now, info.pages, text.length, info.durationMs);
    this.db.prepare('DELETE FROM ocr_remote_reads WHERE at < ?').run(now - 90 * 86_400_000);
  }

  /** The text was read here for Paperless-ngx (remote OCR). */
  isRemoteRead(text: string): boolean {
    if (!text.trim()) return false;
    return Boolean(this.db.prepare('SELECT 1 FROM ocr_remote_reads WHERE text_hash = ?').get(textKey(text)));
  }

  /** Remote OCR since a point in time: how many files, and the last one. */
  remoteReads(since: number): { count: number; lastAt: number | null } {
    const r = this.db.prepare('SELECT COUNT(*) AS count, (SELECT MAX(at) FROM ocr_remote_reads) AS lastAt FROM ocr_remote_reads WHERE at >= ?').get(since) as {
      count: number;
      lastAt: number | null;
    };
    return { count: r.count, lastAt: r.lastAt };
  }

  /** The searchable PDF of the result: where it went (or that it failed, with the error). */
  markPdf(id: number, pdf: 'archive' | 'version' | 'failed' | null, ref: string | null): void {
    this.db.prepare('UPDATE ocr_results SET pdf = ?, pdf_ref = ? WHERE document_id = ?').run(pdf, ref?.slice(0, 2000) ?? null, id);
  }

  markReverted(id: number, modified: string | null): void {
    this.db.prepare('UPDATE ocr_results SET reverted_at = ?, written_modified = ? WHERE document_id = ?').run(Date.now(), modified, id);
  }
}
