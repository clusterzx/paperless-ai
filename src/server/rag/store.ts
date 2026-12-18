/**
 * Persistence of the RAG index in SQLite: documents, passages (chunks),
 * embeddings (BLOB) and a contentless FTS5 index for BM25 keyword search.
 */
import type { Db } from '../db/database.js';
import { fromBlob, toBlob } from './vectorIndex.js';

export interface RagDocumentMeta {
  id: number;
  modified: string | null;
  contentHash: string;
  title: string;
  correspondent: string | null;
  documentType: string | null;
  tags: string[];
  created: string | null;
  /** When the document was added to the archive (YYYY-MM-DD). */
  added?: string | null;
  /** Library of the built-in archive (null in companion mode): searches of a scope filter by it. */
  libraryId?: number | null;
}

/** Library restriction of a search (`null` = all documents). */
export type LibraryFilter = number[] | null | undefined;

const IN_LIBS = 'library_id IN (SELECT value FROM json_each(?))';

/** The library condition of a query on rag_documents (nothing for all documents) and its parameters. */
function libraryScope(libs: LibraryFilter, join: 'WHERE' | 'AND' = 'WHERE'): { where: string; params: string[] } {
  return libs ? { where: `${join} ${IN_LIBS}`, params: [JSON.stringify(libs)] } : { where: '', params: [] };
}

/** "only these" / "all except these" names (`except` without names: no restriction). */
export interface NameSelection {
  mode: 'only' | 'except';
  values: string[];
}

/** Which documents the chat suggestions are written from (rag/suggestions.ts). */
export interface DocumentSelection {
  libs?: LibraryFilter;
  /** Added on or after this day (YYYY-MM-DD); documents indexed before the date was stored count by their date. */
  addedFrom?: string | null;
  documentTypes?: NameSelection;
  tags?: NameSelection;
  correspondents?: NameSelection;
  /** Only correspondents with at least this many documents in the libraries (above 1 also leaves out documents without one). */
  minPerCorrespondent?: number;
  /** Only these documents. */
  ids?: number[];
}

export interface MatchingDocument {
  id: number;
  title: string;
  correspondent: string | null;
  documentType: string | null;
  added: string | null;
  contentHash: string;
}

const TAG_SEP = 'char(31)';

function selectionWhere(f: DocumentSelection): { where: string; params: (string | number)[] } {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (f.libs) {
    where.push(IN_LIBS);
    params.push(JSON.stringify(f.libs));
  }
  if (f.ids) {
    where.push('id IN (SELECT value FROM json_each(?))');
    params.push(JSON.stringify(f.ids));
  }
  if (f.addedFrom) {
    where.push('COALESCE(added, created) >= ?');
    params.push(f.addedFrom);
  }
  const names = (column: string, sel: NameSelection | undefined) => {
    if (!sel || (sel.mode === 'except' && !sel.values.length)) return;
    if (sel.mode === 'only') where.push(`${column} IN (SELECT value FROM json_each(?))`);
    else where.push(`(${column} IS NULL OR ${column} NOT IN (SELECT value FROM json_each(?)))`);
    params.push(JSON.stringify(sel.values));
  };
  names('document_type', f.documentTypes);
  names('correspondent', f.correspondents);
  if (f.tags && !(f.tags.mode === 'except' && !f.tags.values.length)) {
    const any = `EXISTS (SELECT 1 FROM json_each(?) t WHERE instr(${TAG_SEP} || tags || ${TAG_SEP}, ${TAG_SEP} || t.value || ${TAG_SEP}) > 0)`;
    where.push(f.tags.mode === 'only' ? any : `NOT ${any}`);
    params.push(JSON.stringify(f.tags.values));
  }
  if ((f.minPerCorrespondent ?? 1) > 1) {
    where.push(
      `correspondent IN (SELECT correspondent FROM rag_documents WHERE correspondent IS NOT NULL${f.libs ? ` AND ${IN_LIBS}` : ''} GROUP BY correspondent HAVING COUNT(*) >= ?)`,
    );
    if (f.libs) params.push(JSON.stringify(f.libs));
    params.push(f.minPerCorrespondent!);
  }
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

/** A document of the index with the metadata lists and prompts show. */
export interface RecentDocument {
  id: number;
  title: string;
  correspondent: string | null;
  documentType: string | null;
  created: string | null;
}

export interface StoredChunk {
  id: number;
  documentId: number;
  idx: number;
  text: string;
}

export interface ChunkWithMeta extends StoredChunk {
  title: string;
  correspondent: string | null;
  documentType: string | null;
  tags: string[];
  created: string | null;
  chunkCount: number;
}

/** Text describing the document, indexed with higher weight and prepended for embeddings. */
export function metaLine(d: Pick<RagDocumentMeta, 'title' | 'correspondent' | 'documentType' | 'tags' | 'created'>): string {
  const parts = [`Title: ${d.title}`];
  if (d.correspondent) parts.push(`From: ${d.correspondent}`);
  if (d.documentType) parts.push(`Type: ${d.documentType}`);
  if (d.created) parts.push(`Date: ${d.created}`);
  if (d.tags.length) parts.push(`Tags: ${d.tags.join(', ')}`);
  return parts.join(' | ');
}

export class RagStore {
  /** Results of aggregate queries, dropped on every change (status is polled frequently). */
  private readonly cache = new Map<string, unknown>();

  constructor(private readonly db: Db) {}

  private cached<T>(key: string, compute: () => T): T {
    if (!this.cache.has(key)) this.cache.set(key, compute());
    return this.cache.get(key) as T;
  }

  /** id → modified/hash/meta of all indexed documents (for change detection). */
  indexedDocuments(): Map<number, { modified: string | null; meta: string; contentHash: string; libraryId: number | null; added: string | null }> {
    const rows = this.db
      .prepare('SELECT id, modified, content_hash, title, correspondent, document_type, tags, created, library_id, added FROM rag_documents')
      .all() as {
      id: number;
      modified: string | null;
      content_hash: string;
      title: string;
      correspondent: string | null;
      document_type: string | null;
      tags: string;
      created: string | null;
      library_id: number | null;
      added: string | null;
    }[];
    return new Map(
      rows.map((r) => [
        r.id,
        {
          modified: r.modified,
          libraryId: r.library_id,
          added: r.added,
          contentHash: r.content_hash,
          meta: metaLine({ title: r.title, correspondent: r.correspondent, documentType: r.document_type, tags: splitTags(r.tags), created: r.created }),
        },
      ]),
    );
  }

  /** Replace a document and its passages. Returns the ids of the new chunks. */
  upsertDocument(doc: RagDocumentMeta, chunks: string[]): number[] {
    this.cache.clear();
    return this.db.transaction(() => {
      this.deleteDocumentRows(doc.id);
      this.db
        .prepare(
          `INSERT INTO rag_documents (id, library_id, modified, content_hash, title, correspondent, document_type, tags, created, added, chunk_count, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(doc.id, doc.libraryId ?? null, doc.modified, doc.contentHash, doc.title, doc.correspondent, doc.documentType, doc.tags.join('\u001f'), doc.created, doc.added ?? null, chunks.length, Date.now());
      const insertChunk = this.db.prepare('INSERT INTO rag_chunks (document_id, idx, text) VALUES (?, ?, ?)');
      const insertFts = this.db.prepare('INSERT INTO rag_fts (rowid, meta, body) VALUES (?, ?, ?)');
      const meta = metaLine(doc);
      const ids: number[] = [];
      chunks.forEach((text, idx) => {
        const id = Number(insertChunk.run(doc.id, idx, text).lastInsertRowid);
        insertFts.run(id, meta, text);
        ids.push(id);
      });
      return ids;
    })();
  }

  private deleteDocumentRows(documentId: number): number[] {
    const ids = (this.db.prepare('SELECT id FROM rag_chunks WHERE document_id = ?').all(documentId) as { id: number }[]).map((r) => r.id);
    const delFts = this.db.prepare('DELETE FROM rag_fts WHERE rowid = ?');
    for (const id of ids) delFts.run(id);
    this.db.prepare('DELETE FROM rag_chunks WHERE document_id = ?').run(documentId);
    this.db.prepare('DELETE FROM rag_documents WHERE id = ?').run(documentId);
    return ids;
  }

  /** The document changed, but neither its text nor what the index shows of it: the passages and their embeddings stay. */
  touchDocument(documentId: number, modified: string | null, libraryId: number | null): void {
    this.cache.clear();
    this.db.prepare('UPDATE rag_documents SET modified = ?, library_id = ? WHERE id = ?').run(modified, libraryId, documentId);
  }

  /** A document moved to another library: only the column changes, the passages stay. */
  setLibrary(documentId: number, libraryId: number | null): void {
    this.cache.clear();
    this.db.prepare('UPDATE rag_documents SET library_id = ? WHERE id = ?').run(libraryId, documentId);
  }

  /** The date the document was added to the archive (filled in for documents indexed before it was stored). */
  setAdded(documentId: number, added: string | null): void {
    this.db.prepare('UPDATE rag_documents SET added = ? WHERE id = ?').run(added, documentId);
  }

  /** Ids of the indexed documents of some libraries (cached until the index changes). */
  documentsInLibraries(libs: number[]): Set<number> {
    return this.cached(`libs:${[...libs].sort((a, b) => a - b).join(',')}`, () =>
      new Set((this.db.prepare(`SELECT id FROM rag_documents WHERE ${IN_LIBS}`).all(JSON.stringify(libs)) as { id: number }[]).map((r) => r.id)),
    );
  }

  deleteDocument(documentId: number): number[] {
    this.cache.clear();
    return this.db.transaction(() => this.deleteDocumentRows(documentId))();
  }

  clear(): void {
    this.cache.clear();
    this.db.transaction(() => {
      this.db.exec(`DELETE FROM rag_chunks; DELETE FROM rag_documents; DELETE FROM rag_fts;`);
    })();
  }

  /** Chunks without an embedding (to be embedded), with the text used for embedding. */
  pendingEmbeddings(limit: number): { id: number; documentId: number; title: string; text: string }[] {
    return this.db
      .prepare(
        `SELECT c.id, c.document_id AS documentId, c.text, d.title, d.correspondent, d.document_type, d.tags, d.created
         FROM rag_chunks c JOIN rag_documents d ON d.id = c.document_id
         WHERE c.embedding IS NULL ORDER BY c.id LIMIT ?`,
      )
      .all(limit)
      .map((r) => {
        const row = r as { id: number; documentId: number; text: string; title: string; correspondent: string | null; document_type: string | null; tags: string; created: string | null };
        const meta = metaLine({ title: row.title, correspondent: row.correspondent, documentType: row.document_type, tags: splitTags(row.tags), created: row.created });
        return { id: row.id, documentId: row.documentId, title: row.title, text: `${meta}\n${row.text}` };
      });
  }

  countPendingEmbeddings(): number {
    return this.cached('pending', () => (this.db.prepare('SELECT COUNT(*) AS c FROM rag_chunks WHERE embedding IS NULL').get() as { c: number }).c);
  }

  saveEmbeddings(items: { id: number; vector: Float32Array }[]): void {
    this.cache.delete('pending');
    const stmt = this.db.prepare('UPDATE rag_chunks SET embedding = ? WHERE id = ?');
    this.db.transaction(() => {
      for (const it of items) stmt.run(toBlob(it.vector), it.id);
    })();
  }

  clearEmbeddings(): void {
    this.cache.clear();
    this.db.prepare('UPDATE rag_chunks SET embedding = NULL').run();
  }

  /** Stored embeddings with an id above `afterId`, in id order (pages for building the in-memory index). */
  embeddingsAfter(afterId: number, limit: number): { id: number; documentId: number; vector: Float32Array }[] {
    const rows = this.db
      .prepare('SELECT id, document_id AS documentId, embedding FROM rag_chunks WHERE id > ? AND embedding IS NOT NULL ORDER BY id LIMIT ?')
      .all(afterId, limit) as { id: number; documentId: number; embedding: Buffer }[];
    return rows.map((row) => ({ id: row.id, documentId: row.documentId, vector: fromBlob(row.embedding) }));
  }

  /** The stored embeddings of a document's passages. */
  documentEmbeddings(documentId: number): Float32Array[] {
    const rows = this.db.prepare('SELECT embedding FROM rag_chunks WHERE document_id = ? AND embedding IS NOT NULL').all(documentId) as { embedding: Buffer }[];
    return rows.map((r) => fromBlob(r.embedding));
  }

  embeddings(ids: number[]): Map<number, Float32Array> {
    const out = new Map<number, Float32Array>();
    const stmt = this.db.prepare('SELECT id, embedding FROM rag_chunks WHERE id = ? AND embedding IS NOT NULL');
    for (const id of ids) {
      const row = stmt.get(id) as { id: number; embedding: Buffer } | undefined;
      if (row) out.set(row.id, fromBlob(row.embedding));
    }
    return out;
  }

  /** BM25 keyword search. Lower bm25 = better; returned score is negated (higher = better). */
  ftsSearch(match: string, limit: number, libs?: LibraryFilter): { id: number; documentId: number; score: number }[] {
    try {
      // With a library restriction, only passages of those libraries compete for the top ranks.
      const scoped = libs ? `AND c.document_id IN (SELECT id FROM rag_documents WHERE ${IN_LIBS})` : '';
      return this.db
        .prepare(
          `SELECT f.rowid AS id, c.document_id AS documentId, -bm25(rag_fts, 2.0, 1.0) AS score
           FROM rag_fts f JOIN rag_chunks c ON c.id = f.rowid
           WHERE rag_fts MATCH ? ${scoped} ORDER BY bm25(rag_fts, 2.0, 1.0) LIMIT ?`,
        )
        .all(match, ...(libs ? [JSON.stringify(libs)] : []), limit) as { id: number; documentId: number; score: number }[];
    } catch {
      return [];
    }
  }

  chunksWithMeta(ids: number[]): Map<number, ChunkWithMeta> {
    const out = new Map<number, ChunkWithMeta>();
    if (!ids.length) return out;
    const stmt = this.db.prepare(
      `SELECT c.id, c.document_id, c.idx, c.text, d.title, d.correspondent, d.document_type, d.tags, d.created, d.chunk_count
       FROM rag_chunks c JOIN rag_documents d ON d.id = c.document_id WHERE c.id = ?`,
    );
    for (const id of ids) {
      const r = stmt.get(id) as
        | { id: number; document_id: number; idx: number; text: string; title: string; correspondent: string | null; document_type: string | null; tags: string; created: string | null; chunk_count: number }
        | undefined;
      if (r) {
        out.set(r.id, {
          id: r.id,
          documentId: r.document_id,
          idx: r.idx,
          text: r.text,
          title: r.title,
          correspondent: r.correspondent,
          documentType: r.document_type,
          tags: splitTags(r.tags),
          created: r.created,
          chunkCount: r.chunk_count,
        });
      }
    }
    return out;
  }

  documentChunks(documentId: number): StoredChunk[] {
    return this.db
      .prepare('SELECT id, document_id AS documentId, idx, text FROM rag_chunks WHERE document_id = ? ORDER BY idx')
      .all(documentId) as StoredChunk[];
  }

  /** Documents matching metadata filters (used for soft boosts and hard filters). */
  documentsWhere(filter: {
    correspondents?: string[];
    documentTypes?: string[];
    years?: number[];
    months?: { year: number; month: number }[];
    from?: string;
    to?: string;
    libraryIds?: LibraryFilter;
  }): { id: number; created: string | null }[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.correspondents?.length) {
      where.push(`correspondent COLLATE NOCASE IN (${filter.correspondents.map(() => '?').join(',')})`);
      params.push(...filter.correspondents);
    }
    if (filter.documentTypes?.length) {
      where.push(`document_type COLLATE NOCASE IN (${filter.documentTypes.map(() => '?').join(',')})`);
      params.push(...filter.documentTypes);
    }
    if (filter.years?.length) {
      // Created in that year, or about that year ("Lohnsteuerbescheinigung 2023" is issued in 2024).
      where.push(`(substr(created, 1, 4) IN (${filter.years.map(() => '?').join(',')}) OR ${filter.years.map(() => 'title LIKE ?').join(' OR ')})`);
      params.push(...filter.years.map(String), ...filter.years.map((y) => `%${y}%`));
    }
    if (filter.months?.length) {
      where.push(`substr(created, 1, 7) IN (${filter.months.map(() => '?').join(',')})`);
      params.push(...filter.months.map((m) => `${m.year}-${String(m.month).padStart(2, '0')}`));
    }
    if (filter.from) {
      where.push('created >= ?');
      params.push(filter.from);
    }
    if (filter.to) {
      where.push('created <= ?');
      params.push(filter.to);
    }
    if (!where.length) return [];
    if (filter.libraryIds) {
      where.push(IN_LIBS);
      params.push(JSON.stringify(filter.libraryIds));
    }
    return this.db
      .prepare(`SELECT id, created FROM rag_documents WHERE ${where.join(' AND ')} ORDER BY created DESC LIMIT 500`)
      .all(...params) as { id: number; created: string | null }[];
  }

  /** A few document titles (helps the AI to guess the language of the archive). */
  sampleTitles(limit: number, libs?: LibraryFilter): string[] {
    return this.recentDocuments(limit, libs).map((d) => d.title);
  }

  createdDates(ids: number[]): Map<number, string | null> {
    const stmt = this.db.prepare('SELECT created FROM rag_documents WHERE id = ?');
    return new Map(ids.map((id) => [id, (stmt.get(id) as { created: string | null } | undefined)?.created ?? null]));
  }

  /** Most recent documents with their metadata (sample titles). */
  recentDocuments(limit: number, libs?: LibraryFilter): RecentDocument[] {
    const scope = libraryScope(libs);
    return this.db
      .prepare(
        `SELECT id, title, correspondent, document_type AS documentType, created FROM rag_documents ${scope.where} ORDER BY created DESC, id DESC LIMIT ?`,
      )
      .all(...scope.params, limit) as RecentDocument[];
  }

  distinctValues(column: 'correspondent' | 'document_type', libs?: LibraryFilter): string[] {
    const scope = libraryScope(libs, 'AND');
    return this.cached(`distinct:${column}:${libs ? libs.join(',') : '*'}`, () =>
      (
        this.db
          .prepare(`SELECT DISTINCT ${column} AS v FROM rag_documents WHERE ${column} IS NOT NULL AND ${column} != '' ${scope.where}`)
          .all(...scope.params) as { v: string }[]
      ).map((r) => r.v),
    );
  }

  /** The tags of the indexed documents, sorted (choices of the chat suggestion filters). */
  distinctTags(libs?: LibraryFilter): string[] {
    const scope = libraryScope(libs, 'AND');
    const tags = new Set<string>();
    for (const r of this.db.prepare(`SELECT DISTINCT tags FROM rag_documents WHERE tags != '' ${scope.where}`).all(...scope.params) as { tags: string }[])
      for (const t of splitTags(r.tags)) tags.add(t);
    return [...tags].sort((a, b) => a.localeCompare(b));
  }

  /** Documents the chat suggestion filters match, the most recently added first. */
  matchingDocuments(f: DocumentSelection, limit?: number): MatchingDocument[] {
    const q = selectionWhere(f);
    return this.db
      .prepare(
        `SELECT id, title, correspondent, document_type AS documentType, COALESCE(added, created) AS added, content_hash AS contentHash
         FROM rag_documents ${q.where} ORDER BY COALESCE(added, created) DESC, id DESC${limit ? ' LIMIT ?' : ''}`,
      )
      .all(...q.params, ...(limit ? [limit] : [])) as MatchingDocument[];
  }

  /** Number of documents the chat suggestion filters match. */
  countMatching(f: DocumentSelection): number {
    const q = selectionWhere(f);
    return (this.db.prepare(`SELECT COUNT(*) AS c FROM rag_documents ${q.where}`).get(...q.params) as { c: number }).c;
  }

  /** Which of the documents are indexed and in the libraries. */
  existingDocuments(ids: number[], libs?: LibraryFilter): Set<number> {
    if (!ids.length) return new Set();
    const scope = libraryScope(libs, 'AND');
    return new Set(
      (this.db.prepare(`SELECT id FROM rag_documents WHERE id IN (SELECT value FROM json_each(?)) ${scope.where}`).all(JSON.stringify(ids), ...scope.params) as { id: number }[]).map(
        (r) => r.id,
      ),
    );
  }

  stats(): { documents: number; chunks: number; embedded: number } {
    // Counts from the small documents table and the pending-embeddings index – never a scan over all passages.
    const { documents, chunks } = this.cached('counts', () => {
      const r = this.db.prepare('SELECT COUNT(*) AS d, COALESCE(SUM(chunk_count), 0) AS c FROM rag_documents').get() as { d: number; c: number };
      return { documents: r.d, chunks: r.c };
    });
    return { documents, chunks, embedded: chunks - this.countPendingEmbeddings() };
  }
}

export function splitTags(value: string): string[] {
  return value ? value.split('\u001f').filter(Boolean) : [];
}
