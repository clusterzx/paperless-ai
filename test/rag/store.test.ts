import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/server/db/database.js';
import { openIndexDatabase } from '../../src/server/db/indexDatabase.js';
import { metaLine, RagStore, splitTags, type RagDocumentMeta } from '../../src/server/rag/store.js';
import { buildFtsQuery, queryTerms } from '../../src/server/rag/text.js';

let db: Db;
let store: RagStore;

beforeEach(() => {
  db = openIndexDatabase(':memory:');
  store = new RagStore(db);
});
afterEach(() => db.close());

function meta(id: number, patch: Partial<RagDocumentMeta> = {}): RagDocumentMeta {
  return {
    id,
    modified: `2024-01-0${id}T00:00:00Z`,
    contentHash: `hash${id}`,
    title: `Document ${id}`,
    correspondent: null,
    documentType: null,
    tags: [],
    created: '2024-01-01',
    ...patch,
  };
}

const search = (q: string, limit = 10) => store.ftsSearch(buildFtsQuery(queryTerms(q))!, limit);
const ftsRows = () => (db.prepare('SELECT COUNT(*) AS c FROM rag_fts').get() as { c: number }).c;

describe('RagStore', () => {
  it('stores documents with chunks and full text index', () => {
    const ids = store.upsertDocument(meta(1, { title: 'Electricity bill', correspondent: 'City Utilities', tags: ['Energy', 'Home'] }), [
      'The total amount is 120 EUR.',
      'Payment due in March.',
    ]);
    expect(ids).toHaveLength(2);
    expect(store.stats()).toEqual({ documents: 1, chunks: 2, embedded: 0 });
    expect(ftsRows()).toBe(2);
    expect(search('amount').map((h) => h.id)).toEqual([ids[0]]);
    // metadata is searchable for every chunk
    expect(search('utilities').map((h) => h.id).sort()).toEqual([...ids].sort());
    const indexed = store.indexedDocuments().get(1)!;
    expect(indexed.modified).toBe('2024-01-01T00:00:00Z');
    expect(indexed.meta).toBe('Title: Electricity bill | From: City Utilities | Date: 2024-01-01 | Tags: Energy, Home');
    const chunk = store.chunksWithMeta([ids[1]]).get(ids[1])!;
    expect(chunk).toMatchObject({ documentId: 1, idx: 1, text: 'Payment due in March.', tags: ['Energy', 'Home'], chunkCount: 2 });
  });

  it('finds words with an apostrophe', () => {
    const [bill] = store.upsertDocument(meta(1, { title: "Facture d'électricité" }), ['Montant total : 84 EUR']);
    const [policy] = store.upsertDocument(meta(2, { title: 'Policy' }), ['Insured person: Mary O’Brien']);
    for (const q of ["d'électricité", 'd’électricité', 'électricité']) expect(search(q).map((h) => h.id)).toEqual([bill]);
    for (const q of ["O'Brien", "O’Brien's"]) expect(search(q).map((h) => h.id)).toEqual([policy]);
  });

  it('re-indexing replaces chunks and FTS rows (contentless delete)', () => {
    const old = store.upsertDocument(meta(1), ['old content about bananas']);
    expect(search('bananas')).toHaveLength(1);
    const fresh = store.upsertDocument(meta(1, { title: 'Renamed' }), ['new content about apples', 'second part']);
    expect(old).toHaveLength(1);
    expect(search('bananas')).toEqual([]);
    expect(search('apples').map((h) => h.id)).toEqual([fresh[0]]);
    expect(store.stats()).toEqual({ documents: 1, chunks: 2, embedded: 0 });
    expect(ftsRows()).toBe(2);
    expect(store.documentChunks(1).map((c) => c.text)).toEqual(['new content about apples', 'second part']);
  });

  it('deletes documents completely', () => {
    store.upsertDocument(meta(1), ['alpha content']);
    const keep = store.upsertDocument(meta(2), ['beta content']);
    const removed = store.deleteDocument(1);
    expect(removed).toHaveLength(1);
    expect(search('alpha')).toEqual([]);
    expect(search('content').map((h) => h.id)).toEqual(keep);
    expect(store.stats().documents).toBe(1);
    expect(ftsRows()).toBe(1);
    store.clear();
    expect(store.stats()).toEqual({ documents: 0, chunks: 0, embedded: 0 });
    expect(ftsRows()).toBe(0);
  });

  it('ranks title matches and frequent terms higher (BM25)', () => {
    const filler = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor';
    // documents without the term (BM25 needs a corpus where the term is rare)
    for (let i = 10; i < 20; i++) store.upsertDocument(meta(i), [`${filler} unrelated ${i}`]);
    const [inTitle] = store.upsertDocument(meta(1, { title: 'Insurance policy' }), [`${filler} contract`]);
    const [once] = store.upsertDocument(meta(2), [`${filler} insurance mentioned once`]);
    const [often] = store.upsertDocument(meta(3), [`insurance ${filler} insurance claim insurance`]);
    store.upsertDocument(meta(4), [filler]);
    const hits = search('insurance');
    expect(hits).toHaveLength(3);
    const rank = (id: number) => hits.findIndex((h) => h.id === id);
    // a title match (meta weight 2) beats a single mention in the body; more mentions beat fewer
    expect(rank(inTitle)).toBeLessThan(rank(once));
    expect(rank(often)).toBeLessThan(rank(once));
    for (let i = 1; i < hits.length; i++) expect(hits[i - 1].score).toBeGreaterThanOrEqual(hits[i].score);
    // prefix search finds inflected words / compounds
    const [compound] = store.upsertDocument(meta(5), ['Versicherungsbedingungen der Hausratversicherung']);
    expect(search('Versicherung').map((h) => h.id)).toEqual([compound]);
    // invalid MATCH syntax never throws
    expect(store.ftsSearch('"unterminated', 5)).toEqual([]);
  });

  it('manages embeddings', () => {
    const ids = store.upsertDocument(meta(1, { title: 'T', correspondent: 'C' }), ['one', 'two']);
    expect(store.countPendingEmbeddings()).toBe(2);
    const pending = store.pendingEmbeddings(10);
    expect(pending.map((p) => p.text)).toEqual(['Title: T | From: C | Date: 2024-01-01\none', 'Title: T | From: C | Date: 2024-01-01\ntwo']);
    store.saveEmbeddings([{ id: ids[0], vector: new Float32Array([1, 2, 3]) }]);
    expect(store.countPendingEmbeddings()).toBe(1);
    expect(store.pendingEmbeddings(10).map((p) => p.id)).toEqual([ids[1]]);
    const norm = Math.hypot(1, 2, 3);
    [...store.embeddings(ids).get(ids[0])!].forEach((x, i) => expect(x).toBeCloseTo([1, 2, 3][i] / norm, 2));
    expect(store.embeddings(ids).has(ids[1])).toBe(false);
    expect(store.embeddingsAfter(0, 10).map((e) => [e.id, e.documentId, e.vector.length])).toEqual([[ids[0], 1, 3]]);
    expect(store.embeddingsAfter(ids[0], 10)).toEqual([]);
    expect(store.stats()).toEqual({ documents: 1, chunks: 2, embedded: 1 });
    store.clearEmbeddings();
    expect(store.countPendingEmbeddings()).toBe(2);
    expect(store.stats()).toEqual({ documents: 1, chunks: 2, embedded: 0 });
    store.deleteDocument(1);
    expect(store.stats()).toEqual({ documents: 0, chunks: 0, embedded: 0 });
  });

  it('finds passages without embedding through the partial index', () => {
    const plan = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail).join(' | ');
    expect(plan('SELECT COUNT(*) FROM rag_chunks WHERE embedding IS NULL')).toContain('rag_chunks_pending');
    expect(plan('SELECT c.id FROM rag_chunks c JOIN rag_documents d ON d.id = c.document_id WHERE c.embedding IS NULL ORDER BY c.id LIMIT 10')).toContain(
      'rag_chunks_pending',
    );
  });

  it('filters documents by metadata', () => {
    store.upsertDocument(meta(1, { correspondent: 'ACME', documentType: 'Invoice', created: '2023-05-01' }), ['a']);
    store.upsertDocument(meta(2, { correspondent: 'acme', documentType: 'Contract', created: '2024-02-01' }), ['b']);
    store.upsertDocument(meta(3, { correspondent: 'Other', documentType: 'Invoice', created: '2024-07-01' }), ['c']);
    store.upsertDocument(meta(4, { created: null }), ['d']);
    const ids = (f: Parameters<RagStore['documentsWhere']>[0]) => store.documentsWhere(f).map((d) => d.id);
    expect(ids({ correspondents: ['Acme'] })).toEqual([2, 1]);
    expect(ids({ documentTypes: ['invoice'] })).toEqual([3, 1]);
    expect(ids({ years: [2024] })).toEqual([3, 2]);
    expect(ids({ months: [{ year: 2024, month: 7 }, { year: 2023, month: 5 }] })).toEqual([3, 1]);
    expect(ids({ months: [{ year: 2024, month: 3 }] })).toEqual([]);
    expect(ids({ from: '2024-01-01', to: '2024-03-01' })).toEqual([2]);
    expect(ids({ correspondents: ['ACME'], documentTypes: ['Invoice'] })).toEqual([1]);
    expect(ids({})).toEqual([]);
    expect(store.recentDocuments(2).map((d) => d.id)).toEqual([3, 2]);
    expect(store.createdDates([1, 4, 99])).toEqual(new Map([[1, '2023-05-01'], [4, null], [99, null]]));
    expect(store.distinctValues('correspondent').sort()).toEqual(['ACME', 'Other', 'acme']);
    expect(store.distinctValues('document_type').sort()).toEqual(['Contract', 'Invoice']);
  });

  it('finds passages and documents of a filter behind any number of others (#1185)', () => {
    for (let i = 1; i <= 600; i++) store.upsertDocument(meta(i, { documentType: 'Invoice', created: '2024-05-01' }), ['gutter cleaning gutter cleaning']);
    store.upsertDocument(meta(900, { documentType: 'Invoice', created: '2019-05-01' }), ['a long text about the house, the garden and at the end the cleaning of the gutter']);
    // The oldest of 601 invoices is one of them.
    expect(store.documentsWhere({ documentTypes: ['Invoice'] })).toHaveLength(601);
    const match = buildFtsQuery(['gutter', 'cleaning'])!;
    expect(store.ftsSearch(match, 80).map((h) => h.documentId)).not.toContain(900);
    expect(store.ftsSearch(match, 80, null, new Set([900])).map((h) => h.documentId)).toEqual([900]);
    expect(store.ftsSearch(match, 80, null, new Set())).toEqual([]);
  });

  it('matches a year in the title (documents about a year issued later)', () => {
    store.upsertDocument(meta(1, { title: 'Lohnsteuerbescheinigung 2023', created: '2024-02-10' }), ['a']);
    store.upsertDocument(meta(2, { title: 'Rechnung', created: '2023-06-01' }), ['b']);
    store.upsertDocument(meta(3, { title: 'Rechnung', created: '2022-06-01' }), ['c']);
    expect(store.documentsWhere({ years: [2023] }).map((d) => d.id)).toEqual([1, 2]);
    expect(store.sampleTitles(2)).toEqual(['Lohnsteuerbescheinigung 2023', 'Rechnung']);
  });
});

describe('metaLine / splitTags', () => {
  it('describes a document', () => {
    expect(metaLine({ title: 'T', correspondent: null, documentType: 'Letter', tags: [], created: null })).toBe('Title: T | Type: Letter');
    expect(splitTags('')).toEqual([]);
    expect(splitTags('a\u001fb')).toEqual(['a', 'b']);
  });
});
