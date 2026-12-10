/**
 * OCR and analysis in rounds (#1103): when the vision model of the OCR and a different analysis
 * model run on the same server and the server cannot keep both loaded, the processing reads the
 * waiting documents first and analyses them after, so the server loads each model once per round
 * instead of once per document. Ollama tells through GET /api/ps whether it kept the vision model
 * loaded during an analysis. Requests of someone waiting for the result go first. An "analyse"
 * request (workflow action) for a document that waits or is being read changes that job instead of
 * being lost.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { analysisJson, createHarness, type Harness } from '../helpers/appHarness.js';
import type { ChatRequestInfo } from '../helpers/mockLlm.js';
import { makePdf } from '../helpers/pdf.js';
import { ocrInRounds } from '../../src/server/ocr/vision.js';
import { ANALYSIS_SKIPPED_REASON } from '../../src/server/processing/engine.js';
import type { AppConfig } from '../../src/server/config/schema.js';
import type { PromptRow } from '../../src/server/db/promptsRepo.js';
import { emptyOverrides } from '../../src/shared/promptRules.js';

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

const VISION = 'glm-ocr';
const ANALYSIS = 'llama3.2';
const MARKER = 'Prompt of the workflow Later-7731';

/**
 * Paperless-ngx mode with the analysis on the mock's Ollama API and the vision OCR on `visionUrl`
 * (default: the same server, so OCR and analysis may take turns). `onVision` runs for every page
 * request, with its number (1, 2 …). `ollama`: what GET /api/ps answers. `swaps` (default): Ollama
 * holds one model at a time; a first document (9), read and analysed in one go, shows that, then the
 * requests are forgotten. `keepsBoth`: both models stay loaded.
 */
async function harness(
  opts: { visionUrl?: (llmUrl: string) => string; onVision?: (n: number) => void; ollama?: 'swaps' | 'keepsBoth' } = {},
): Promise<Harness> {
  h = await createHarness({ aiProvider: 'ollama', config: { processing: { concurrency: 1 } } });
  h.llm.opts.ollamaLoaded = opts.ollama === 'keepsBoth' ? 'all' : 'last';
  h.ctx.config.update({
    ocr: { enabled: true, mode: 'always', engine: 'vision', vision: { provider: 'ollama', url: (opts.visionUrl ?? ((u) => u))(h.llm.url), model: VISION } },
  });
  let pages = 0;
  h.llm.reply((req: ChatRequestInfo) => {
    if (req.body.model === VISION) {
      pages++;
      opts.onVision?.(pages);
      return `Rechnung Nr. ${4710 + pages} der Stadtwerke Musterstadt über 106,72 EUR vom 03.11.2026`;
    }
    return analysisJson({ title: 'Stromrechnung', correspondent: 'Stadtwerke Musterstadt', tags: ['Rechnung'] });
  });
  for (const id of [1, 2, 3]) addScan(h, id);
  if (!opts.visionUrl && opts.ollama !== 'keepsBoth') {
    // The first document is read and analysed in one go; Ollama then shows that it unloaded the vision model.
    const hh = h;
    addScan(hh, 9);
    hh.engine.enqueue(9, { source: 'scan' });
    await hh.engine.drain(20_000);
    await expect.poll(() => hh.engine.status().rounds, { timeout: 5000 }).not.toBeNull();
    expect(sequence(hh)).toBe('VA');
    hh.llm.clearRequests();
    pages = 0;
  }
  return h;
}

function addScan(hh: Harness, id: number): void {
  hh.paperless.addDocument({ id, title: `scan-${id}.pdf`, content: '', file: { data: makePdf([['x']]), contentType: 'application/pdf' } });
}

/** How often Paperless-AI asked Ollama which models it holds. */
const psRequests = (hh: Harness) => hh.llm.requests.filter((r) => r.path === '/api/ps').length;

/** The model of each chat request, in order: "V" for the vision model (OCR), "A" for the analysis. */
const sequence = (hh: Harness) =>
  hh.llm
    .chatRequests()
    .map((r) => (r.body?.model === VISION ? 'V' : 'A'))
    .join('');

/** The analysis requests, as text. */
const analyses = (hh: Harness) =>
  hh.llm
    .chatRequests()
    .filter((r) => r.body?.model !== VISION)
    .map((r) => JSON.stringify(r.body));

function workflowPrompt(hh: Harness): PromptRow {
  const id = hh.ctx.repos.prompts.create({ name: 'Later', useCase: 'test', prompt: MARKER });
  return hh.ctx.repos.prompts.get(id)!;
}

describe('when OCR and analysis take turns', () => {
  const cfg = (ocr: Partial<AppConfig['ocr']>, ai: Partial<AppConfig['ai']>): Pick<AppConfig, 'ai' | 'ocr'> =>
    ({
      ocr: { enabled: true, engine: 'vision', ...ocr, vision: { provider: 'ollama', url: 'http://gpu:11434', model: VISION, ...ocr.vision } },
      ai: {
        provider: 'ollama',
        ollama: { url: 'http://gpu:11434', model: ANALYSIS },
        custom: { baseUrl: 'http://gpu:11434/v1', model: ANALYSIS },
        ...ai,
      },
    }) as unknown as Pick<AppConfig, 'ai' | 'ocr'>;

  it('only with a vision model and a different analysis model on the same server', () => {
    // Same Ollama server, two models: they take turns.
    expect(ocrInRounds(cfg({}, {}))).toBe(true);
    // The same server through its OpenAI-compatible API, with another path and a slash at the end.
    expect(ocrInRounds(cfg({}, { provider: 'custom' }))).toBe(true);
    expect(ocrInRounds(cfg({ vision: { url: 'HTTP://GPU:11434/api/' } } as Partial<AppConfig['ocr']>, {}))).toBe(true);
    // The same model reads and analyses: nothing is loaded again (#1067).
    expect(ocrInRounds(cfg({}, { ollama: { url: 'http://gpu:11434', model: ` ${VISION} ` } } as Partial<AppConfig['ai']>))).toBe(false);
    // Another server, another port, a cloud provider: nothing is unloaded.
    expect(ocrInRounds(cfg({ vision: { url: 'http://other:11434' } } as Partial<AppConfig['ocr']>, {}))).toBe(false);
    expect(ocrInRounds(cfg({ vision: { url: 'http://gpu:11435' } } as Partial<AppConfig['ocr']>, {}))).toBe(false);
    expect(ocrInRounds(cfg({}, { provider: 'openai' }))).toBe(false);
    expect(ocrInRounds(cfg({}, { provider: 'anthropic' }))).toBe(false);
    // PaddleOCR runs inside Paperless-AI; OCR switched off.
    expect(ocrInRounds(cfg({ engine: 'paddle' }, {}))).toBe(false);
    expect(ocrInRounds(cfg({ enabled: false }, {}))).toBe(false);
    // An address that is not one.
    expect(ocrInRounds(cfg({ vision: { url: 'not a url' } } as Partial<AppConfig['ocr']>, {}))).toBe(false);
  });
});

describe('OCR and analysis in rounds (#1103)', () => {
  it('reads every waiting document first, then analyses them, and shows both counts', async () => {
    const hh = await harness();
    hh.engine.pause();
    for (const id of [1, 2, 3]) hh.engine.enqueue(id, { source: 'scan' });
    expect(hh.engine.status().rounds).toEqual({ phase: 'ocr', waitingForOcr: 3, waitingForAnalysis: 0 });
    hh.engine.resume();
    await hh.engine.drain(20_000);

    expect(sequence(hh)).toBe('VVVAAA');
    for (const id of [1, 2, 3]) {
      expect(hh.ctx.repos.documents.get(id)?.status).toBe('processed');
      expect(hh.paperless.docs.get(id)!.title).toBe('Stromrechnung');
    }
    // Each document was analysed with its own OCR text.
    for (const n of [4711, 4712, 4713]) expect(analyses(hh).filter((a) => a.includes(`Rechnung Nr. ${n}`))).toHaveLength(1);
    expect(hh.engine.status()).toMatchObject({ queued: 0, rounds: { phase: 'ocr', waitingForOcr: 0, waitingForAnalysis: 0 } });
  }, 30_000);

  it('reads and analyses each document in one go when the models run on different servers', async () => {
    // Another address for the same mock: for Paperless-AI another server.
    const hh = await harness({ visionUrl: (u) => u.replace('127.0.0.1', 'localhost') });
    hh.engine.pause();
    for (const id of [1, 2, 3]) hh.engine.enqueue(id, { source: 'scan' });
    expect(hh.engine.status().rounds).toBeNull();
    hh.engine.resume();
    await hh.engine.drain(20_000);
    expect(sequence(hh)).toBe('VAVAVA');
  }, 30_000);

  it('reads and analyses each document in one go while Ollama keeps both models loaded', async () => {
    const hh = await harness({ ollama: 'keepsBoth' });
    hh.engine.pause();
    for (const id of [1, 2, 3]) hh.engine.enqueue(id, { source: 'scan' });
    hh.engine.resume();
    await hh.engine.drain(20_000);
    expect(sequence(hh)).toBe('VAVAVA');
    expect(psRequests(hh)).toBeGreaterThan(0);
    expect(hh.engine.status().rounds).toBeNull();
  }, 30_000);

  it('switches to rounds once Ollama unloads a model, and back once it keeps both again', async () => {
    const hh = await harness({ ollama: 'keepsBoth' });
    for (const id of [4, 5, 6, 7]) addScan(hh, id);
    hh.engine.enqueue(1, { source: 'scan' });
    await hh.engine.drain(20_000);
    expect(hh.engine.status().rounds).toBeNull();

    // Another model took the memory: Ollama now unloads the vision model for the analysis.
    hh.llm.opts.ollamaLoaded = 'last';
    hh.engine.enqueue(2, { source: 'scan' });
    await hh.engine.drain(20_000);
    await expect.poll(() => hh.engine.status().rounds, { timeout: 5000 }).not.toBeNull();
    hh.engine.pause();
    for (const id of [3, 4, 5]) hh.engine.enqueue(id, { source: 'scan' });
    hh.engine.resume();
    await hh.engine.drain(20_000);
    expect(sequence(hh)).toBe('VAVAVVVAAA');

    // Memory again for both: the first analysis of the next round sees it, the rest goes one by one.
    hh.llm.opts.ollamaLoaded = 'all';
    hh.engine.pause();
    for (const id of [6, 7]) hh.engine.enqueue(id, { source: 'scan' });
    hh.engine.resume();
    await hh.engine.drain(20_000);
    await expect.poll(() => hh.engine.status().rounds, { timeout: 5000 }).toBeNull();
    expect(sequence(hh)).toBe('VAVAVVVAAAVVAA');
    for (const id of [1, 2, 3, 4, 5, 6, 7]) expect(hh.ctx.repos.documents.get(id)?.status).toBe('processed');
  }, 30_000);

  it('works in rounds on a shared OpenAI-compatible server, which cannot tell what it holds', async () => {
    h = await createHarness({ aiProvider: 'custom', config: { processing: { concurrency: 1 } } });
    const hh = h;
    hh.ctx.config.update({
      ocr: { enabled: true, mode: 'always', engine: 'vision', vision: { provider: 'openai', url: hh.llm.openaiUrl, model: VISION } },
    });
    hh.llm.reply((req: ChatRequestInfo) =>
      req.body.model === VISION ? 'Rechnung Nr. 4711 der Stadtwerke Musterstadt über 106,72 EUR' : analysisJson({ title: 'Stromrechnung' }),
    );
    for (const id of [1, 2, 3]) addScan(hh, id);
    hh.engine.pause();
    for (const id of [1, 2, 3]) hh.engine.enqueue(id, { source: 'scan' });
    hh.engine.resume();
    await hh.engine.drain(20_000);
    expect(sequence(hh)).toBe('VVVAAA');
    expect(psRequests(hh)).toBe(0);
  }, 30_000);

  it('does a manual analysis at once, before the rest of the round', async () => {
    const hh = await harness();
    hh.paperless.addDocument({ id: 4, title: 'manual.pdf', content: '', file: { data: makePdf([['x']]), contentType: 'application/pdf' } });
    const finished: number[] = [];
    hh.engine.on('job', (id) => finished.push(id));
    hh.engine.pause();
    for (const id of [1, 2, 3]) hh.engine.enqueue(id, { source: 'scan' });
    hh.engine.enqueue(4, { source: 'manual', force: true });
    hh.engine.resume();
    await hh.engine.drain(20_000);
    // Document 4 is read and analysed in one go, then the round reads 1 to 3 and analyses them.
    expect(finished).toEqual([4, 1, 2, 3]);
    expect(sequence(hh)).toBe('VAVVVAAA');
  }, 30_000);

  it('takes over the analysis of a workflow for a document read in the round', async () => {
    let prompt: PromptRow | null = null;
    const hh = await harness({
      // While document 2 is read, document 1 waits for the analysis phase.
      onVision: (n) => {
        if (n === 2) {
          expect(hh.engine.enqueue(1, { source: 'workflow', force: true, analysis: { prompt, overrides: emptyOverrides(), workflow: 'Later' } })).toBe(false);
        }
      },
    });
    prompt = workflowPrompt(hh);
    hh.engine.pause();
    for (const id of [1, 2]) hh.engine.enqueue(id, { source: 'scan' });
    hh.engine.resume();
    await hh.engine.drain(20_000);
    expect(sequence(hh)).toBe('VVAA');
    const [first, second] = analyses(hh);
    expect(first).toContain(MARKER);
    expect(first).toContain('Rechnung Nr. 4711');
    expect(second).not.toContain(MARKER);
  }, 30_000);

  it('analyses the documents read before a restart without reading them again', async () => {
    let stopping: Promise<void> | null = null;
    const hh = await harness({
      onVision: (n) => {
        // The server goes down while document 2 is read: document 1 waits for its analysis.
        if (n === 2) stopping = hh.engine.stop();
      },
    });
    hh.engine.pause();
    for (const id of [1, 2]) hh.engine.enqueue(id, { source: 'scan' });
    hh.engine.resume();
    await expect.poll(() => stopping !== null, { timeout: 20_000 }).toBe(true);
    await stopping;
    expect(sequence(hh)).toBe('VV');
    expect(hh.ctx.repos.documents.get(1)).toBeUndefined();

    // Started again: the scan finds both and analyses them with the stored OCR text.
    hh.paperless.docs.delete(3);
    hh.engine.start(false);
    await hh.engine.scan();
    await hh.engine.drain(20_000);
    expect(sequence(hh)).toBe('VVAA');
    for (const id of [1, 2]) expect(hh.ctx.repos.documents.get(id)?.status).toBe('processed');
    for (const n of [4711, 4712]) expect(analyses(hh).filter((a) => a.includes(`Rechnung Nr. ${n}`))).toHaveLength(1);
  }, 30_000);
});

describe('an analysis requested for a waiting document', () => {
  it('is done by the queued job, also when the intake option skipped the analysis', async () => {
    const hh = await harness({ visionUrl: (u) => u.replace('127.0.0.1', 'localhost') });
    const prompt = workflowPrompt(hh);
    hh.engine.pause();
    expect(hh.engine.enqueue(1, { source: 'scan', analyze: false })).toBe(true);
    expect(hh.engine.enqueue(1, { source: 'workflow', force: true, analysis: { prompt, overrides: emptyOverrides(), workflow: 'Later' } })).toBe(false);
    hh.engine.enqueue(2, { source: 'scan', analyze: false });
    hh.engine.resume();
    await hh.engine.drain(20_000);
    expect(hh.ctx.repos.documents.get(1)?.status).toBe('processed');
    expect(analyses(hh)).toHaveLength(1);
    expect(analyses(hh)[0]).toContain(MARKER);
    // Without the request: stored and read, not analysed.
    expect(hh.ctx.repos.documents.get(2)).toMatchObject({ status: 'skipped', reason: ANALYSIS_SKIPPED_REASON });
  }, 30_000);

  it('is done by the running job when it comes before the analysis, and dropped after', async () => {
    let prompt: PromptRow | null = null;
    const hh = await harness({
      visionUrl: (u) => u.replace('127.0.0.1', 'localhost'),
      // Document 1 is being read (a document.added workflow would ask now).
      onVision: (n) => {
        if (n === 1) hh.engine.enqueue(1, { source: 'workflow', force: true, analysis: { prompt, overrides: emptyOverrides(), workflow: 'Later' } });
      },
    });
    prompt = workflowPrompt(hh);
    hh.engine.enqueue(1, { source: 'scan', analyze: false });
    await hh.engine.drain(20_000);
    expect(hh.ctx.repos.documents.get(1)?.status).toBe('processed');
    expect(analyses(hh)).toEqual([expect.stringContaining(MARKER)]);

    // During its analysis ("after the analysis" workflows run then): no second analysis.
    hh.llm.reply((req: ChatRequestInfo) => {
      if (req.body.model !== VISION) hh.engine.enqueue(2, { source: 'workflow', force: true, analysis: { prompt, overrides: emptyOverrides(), workflow: 'Later' } });
      return analysisJson({ title: 'Zweites Dokument' });
    });
    hh.paperless.addDocument({ id: 2, title: 'text.pdf', content: 'Sehr geehrte Damen und Herren, anbei die Abrechnung für Oktober. Mit freundlichen Grüßen' });
    hh.ctx.config.update({ ocr: { mode: 'missing' } });
    hh.engine.enqueue(2, { source: 'scan' });
    await hh.engine.drain(20_000);
    expect(analyses(hh)).toHaveLength(2);
    expect(hh.engine.queueLength).toBe(0);
  }, 30_000);
});
