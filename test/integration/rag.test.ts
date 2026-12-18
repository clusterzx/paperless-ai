import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChatStreamEvent, RagSource } from '../../src/shared/api.js';
import fs from 'node:fs';
import { createHarness, makeTempDir, parseSsePayload, waitFor, type Harness } from '../helpers/appHarness.js';
import { AppContext } from '../../src/server/context.js';
import type { AppConfig, DeepPartial } from '../../src/server/config/schema.js';

/** A context with configuration only (no Paperless, no AI) – enough to compute the embedding setup. */
function createConfigOnlyContext(config: DeepPartial<AppConfig>): { ctx: AppContext; dispose: () => void } {
  const dataDir = makeTempDir();
  const ctx = new AppContext({ dataDir, env: {}, memoryDb: true });
  ctx.config.update(config);
  return {
    ctx,
    dispose: () => {
      ctx.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
import { MockLlm, type ChatRequestInfo } from '../helpers/mockLlm.js';
import { RagService } from '../../src/server/rag/service.js';
import { audience, audienceId } from '../../src/server/rag/suggestions.js';
import { DEFAULT_RAG_SUGGESTION_FILTERS, type RagSuggestionFilters } from '../../src/shared/api.js';
import { estimateTokens } from '../../src/server/ai/tokens.js';

const LONG_CONTENT = Array.from(
  { length: 40 },
  (_, i) => `Section ${i + 1} of the rental agreement describes obligations of the tenant regarding paragraph ${i + 1}, including maintenance and notice periods.`,
).join('\n\n');

function seed(h: Harness) {
  const p = h.paperless;
  p.addTag('Energy', 1);
  p.addTag('ai-processed', 2);
  p.addCorrespondent('City Power', 10);
  p.addCorrespondent('Allianz', 11);
  p.addDocumentType('Invoice', 20);
  p.addDocumentType('Contract', 21);
  p.addDocument({
    id: 1,
    title: 'Electricity bill',
    content: 'City Power electricity invoice. Total amount 89.50 EUR for the consumption in March 2024.',
    correspondent: 10,
    document_type: 20,
    created: '2024-03-31',
    tags: [1, 2],
  });
  p.addDocument({
    id: 2,
    title: 'Car insurance policy',
    content: 'Your car insurance with Allianz protects your vehicle against damage. Annual premium 420 EUR.',
    correspondent: 11,
    document_type: 21,
    created: '2023-06-01',
  });
  p.addDocument({ id: 3, title: 'Doctor appointment', content: 'Dr. Smith medical practice confirms your appointment for a checkup.', created: '2024-01-10' });
  p.addDocument({ id: 4, title: 'Rental agreement', content: LONG_CONTENT, document_type: 21, created: '2022-09-01' });
}

/** Chat replies: the query analysis returns a standalone query + keywords, streaming answers cite source 1. */
function chatHandler(req: ChatRequestInfo) {
  if (req.system.startsWith('You prepare searches')) {
    return { content: JSON.stringify({ query: 'electricity bill amount March 2024', keywords: ['electricity', 'invoice'] }), usage: { prompt_tokens: 80, completion_tokens: 10 } };
  }
  return { content: 'The electricity bill was 89.50 EUR [1].', chunkSize: 6, usage: { prompt_tokens: 400, completion_tokens: 12 } };
}

type Msgs = { messages: { role: string; content: string }[] };
const messagesOf = (req: { body: unknown }) => (req.body as Msgs).messages;
const systemOf = (req: { body: unknown }) => messagesOf(req).find((m) => m.role === 'system')?.content ?? '';

const search = async (h: Harness, body: Record<string, unknown>) => {
  const res = await h.inject({ method: 'POST', url: '/api/rag/search', headers: h.apiKeyHeaders(), payload: body });
  expect(res.statusCode).toBe(200);
  return res.json() as { sources: RagSource[]; mode: string; tookMs: number };
};

describe('RAG with embeddings (hybrid search)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ embedding: 'custom' });
    seed(h);
    h.llm.reply(chatHandler);
    await h.rag.sync();
  });
  afterAll(() => h.close());

  it('indexes and embeds all documents', async () => {
    const status = (await h.inject({ method: 'GET', url: '/api/rag/status', headers: h.apiKeyHeaders() })).json();
    expect(status).toMatchObject({
      enabled: true,
      state: 'idle',
      documents: 4,
      embeddingProvider: 'custom',
      embeddingModel: 'mock-embed',
      lastError: null,
      progress: null,
      vectorSearch: true,
    });
    expect(status.chunks).toBeGreaterThan(5);
    expect(status.embedded).toBe(status.chunks);
    expect(status.lastSyncAt).toBeGreaterThan(0);
    // embeddings were requested with the configured model at the custom endpoint
    const req = h.llm.embeddingRequests()[0];
    expect(req.path).toBe('/v1/embeddings');
    expect(req.body).toMatchObject({ model: 'mock-embed' });
    // passages carry the document metadata; internal tags are not indexed
    const inputs = h.llm.embeddingRequests().flatMap((r) => r.body!.input as string[]);
    expect(inputs.find((t) => t.includes('City Power electricity'))).toBe(
      'Title: Electricity bill | From: City Power | Type: Invoice | Date: 2024-03-31 | Tags: Energy\nCity Power electricity invoice. Total amount 89.50 EUR for the consumption in March 2024.',
    );
  });

  it('sends the embeddings to a server of their own when one is set, without embedding again', async () => {
    const embedServer = await new MockLlm().start();
    try {
      const before = h.rag.status().embedded;
      h.llm.clearRequests();
      h.ctx.config.update({ rag: { embeddingUrl: embedServer.openaiUrl, embeddingApiKey: 'sk-embed-only' } });
      // The next question goes to the new server at once, with its key; the answer still to the AI provider.
      expect((await search(h, { query: 'electricity bill' })).sources[0].documentId).toBe(1);
      const req = embedServer.embeddingRequests()[0];
      expect(req).toMatchObject({ path: '/v1/embeddings', body: { model: 'mock-embed' } });
      expect(req.headers.authorization).toBe('Bearer sk-embed-only');
      expect(h.llm.embeddingRequests()).toHaveLength(0);
      // Same model, same vectors: nothing is embedded again.
      await h.rag.sync();
      expect(h.rag.status().embedded).toBe(before);
      expect(embedServer.embeddingRequests()).toHaveLength(1);
    } finally {
      h.ctx.config.update({ rag: { embeddingUrl: '', embeddingApiKey: '' } });
      await embedServer.close();
    }
  });

  it('finds documents by keyword', async () => {
    const res = await search(h, { query: 'electricity' });
    expect(res.mode).toBe('hybrid');
    expect(res.sources[0]).toMatchObject({
      n: 1,
      documentId: 1,
      title: 'Electricity bill',
      correspondent: 'City Power',
      documentType: 'Invoice',
      created: '2024-03-31',
      tags: ['Energy'],
      url: `${h.paperless.url}/documents/1/details`,
    });
    expect(res.sources[0].snippet).toContain('electricity invoice');
  });

  it('finds documents by meaning (no keyword overlap)', async () => {
    const res = await search(h, { query: 'automobile coverage' });
    expect(res.mode).toBe('hybrid');
    expect(res.sources[0].documentId).toBe(2);
    const doctor = await search(h, { query: 'physician visit' });
    expect(doctor.sources[0].documentId).toBe(3);
  });

  it('loads the stored vectors after a restart', async () => {
    const fresh = new RagService(h.ctx);
    try {
      const res = await fresh.search('automobile coverage');
      expect(res.mode).toBe('hybrid');
      expect(res.documents[0].documentId).toBe(2);
      expect(fresh.status()).toMatchObject({ vectorSearch: true, embedded: h.rag.status().chunks });
    } finally {
      await fresh.stop();
    }
  });

  it('applies filters', async () => {
    const byCorrespondent = await search(h, { query: 'insurance electricity', filters: { correspondent: 'allianz' } });
    expect(byCorrespondent.sources.map((s) => s.documentId)).toEqual([2]);
    const byDate = await search(h, { query: 'insurance electricity', filters: { from: '2024-01-01', to: '' } });
    expect(byDate.sources.map((s) => s.documentId).sort()).toEqual([1, 3]);
    const byType = await search(h, { query: 'agreement', filters: { documentType: 'Contract' }, limit: 1 });
    expect(byType.sources).toHaveLength(1);
    expect(byType.sources[0].documentId).toBe(4);
    const filters = (await h.inject({ method: 'GET', url: '/api/rag/filters', headers: h.apiKeyHeaders() })).json();
    expect(filters).toEqual({ correspondents: ['Allianz', 'City Power'], documentTypes: ['Contract', 'Invoice'] });
    const invalid = await h.inject({ method: 'POST', url: '/api/rag/search', headers: h.apiKeyHeaders(), payload: { query: 'x', filters: { from: '01.01.2024' } } });
    expect(invalid.statusCode).toBe(400);
  });

  it('streams a chat answer with sources', async () => {
    h.llm.clearRequests();
    const res = await h.inject({
      method: 'POST',
      url: '/api/rag/chat',
      headers: h.apiKeyHeaders(),
      payload: { question: 'How much was the electricity bill?' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/event-stream');
    const events = parseSsePayload(res.payload) as ChatStreamEvent[];
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('status');
    expect(types.indexOf('sources')).toBeLessThan(types.indexOf('delta'));
    expect(types.at(-1)).toBe('done');
    const sources = events.find((e) => e.type === 'sources') as Extract<ChatStreamEvent, { type: 'sources' }>;
    expect(sources.sources[0].documentId).toBe(1);
    const answer = events
      .filter((e): e is Extract<ChatStreamEvent, { type: 'delta' }> => e.type === 'delta')
      .map((e) => e.text)
      .join('');
    expect(answer).toBe('The electricity bill was 89.50 EUR [1].');
    expect(events.at(-1)).toEqual({ type: 'done', usage: { promptTokens: 400, completionTokens: 12, totalTokens: 412 }, model: 'test-model' });

    // first the query analysis (JSON, deterministic), then the answer with the numbered excerpts
    const [analysis, chatReq] = h.llm.chatRequests();
    expect(systemOf(analysis)).toMatch(/^You prepare searches/);
    expect(analysis.body).toMatchObject({ response_format: { type: 'json_object' }, temperature: 0 });
    expect(systemOf(analysis)).toContain('Electricity bill'); // example titles from the index
    const msgs = messagesOf(chatReq);
    expect(msgs[0].content).toContain('Cite the excerpts');
    // the user's own wording stays authoritative for first questions
    expect(msgs.at(-1)!.content).toContain('Question: How much was the electricity bill?');
    expect(msgs.at(-1)!.content).toContain('[1] Title: Electricity bill | From: City Power');
    expect(h.ctx.repos.usage.stats().byFeature).toContainEqual({ feature: 'rag', calls: 2, tokens: 502 });
  });

  it('skips the query analysis when smart search terms are disabled', async () => {
    h.ctx.config.update({ rag: { queryExpansion: false } });
    try {
      h.llm.clearRequests();
      const res = await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'How much was the electricity bill?' } });
      const events = parseSsePayload(res.payload) as ChatStreamEvent[];
      expect(events.at(-1)!.type).toBe('done');
      expect(h.llm.chatRequests()).toHaveLength(1);
      expect(systemOf(h.llm.chatRequests()[0])).toContain('Cite the excerpts');
    } finally {
      h.ctx.config.update({ rag: { queryExpansion: true } });
    }
  });

  it('finds documents through the keywords of the query analysis', async () => {
    // "power costs" alone does not match the bill by keyword; the AI keywords do
    const plain = await h.rag.search('Stromkosten', { limit: 4 });
    const expanded = await h.rag.search('Stromkosten', { limit: 4, keywords: ['electricity', 'invoice'] });
    expect(expanded.documents[0].documentId).toBe(1);
    expect(expanded.documents[0].score).toBeGreaterThan(plain.documents.find((d) => d.documentId === 1)?.score ?? 0);
  });

  it('falls back to the original question when the query analysis fails', async () => {
    h.llm.reply((req) => (req.system.startsWith('You prepare searches') ? 'this is not json' : chatHandler(req)));
    try {
      expect(await h.rag.analyzeQuery('How much was the electricity bill?')).toEqual({ query: 'How much was the electricity bill?', keywords: [] });
      h.llm.reply((req) => (req.system.startsWith('You prepare searches') ? { status: 500, error: { error: { message: 'boom' } } } : chatHandler(req)));
      expect(await h.rag.analyzeQuery('Q?')).toEqual({ query: 'Q?', keywords: [] });
      // invalid keyword entries are dropped
      h.llm.reply((req) =>
        req.system.startsWith('You prepare searches') ? JSON.stringify({ query: ' ', keywords: ['ok', 3, '', 'x', 'invoice'] }) : chatHandler(req),
      );
      expect(await h.rag.analyzeQuery('Q?')).toEqual({ query: 'Q?', keywords: ['ok', 'invoice'] });
    } finally {
      h.llm.reply(chatHandler);
    }
  });

  it('rewrites follow-up questions using the history', async () => {
    h.llm.clearRequests();
    const res = await h.inject({
      method: 'POST',
      url: '/api/rag/chat',
      headers: h.apiKeyHeaders(),
      payload: {
        question: 'And in March?',
        history: [
          { role: 'user', content: 'Tell me about my energy costs' },
          { role: 'assistant', content: 'You have an electricity bill from City Power [1].' },
        ],
      },
    });
    const events = parseSsePayload(res.payload) as ChatStreamEvent[];
    expect(events.filter((e) => e.type === 'status').map((e) => (e as { message: string }).message)).toContain('Understanding the question…');
    const [condense, answer] = h.llm.chatRequests();
    expect(condense.body).toMatchObject({ response_format: { type: 'json_object' }, temperature: 0 });
    expect(messagesOf(condense).at(-1)!.content).toContain('Assistant: You have an electricity bill from City Power.');
    expect(messagesOf(condense).at(-1)!.content).toContain('Question: And in March?');
    const msgs = (answer.body as Msgs).messages;
    expect(msgs.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    // citations are removed from the history sent to the model
    expect(msgs[2].content).toBe('You have an electricity bill from City Power.');
    expect((events.find((e) => e.type === 'sources') as { sources: RagSource[] }).sources[0].documentId).toBe(1);
  });

  it('answers through the legacy non-streaming endpoint', async () => {
    const res = await h.inject({ method: 'POST', url: '/api/rag/ask', headers: h.apiKeyHeaders(), payload: { question: 'electricity bill amount' } });
    expect(res.json()).toMatchObject({
      answer: 'The electricity bill was 89.50 EUR [1].',
      sources: expect.arrayContaining([expect.objectContaining({ doc_id: 1, title: 'Electricity bill', correspondent: 'City Power', date: '2024-03-31' })]),
    });
  });

  it('re-indexes changed documents only', async () => {
    h.paperless.clearRequests();
    h.llm.clearRequests();
    await h.rag.sync();
    // nothing changed: one listing, no content fetch, no embeddings
    expect(h.paperless.calls('GET', '/api/documents/').filter((r) => r.query.id__in)).toHaveLength(0);
    expect(h.llm.embeddingRequests()).toHaveLength(0);

    h.paperless.editDocument(1, { content: 'City Power statement about the solar panel feed-in tariff.' });
    await h.rag.sync();
    expect(h.paperless.calls('GET', '/api/documents/').filter((r) => r.query.id__in).map((r) => r.query.id__in)).toEqual(['1']);
    const embedded = h.llm.embeddingRequests().flatMap((r) => r.body!.input as string[]);
    expect(embedded).toHaveLength(1);
    expect(embedded[0]).toContain('solar panel');
    expect((await search(h, { query: 'solar' })).sources[0].documentId).toBe(1);
    expect(h.rag.status().embedded).toBe(h.rag.status().chunks);
  });

  it('re-indexes documents whose metadata changed (renamed correspondent)', async () => {
    h.paperless.correspondents.get(11)!.name = 'Allianz Versicherung';
    await h.rag.sync();
    const res = await search(h, { query: 'premium' });
    expect(res.sources[0]).toMatchObject({ documentId: 2, correspondent: 'Allianz Versicherung' });
  });

  it('removes deleted documents', async () => {
    h.paperless.deleteDocument(3);
    await h.rag.sync();
    expect(h.rag.status().documents).toBe(3);
    const res = await search(h, { query: 'doctor appointment checkup' });
    expect(res.sources.map((s) => s.documentId)).not.toContain(3);
  });

  it('re-embeds everything when the embedding model changes', async () => {
    const chunks = h.rag.status().chunks;
    h.ctx.config.update({ rag: { embeddingModel: 'mock-embed-v2' } });
    h.llm.clearRequests();
    await h.rag.sync();
    const inputs = h.llm.embeddingRequests().flatMap((r) => r.body!.input as string[]);
    expect(inputs).toHaveLength(chunks);
    expect(h.llm.embeddingRequests()[0].body).toMatchObject({ model: 'mock-embed-v2' });
    expect(h.rag.status()).toMatchObject({ embeddingModel: 'mock-embed-v2', embedded: chunks, vectorSearch: true });
    expect((await search(h, { query: 'automobile coverage' })).sources[0].documentId).toBe(2);
  });

  it('rebuilds the index from scratch', async () => {
    const cookie = await h.login();
    const res = await h.inject({ method: 'POST', url: '/api/rag/rebuild', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    await waitFor(() => h.rag.status().state === 'idle' && h.rag.status().embedded > 0);
    expect(h.rag.status()).toMatchObject({ documents: 3, lastError: null });
    // API keys may not trigger a rebuild
    expect((await h.inject({ method: 'POST', url: '/api/rag/rebuild', headers: h.apiKeyHeaders() })).statusCode).toBe(403);
  });

  it('keeps working with keyword search when the embedding service fails', async () => {
    h.ctx.config.update({ rag: { embeddingModel: 'broken-model' } });
    h.llm.opts.embeddingErrorStatus = 400;
    await h.rag.sync();
    expect(h.rag.status()).toMatchObject({ state: 'error', embedded: 0, vectorSearch: false });
    expect(h.rag.status().lastError).toMatch(/^Embedding failed – keyword search still works/);
    const res = await search(h, { query: 'premium' });
    expect(res.mode).toBe('keyword');
    expect(res.sources[0].documentId).toBe(2);
    delete h.llm.opts.embeddingErrorStatus;
    await h.rag.sync();
    expect(h.rag.status()).toMatchObject({ state: 'idle', lastError: null, vectorSearch: true });
  });
});

describe('RAG: each document embedded once (#1096)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ embedding: 'custom' });
    seed(h);
    await h.rag.sync();
  });
  afterAll(() => h.close());

  const embeddedTexts = () => h.llm.embeddingRequests().flatMap((r) => r.body!.input as string[]);

  it('keeps the embeddings when a document changed outside its text and what the index shows', async () => {
    h.llm.clearRequests();
    // The processed tag (not part of the index) and an ASN: Paperless-ngx changes `modified`.
    h.paperless.editDocument(2, { tags: [2], archive_serial_number: 42 });
    await h.rag.sync();
    expect(embeddedTexts()).toEqual([]);
    expect(h.rag.status().embedded).toBe(h.rag.status().chunks);
    // The new date is stored: the next run does not read the document again.
    h.paperless.clearRequests();
    await h.rag.sync();
    expect(h.paperless.calls('GET', '/api/documents/').filter((r) => r.query.id__in)).toHaveLength(0);
  });

  it('indexes a document the AI has still to analyse once, with the title the AI gives it', async () => {
    const restore = h.rag.pendingProcessing;
    let waiting = new Set([9]);
    h.rag.pendingProcessing = () => waiting;
    try {
      h.llm.clearRequests();
      h.paperless.addDocument({ id: 9, title: 'scan_0001', content: 'The city utilities ask for 45 EUR for the water used in May 2024.', created: '2024-05-31' });
      await h.rag.sync();
      expect(embeddedTexts()).toEqual([]);
      expect(h.rag.status().documents).toBe(4);

      // The AI gives it a title; once the queue is empty it is indexed, once.
      h.paperless.editDocument(9, { title: 'Water bill May 2024' });
      waiting = new Set();
      await h.rag.sync();
      const texts = embeddedTexts();
      expect(texts.length).toBeGreaterThan(0);
      expect(texts.every((t) => t.includes('Water bill May 2024'))).toBe(true);
      expect(h.rag.status().documents).toBe(5);
    } finally {
      h.rag.pendingProcessing = restore;
    }
  });

  it('a rebuild takes the documents of the queue too', async () => {
    const restore = h.rag.pendingProcessing;
    h.rag.pendingProcessing = () => new Set([1, 2, 3, 4, 9]);
    try {
      await h.rag.sync({ full: true });
      expect(h.rag.status().documents).toBe(5);
    } finally {
      h.rag.pendingProcessing = restore;
    }
  });

  it('counts the queue as pending, but not while processing is paused', () => {
    h.engine.pause();
    h.engine.enqueue(1, { source: 'manual', analyze: false });
    expect(h.engine.pendingDocuments().has(1)).toBe(false);
    h.engine.resume();
    // Taken from the queue at once: being processed counts as well.
    expect(h.engine.pendingDocuments().has(1)).toBe(true);
  });
});

describe('RAG embedding prompts', () => {
  const inputs = (h: Harness) => h.llm.embeddingRequests().flatMap((r) => r.body!.input as string[]);
  let h: Harness | null = null;
  afterEach(async () => {
    await h?.close();
    h = null;
  });

  it('uses the prompts the model expects – for remote providers too', async () => {
    h = await createHarness({ embedding: 'custom', config: { rag: { embeddingModel: 'intfloat/multilingual-e5-large' } } });
    seed(h);
    await h.rag.sync();
    const passages = inputs(h);
    expect(passages.length).toBe(h.rag.status().chunks);
    expect(passages.every((t) => t.startsWith('passage: Title: '))).toBe(true);
    h.llm.clearRequests();
    await search(h, { query: 'electricity' });
    expect(inputs(h)).toEqual(['query: electricity']);
    expect(h.rag.status().embeddingPrompts).toEqual({ query: 'query: ', document: 'passage: ', upgrade: null });
  });

  it('keeps an index made by an earlier version as it is until the prompts are switched on', async () => {
    // An earlier version embedded remote models without prompts – the same as own prompts "{query}" / "{text}".
    h = await createHarness({ embedding: 'custom', config: { rag: { embeddingModel: 'intfloat/multilingual-e5-large', queryPrompt: '{query}', documentPrompt: '{text}' } } });
    seed(h);
    await h.rag.sync();
    const chunks = h.rag.status().chunks;
    expect(inputs(h).every((t) => t.startsWith('Title: '))).toBe(true);

    // After the update: automatic prompts would apply, but the stored vectors stay valid – nothing is embedded again.
    h.ctx.config.update({ rag: { queryPrompt: '', documentPrompt: '' } });
    h.llm.clearRequests();
    await h.rag.sync();
    expect(inputs(h)).toEqual([]);
    expect(h.rag.status()).toMatchObject({
      embedded: chunks,
      vectorSearch: true,
      embeddingPrompts: { query: '', document: '', upgrade: { query: 'query: ', document: 'passage: ' } },
    });
    await search(h, { query: 'electricity' });
    expect(inputs(h)).toEqual(['electricity']);

    // Switching on re-embeds everything with the prompts (logged-in users only).
    expect((await h.inject({ method: 'POST', url: '/api/rag/embedding-prompts', headers: h.apiKeyHeaders() })).statusCode).toBe(403);
    const cookie = await h.login();
    h.llm.clearRequests();
    expect((await h.inject({ method: 'POST', url: '/api/rag/embedding-prompts', headers: { cookie } })).statusCode).toBe(200);
    await waitFor(() => h!.rag.status().state === 'idle' && h!.rag.status().embedded === chunks);
    const passages = inputs(h);
    expect(passages).toHaveLength(chunks);
    expect(passages.every((t) => t.startsWith('passage: '))).toBe(true);
    expect(h.rag.status().embeddingPrompts).toEqual({ query: 'query: ', document: 'passage: ', upgrade: null });
    expect((await h.inject({ method: 'POST', url: '/api/rag/embedding-prompts', headers: { cookie } })).statusCode).toBe(409);
    // stays switched on after a restart of the service
    const again = new RagService(h.ctx);
    expect(again.embeddingSetup().prompts).toEqual({ query: 'query: ', document: 'passage: ' });
    await again.stop();
  });

  it('a new embedding model gets its prompts right away', async () => {
    h = await createHarness({ embedding: 'custom' });
    seed(h);
    await h.rag.sync();
    expect(inputs(h).every((t) => t.startsWith('Title: '))).toBe(true);
    h.ctx.config.update({ rag: { embeddingModel: 'jeffh/intfloat-multilingual-e5-large:f16' } });
    h.llm.clearRequests();
    await h.rag.sync();
    expect(inputs(h).every((t) => t.startsWith('passage: Title: '))).toBe(true);
    expect(h.rag.status().embeddingPrompts.upgrade).toBeNull();
  });

  it('uses own prompts with placeholders and re-embeds when they change', async () => {
    h = await createHarness({ embedding: 'custom', config: { rag: { queryPrompt: 'task: question answering | query: {query}', documentPrompt: 'title: {title} | text: {text}' } } });
    seed(h);
    await h.rag.sync();
    expect(inputs(h).find((t) => t.includes('City Power electricity'))).toMatch(/^title: Electricity bill \| text: Title: Electricity bill \| From: City Power/);
    h.llm.clearRequests();
    await search(h, { query: 'premium' });
    expect(inputs(h)).toEqual(['task: question answering | query: premium']);
    const chunks = h.rag.status().chunks;
    h.ctx.config.update({ rag: { documentPrompt: 'passage: ' } });
    h.llm.clearRequests();
    await h.rag.sync();
    expect(inputs(h)).toHaveLength(chunks);
    expect(inputs(h).every((t) => t.startsWith('passage: '))).toBe(true);
  });

  it('leaves the built-in model and models without prompts exactly as before', async () => {
    // The keys are the ones of earlier versions, so existing indexes stay valid.
    const cases: [DeepPartial<AppConfig>, string, { query: string; document: string }][] = [
      [{ rag: { embeddingProvider: 'local', embeddingModel: '' } }, 'local:Xenova/multilingual-e5-small@', { query: 'query: ', document: 'passage: ' }],
      [{ rag: { embeddingProvider: 'openai', embeddingModel: '' } }, 'openai:text-embedding-3-small@', { query: '', document: '' }],
      [{ rag: { embeddingProvider: 'ollama', embeddingModel: 'bge-m3' }, ai: { ollama: { url: 'http://ollama:11434' } } }, 'ollama:bge-m3@http://ollama:11434', { query: '', document: '' }],
    ];
    for (const [config, key, prompts] of cases) {
      const { ctx, dispose } = createConfigOnlyContext(config);
      const service = new RagService(ctx);
      expect(service.embeddingSetup()).toEqual({ key, prompts, upgrade: null });
      await service.stop();
      dispose();
    }
  });
});

describe('RAG without embeddings (keyword only)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ embedding: 'none' });
    seed(h);
    h.llm.reply(chatHandler);
  });
  afterAll(() => h.close());

  it('answers from an empty index with a hint', async () => {
    const res = await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'What is in my archive?' } });
    const events = parseSsePayload(res.payload) as ChatStreamEvent[];
    expect(events[0]).toMatchObject({ type: 'status', message: expect.stringContaining('index is still empty') });
    expect(events.find((e) => e.type === 'sources')).toEqual({ type: 'sources', sources: [] });
    const user = (h.llm.chatRequests().at(-1)!.body as { messages: { content: string }[] }).messages.at(-1)!.content;
    expect(user).toContain('(No matching documents were found in the archive.)');
  });

  it('indexes without embedding requests and searches by keyword', async () => {
    h.llm.clearRequests();
    await h.rag.sync();
    expect(h.llm.embeddingRequests()).toHaveLength(0);
    expect(h.rag.status()).toMatchObject({ documents: 4, embedded: 0, vectorSearch: false, embeddingProvider: 'none', embeddingModel: null, state: 'idle' });
    const res = await search(h, { query: 'insurance' });
    expect(res.mode).toBe('keyword');
    expect(res.sources[0].documentId).toBe(2);
    // German-style prefix search
    expect((await search(h, { query: 'rental agreements' })).sources[0].documentId).toBe(4);
    // purely semantic queries find nothing without embeddings
    expect((await search(h, { query: 'automobile' })).sources).toEqual([]);
  });

  it('boosts documents of a mentioned correspondent and recent documents', async () => {
    const res = await search(h, { query: 'latest document from City Power' });
    expect(res.sources[0].documentId).toBe(1);
  });

  it('chats with keyword retrieval', async () => {
    const res = await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'electricity amount' } });
    const events = parseSsePayload(res.payload) as ChatStreamEvent[];
    expect((events.find((e) => e.type === 'sources') as { sources: RagSource[] }).sources[0].documentId).toBe(1);
    expect(events.at(-1)!.type).toBe('done');
  });

  it('gives the model the whole of a long document when the budget has room', async () => {
    const lastUser = () => messagesOf(h.llm.chatRequests().at(-1)!).at(-1)!.content;
    await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'What does the rental agreement say?' } });
    let user = lastUser();
    expect(user).toContain('Section 1 of the rental agreement');
    expect(user).toContain('Section 40 of the rental agreement');
    // Neighbouring passages without their overlap: every section once.
    expect(user.split('Section 20 of the rental agreement')).toHaveLength(2);

    // A small budget still holds.
    h.ctx.config.update({ rag: { contextTokens: 1000 } });
    try {
      await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'What does the rental agreement say?' } });
      user = lastUser();
      expect(user).toContain('Section 1 of the rental agreement');
      expect(estimateTokens(user.slice(user.indexOf('Document excerpts:')))).toBeLessThanOrEqual(1000);
    } finally {
      h.ctx.config.update({ rag: { contextTokens: 8000 } });
    }
  });

  it('gives the model exact numbers from Paperless for counting questions', async () => {
    const lastUser = () => messagesOf(h.llm.chatRequests().at(-1)!).at(-1)!.content;
    await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'How many invoices from City Power do I have in 2024?' } });
    const user = lastUser();
    expect(user).toContain('Archive facts (exact numbers from Paperless):');
    expect(user).toContain('- Documents in the archive: 4');
    expect(user).toContain('- Correspondent "City Power": 1 documents');
    expect(user).toContain('- Document type "Invoice": 1 documents');
    expect(user).toContain('- Documents with correspondent "City Power", document type "Invoice", created in 2024: 1');
    expect(systemOf(h.llm.chatRequests().at(-1)!)).toContain('best-matching documents only');

    await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'Wie viele Verträge habe ich?' } });
    expect(lastUser()).toContain('- Documents in the archive: 4');
    // ordinary questions get no facts
    await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'What did the electricity cost?' } });
    expect(lastUser()).not.toContain('Archive facts');
  });

  it('reports errors of the model inside the stream', async () => {
    h.llm.reply({ status: 401, error: { error: { message: 'Invalid key' } } });
    const res = await h.inject({ method: 'POST', url: '/api/rag/chat', headers: h.apiKeyHeaders(), payload: { question: 'electricity amount' } });
    const events = parseSsePayload(res.payload) as ChatStreamEvent[];
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('Invalid key') });
    h.llm.reply(chatHandler);
  });

  it('is unavailable when disabled', async () => {
    h.ctx.config.update({ rag: { enabled: false } });
    expect(h.rag.status().state).toBe('disabled');
    for (const url of ['/api/rag/search', '/api/rag/chat', '/api/rag/ask']) {
      const res = await h.inject({ method: 'POST', url, headers: h.apiKeyHeaders(), payload: { query: 'x', question: 'x' } });
      expect(res.statusCode, url).toBe(409);
    }
    expect((await h.inject({ method: 'GET', url: '/api/session' })).json().features).toEqual({ rag: false, ragSuggestions: false, calendar: false });
    h.ctx.config.update({ rag: { enabled: true } });
  });
});

describe('RAG chat suggestions (#1059)', () => {
  const ANY_TIME: RagSuggestionFilters = { ...DEFAULT_RAG_SUGGESTION_FILTERS, addedWithinDays: null };
  const AUDIENCE = audienceId(audience(null, ANY_TIME, 'en'));
  let h: Harness;
  let userKey: Record<string, string>;
  let otherKey: Record<string, string>;
  const isSuggestionRequest = (r: { body?: unknown }) => systemOf(r as { body: unknown }).startsWith('You write starter questions');
  const suggestionRequests = () => h.llm.chatRequests().filter(isSuggestionRequest);
  const getSuggestions = (query = '', headers: Record<string, string> = userKey) => h.inject({ method: 'GET', url: `/api/rag/suggestions${query}`, headers });
  const preview = async (filters: Partial<RagSuggestionFilters>) =>
    (await h.inject({ method: 'POST', url: '/api/rag/suggestions/preview', headers: userKey, payload: { ...ANY_TIME, ...filters } })).json();

  beforeAll(async () => {
    h = await createHarness({ embedding: 'none' });
    seed(h);
    h.llm.reply((req) => {
      if (!req.system.startsWith('You write starter questions')) return chatHandler(req);
      const suggestions = [
        // Passes: the search finds document 1 for it.
        { text: 'How much did City Power charge for electricity in March 2024?', category: 'correspondent', documentId: 1 },
        // A second one about document 1: one question per document.
        { text: 'What was the electricity invoice total of City Power?', category: 'document', documentId: 1 },
        // Passes: document 2.
        { text: '1. What is the annual premium of my Allianz car insurance?', category: 'contracts', documentId: 2 },
        // The search finds document 3, not the named document 2: dropped.
        { text: 'When is my checkup at the Dr. Smith medical practice?', category: 'calendar', documentId: 2 },
        // Nothing in the archive answers it: dropped.
        { text: 'Which zebra crossings were repainted?', category: 'general', documentId: 4 },
        // A document the AI was not shown: dropped.
        { text: 'What does document 99 say?', category: 'general', documentId: 99 },
      ];
      return { content: JSON.stringify({ suggestions }), usage: { prompt_tokens: 700, completion_tokens: 300 } };
    });
    const userId = h.ctx.repos.users.create('asker', 'x', 'admin');
    userKey = { 'x-api-key': h.ctx.repos.apiKeys.create(userId, { name: 'chat', scopes: ['chat'] }).key };
    const otherId = h.ctx.repos.users.create('other', 'x', 'admin');
    otherKey = { 'x-api-key': h.ctx.repos.apiKeys.create(otherId, { name: 'chat', scopes: ['chat'] }).key };
  });
  afterAll(() => h.close());

  it('is answered with an empty list while the feature is off, without asking the AI', async () => {
    const res = await getSuggestions();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ suggestions: [] });
    const session = (await h.inject({ method: 'GET', url: '/api/session', headers: h.apiKeyHeaders() })).json();
    expect(session.features).toMatchObject({ rag: true, ragSuggestions: false });
    await h.rag.suggestions.idle();
    expect(suggestionRequests()).toHaveLength(0);
  });

  it('writes nothing ahead: switching on or building the index costs no request while nobody opened the chat', async () => {
    h.ctx.config.update({ rag: { suggestions: true } });
    await h.rag.sync();
    await h.rag.suggestions.idle();
    expect(suggestionRequests()).toHaveLength(0);
  });

  it('every user has own filters, with the names of the index to choose from and a preview without tokens', async () => {
    const settings = (await h.inject({ method: 'GET', url: '/api/rag/suggestions/filters', headers: userKey })).json();
    expect(settings.filters).toEqual(DEFAULT_RAG_SUGGESTION_FILTERS);
    expect(settings.options).toEqual({ documentTypes: ['Contract', 'Invoice'], tags: ['Energy'], correspondents: ['Allianz', 'City Power'] });

    // The seeded documents were added in 2024: the default period (30 days) matches none.
    expect(await preview({ addedWithinDays: 30 })).toEqual({ documents: 0, deadlines: 0 });
    expect(await preview({})).toEqual({ documents: 4, deadlines: 0 });
    expect(await preview({ documentTypes: { mode: 'only', values: ['Invoice'] } })).toMatchObject({ documents: 1 });
    expect(await preview({ documentTypes: { mode: 'except', values: ['Invoice'] } })).toMatchObject({ documents: 3 });
    expect(await preview({ tags: { mode: 'except', values: ['Energy'] } })).toMatchObject({ documents: 3 });
    expect(await preview({ correspondents: { mode: 'only', values: ['Allianz', 'City Power'] } })).toMatchObject({ documents: 2 });
    expect(await preview({ minDocumentsPerCorrespondent: 2 })).toMatchObject({ documents: 0 });
    expect((await h.inject({ method: 'POST', url: '/api/rag/suggestions/preview', headers: userKey, payload: { ...ANY_TIME, addedWithinDays: 12 } })).statusCode).toBe(400);
    expect(suggestionRequests()).toHaveLength(0);

    // The legacy key has no account to keep filters for.
    expect((await h.inject({ method: 'PUT', url: '/api/rag/suggestions/filters', headers: h.apiKeyHeaders(), payload: ANY_TIME })).statusCode).toBe(400);
    // Nothing matches the default filters: no request.
    expect((await getSuggestions('', h.apiKeyHeaders())).json()).toEqual({ suggestions: [] });
    await h.rag.suggestions.idle();
    expect(suggestionRequests()).toHaveLength(0);
  });

  it('writes the questions in the background from excerpts and shows only those the search confirms', async () => {
    const saved = await h.inject({ method: 'PUT', url: '/api/rag/suggestions/filters', headers: userKey, payload: { ...ANY_TIME, tags: { mode: 'except', values: [] } } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().filters).toEqual(ANY_TIME);

    expect((await getSuggestions('?lang=en')).json()).toEqual({ suggestions: [] }); // never waits for the AI
    await h.rag.suggestions.idle();
    expect(suggestionRequests()).toHaveLength(1);

    const prompt = suggestionRequests()[0];
    const user = messagesOf(prompt).at(-1)!.content;
    expect(user).toContain('[1]');
    expect(user).toContain('Total amount 89.50 EUR'); // an excerpt, not only the title
    expect(user).toContain('Annual premium 420 EUR');
    expect(systemOf(prompt)).toContain('in English');
    expect(prompt.body).toMatchObject({ temperature: 0.7, response_format: { type: 'json_schema' } });
    expect(h.ctx.repos.usage.stats().byFeature).toContainEqual(expect.objectContaining({ feature: 'suggestions', calls: 1 }));

    const res = (await getSuggestions('?lang=en')).json();
    expect(res.suggestions).toEqual([
      {
        text: 'How much did City Power charge for electricity in March 2024?',
        category: 'correspondent',
        source: { documentId: 1, title: 'Electricity bill', correspondent: 'City Power' },
      },
      {
        text: 'What is the annual premium of my Allianz car insurance?',
        category: 'general',
        source: { documentId: 2, title: 'Car insurance policy', correspondent: 'Allianz' },
      },
    ]);
    expect((await getSuggestions('?lang=en&limit=1')).json().suggestions).toHaveLength(1);
  });

  it('users with the same filters and libraries share their questions', async () => {
    h.llm.clearRequests();
    await h.inject({ method: 'PUT', url: '/api/rag/suggestions/filters', headers: otherKey, payload: ANY_TIME });
    expect((await getSuggestions('?lang=en', otherKey)).json().suggestions).toHaveLength(2);
    await h.rag.suggestions.idle();
    expect(suggestionRequests()).toHaveLength(0);
  });

  it('asks the AI again only when the matching documents changed, at most every 6 hours', async () => {
    h.llm.clearRequests();
    expect(await h.rag.suggestions.refresh(AUDIENCE)).toBe('unchanged');
    h.paperless.addDocument({ id: 5, title: 'Gas bill', content: 'Gas supplier invoice for April.', created: '2024-04-30' });
    await h.rag.sync();
    expect(await h.rag.suggestions.refresh(AUDIENCE)).toBe('deferred');
    expect(suggestionRequests()).toHaveLength(0);
    // A document the filters leave out changes nothing.
    await h.inject({ method: 'PUT', url: '/api/rag/suggestions/filters', headers: otherKey, payload: { ...ANY_TIME, documentTypes: { mode: 'only', values: ['Invoice'] } } });
    await getSuggestions('?lang=en', otherKey);
    await h.rag.suggestions.idle();
    h.llm.clearRequests();
    const invoices = audienceId(audience(null, { ...ANY_TIME, documentTypes: { mode: 'only', values: ['Invoice'] } }, 'en'));
    h.paperless.addDocument({ id: 6, title: 'Water bill', content: 'Water supplier invoice for May.', created: '2024-05-31' });
    await h.rag.sync();
    expect(await h.rag.suggestions.refresh(invoices)).toBe('unchanged');

    // An admin can ask for new ones now.
    const regen = await h.inject({ method: 'POST', url: '/api/rag/suggestions/regenerate', headers: h.apiKeyHeaders() });
    expect(regen.statusCode).toBe(200);
    expect(regen.json().batches).toBe(3); // also the audience of the legacy key (default filters), which matches nothing
    await h.rag.suggestions.idle();
    expect(suggestionRequests()).toHaveLength(2);
    expect(suggestionRequests().some((r) => messagesOf(r).at(-1)!.content.includes('Gas bill'))).toBe(true);
  });

  it('writes a change made within the 6 hours once they have passed, without a request', async () => {
    h.llm.clearRequests();
    h.paperless.addDocument({ id: 7, title: 'Phone bill', content: 'Phone provider invoice for June.', created: '2024-06-30' });
    await h.rag.sync();
    const key = `rag_suggestions:${AUDIENCE}`;
    const batch = h.ctx.repos.kv.get<{ generatedAt: number }>(key)!;
    h.ctx.repos.kv.set(key, { ...batch, generatedAt: Date.now() - 6 * 3_600_000 + 100 });
    expect(await h.rag.suggestions.refresh(AUDIENCE)).toBe('deferred');
    await waitFor(() => suggestionRequests().length === 1);
    await h.rag.suggestions.idle();
    expect(messagesOf(suggestionRequests()[0]).at(-1)!.content).toContain('Phone bill');
  });

  it('only keeps audiences up to date that opened the chat in the last 14 days', async () => {
    const audiences = h.ctx.repos.kv.get<Record<string, { seenAt: number }>>('rag_suggestions_audiences')!;
    for (const a of Object.values(audiences)) a.seenAt = Date.now() - 15 * 24 * 3_600_000;
    h.ctx.repos.kv.set('rag_suggestions_audiences', audiences);
    expect(h.rag.suggestions.regenerate()).toBe(0);
  });

  it('keeps the questions but serves none when switched off again', async () => {
    h.ctx.config.update({ rag: { suggestions: false } });
    expect((await getSuggestions()).json()).toEqual({ suggestions: [] });
    expect((await h.inject({ method: 'POST', url: '/api/rag/suggestions/regenerate', headers: h.apiKeyHeaders() })).statusCode).toBe(409);
    h.ctx.config.update({ rag: { suggestions: true } });
    expect((await getSuggestions()).json().suggestions.length).toBeGreaterThan(0);
  });

  it('needs the chat scope (not read), and is refused while the chat is disabled', async () => {
    const adminId = h.ctx.repos.users.create('keyadmin', 'x', 'admin');
    const readKey = h.ctx.repos.apiKeys.create(adminId, { name: 'read', scopes: ['read'] }).key;
    expect((await getSuggestions('', userKey)).statusCode).toBe(200);
    for (const url of ['/api/rag/suggestions', '/api/rag/suggestions/filters']) {
      expect((await h.inject({ method: 'GET', url, headers: { 'x-api-key': readKey } })).statusCode, url).toBe(403);
    }
    expect((await h.inject({ method: 'POST', url: '/api/rag/suggestions/regenerate', headers: userKey })).statusCode).toBe(403);
    h.ctx.config.update({ rag: { enabled: false } });
    try {
      expect((await getSuggestions()).statusCode).toBe(409);
    } finally {
      h.ctx.config.update({ rag: { enabled: true } });
    }
  });
});
