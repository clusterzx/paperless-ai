/**
 * OCR with a vision model (#1055): pages go as images to Ollama or an OpenAI-compatible API, the
 * answer is cleaned up, the quality check decides as for PaddleOCR, and there is no text layer
 * (a model gives no positions). Against fake model servers.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  base,
  cleanVisionText,
  sharedOllamaContext,
  testVision,
  visionContext,
  VisionOcrEngine,
  type VisionSettings,
} from '../../src/server/ocr/vision.js';
import { configSchema, SECRET_MASK } from '../../src/server/config/schema.js';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf, makeScanPdf } from '../helpers/pdf.js';
import type { DocumentDetail } from '../../src/shared/api.js';

interface Seen {
  path: string;
  auth: string | undefined;
  body: Record<string, unknown>;
}

/** A model server that answers every page with the next text of `answers` (Ollama or OpenAI format). */
async function fakeModel(kind: 'ollama' | 'openai', answers: string[]) {
  const seen: Seen[] = [];
  let i = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw || '{}') as Record<string, unknown>;
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body });
      const text = answers[Math.min(i++, answers.length - 1)];
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          kind === 'ollama'
            ? { message: { role: 'assistant', content: text }, done: true }
            : { choices: [{ message: { role: 'assistant', content: text } }] },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const settings = (s: Partial<VisionSettings>): VisionSettings => ({
  provider: 'ollama',
  url: '',
  model: 'glm-ocr',
  apiKey: '',
  prompt: '',
  timeoutSeconds: 60,
  temperature: 0,
  maxSide: 2200,
  ...s,
});

/** Longest side of a PNG (base64). */
const pngSide = (b64: string) => {
  const png = Buffer.from(b64, 'base64');
  return Math.max(png.readUInt32BE(16), png.readUInt32BE(20));
};

/**
 * An Ollama server with too little GPU memory for pages larger than `limit` px: it fails like
 * Ollama with cudaMalloc out of memory (or answers unfinished, as after a crash of its runner).
 */
async function smallGpuModel(limit: number, failure: 'oom' | 'incomplete', answer = 'Seite gelesen') {
  const sides: number[] = [];
  const contexts: unknown[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw) as { messages: { images: string[] }[]; options: Record<string, unknown> };
      const side = pngSide(body.messages[0].images[0]);
      sides.push(side);
      contexts.push(body.options.num_ctx);
      if (side > limit && failure === 'oom') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error:
              'an error was encountered while running the model: cudaMalloc failed: out of memory ggml_gallocr_reserve_n_impl: failed to allocate CUDA0 buffer of size 17114295296',
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          side > limit
            ? { model: '', message: { content: '' }, done: false }
            : { model: 'glm-ocr', message: { role: 'assistant', content: answer }, done: true, done_reason: 'stop' },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, sides, contexts };
}
let closers: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const c of closers) await c();
  closers = [];
});

describe('vision model OCR', () => {
  it('takes the slashes off the end of the address, also of a long run of them', () => {
    expect([base(' http://ollama:11434/ '), base('http://llm:8000/v1///'), base('http://a')]).toEqual([
      'http://ollama:11434',
      'http://llm:8000/v1',
      'http://a',
    ]);
    const many = `${'/'.repeat(200_000)}x`;
    const started = Date.now();
    expect(base(many)).toBe(many);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('cleans up the answer of a model', () => {
    expect(cleanVisionText('```text\nRechnung 4711\n```')).toBe('Rechnung 4711');
    expect(cleanVisionText('Here is the text of the page:\n\n# Stadtwerke\n**Betrag:** 12,00 EUR')).toBe(
      'Stadtwerke\nBetrag: 12,00 EUR',
    );
    expect(cleanVisionText('  Zeile eins\r\nZeile zwei  ')).toBe('Zeile eins\nZeile zwei');
  });

  it('sends every page as an image to Ollama and joins the texts', async () => {
    const m = await fakeModel('ollama', ['```\nSeite eins: Rechnung 4711\n```', 'Seite zwei: 106,72 EUR']);
    closers.push(m.close);
    const engine = new VisionOcrEngine(settings({ url: `${m.url}/` }));
    const progress: [number, number][] = [];
    const res = await engine.run(makeScanPdf(2), { dpi: 150, maxPages: 0 }, (p, n) => progress.push([p, n]));
    expect(res).toMatchObject({
      text: 'Seite eins: Rechnung 4711\n\nSeite zwei: 106,72 EUR',
      totalPages: 2,
      provider: 'glm-ocr',
      meanScore: null,
    });
    expect(res.pages.map((p) => p.layout.lines)).toEqual([[], []]);
    expect(progress).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect(m.seen).toHaveLength(2);
    const body = m.seen[0].body as {
      model: string;
      stream: boolean;
      options: { temperature: number };
      messages: { content: string; images: string[] }[];
    };
    expect(m.seen[0].path).toBe('/api/chat');
    // A context for image and text: Ollama's default (often 4096) cuts off dense pages.
    expect(body).toMatchObject({
      model: 'glm-ocr',
      stream: false,
      options: { temperature: 0, num_ctx: 8192, num_predict: 4096 },
    });
    expect(body.messages[0].content).toMatch(/Transcribe all text/);
    expect(Buffer.from(body.messages[0].images[0], 'base64').subarray(1, 4).toString()).toBe('PNG');
  });

  it('speaks the OpenAI chat API with a key and an own prompt', async () => {
    const m = await fakeModel('openai', ['Kontoauszug März']);
    closers.push(m.close);
    const engine = new VisionOcrEngine(
      settings({
        provider: 'openai',
        url: `${m.url}/v1`,
        model: 'qwen2.5-vl',
        apiKey: 'sk-test',
        prompt: 'Text Recognition:',
        temperature: 0.3,
      }),
    );
    const res = await engine.run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    expect(res.text).toBe('Kontoauszug März');
    expect(m.seen[0]).toMatchObject({
      path: '/v1/chat/completions',
      auth: 'Bearer sk-test',
      body: { temperature: 0.3, max_tokens: 4096 },
    });
    const content = (
      m.seen[0].body as {
        temperature: number;
        messages: { content: { type: string; text?: string; image_url?: { url: string } }[] }[];
      }
    ).messages[0].content;
    expect(content[0]).toEqual({ type: 'text', text: 'Text Recognition:' });
    expect(content[1].image_url?.url).toMatch(/^data:image\/png;base64,iVBOR/);
  });

  it('leaves out parameters a model refuses (temperature, max_tokens) and remembers that', async () => {
    const seen: Record<string, unknown>[] = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        seen.push(body);
        const refuse = (message: string) => {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
        };
        if ('temperature' in body)
          return refuse(
            "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.",
          );
        if ('max_tokens' in body)
          return refuse(
            "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          );
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `Seite ${seen.length}` } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const engine = new VisionOcrEngine(settings({ provider: 'openai', url, model: 'reasoning-model' }));
    const res = await engine.run(makeScanPdf(2), { dpi: 150, maxPages: 0 });
    expect(res.pages).toHaveLength(2);
    // Page 1: refused twice, then read; page 2 goes out right away without both.
    expect(seen).toHaveLength(4);
    expect(seen[2]).not.toHaveProperty('temperature');
    expect(seen[2]).toMatchObject({ max_completion_tokens: 4096 });
    expect(seen[3]).not.toHaveProperty('temperature');
    expect(seen[3]).not.toHaveProperty('max_tokens');
  });

  it('tests the connection with a printed test page', async () => {
    const good = await fakeModel('ollama', [
      'Paperless-AI OCR test\nRechnung Nr. 4711 vom 12.03.2026\nGesamtbetrag: 1.234,56 EUR',
    ]);
    const bad = await fakeModel('ollama', ['I cannot read this image.']);
    closers.push(good.close, bad.close);
    // An A4 page at the size real pages get (here 150 dpi), so that a GPU that is too small shows up.
    expect(await testVision(settings({ url: good.url }), { dpi: 150 })).toMatchObject({
      ok: true,
      text: expect.stringContaining('4711'),
      message: expect.stringContaining('A4, 1239 × 1754 px'),
    });
    expect(pngSide((good.seen[0].body as { messages: { images: string[] }[] }).messages[0].images[0])).toBe(1754);
    expect(await testVision(settings({ url: bad.url }), { dpi: 150 })).toMatchObject({
      ok: false,
      text: 'I cannot read this image.',
    });
    expect(await testVision(settings({ url: '' }), { dpi: 150 })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/not set up/),
    });

    // Too large for the GPU: read after making it smaller, with the size to set.
    const small = await smallGpuModel(1500, 'oom', 'Rechnung Nr. 4711 vom 12.03.2026\nGesamtbetrag: 1.234,56 EUR');
    expect(await testVision(settings({ url: small.url }), { dpi: 150 })).toMatchObject({
      ok: true,
      message: expect.stringContaining('set Max. page size to 1315 px'),
    });
  });

  it('makes the page smaller when the GPU runs out of memory and keeps that size', async () => {
    const m = await smallGpuModel(1500, 'oom');
    const res = await new VisionOcrEngine(settings({ url: m.url })).run(makeScanPdf(2), { dpi: 150, maxPages: 0 });
    // Page 1 at 1754 px fails, then 1315 px; page 2 goes out at 1315 px right away.
    expect(m.sides).toEqual([1754, 1315, 1315]);
    // The context follows the size limit (2200 px, then 1315 px), not each page: one reload at most.
    expect(m.contexts).toEqual([8192, 6144, 6144]);
    expect(res.text).toBe('Seite gelesen\n\nSeite gelesen');
    expect(Math.max(res.pages[0].width, res.pages[0].height)).toBe(1315);
  });

  it('never takes an unfinished answer for an empty page', async () => {
    const m = await smallGpuModel(0, 'incomplete');
    await expect(new VisionOcrEngine(settings({ url: m.url })).run(makeScanPdf(1), { dpi: 150, maxPages: 0 })).rejects.toThrow(
      /no complete answer.*also at 1315 px/,
    );
    // 1754 px, then 1315 px; a quarter less would be below 1000 px.
    expect(m.sides).toEqual([1754, 1315]);
  });

  it('sizes the context from the page size limit and takes the one of the analysis on the same model', () => {
    expect(visionContext(2200)).toBe(8192);
    expect(visionContext(1800)).toBe(8192);
    expect(visionContext(1315)).toBe(6144);
    expect(visionContext(1000)).toBe(6144);
    expect(visionContext(3000)).toBe(12288);

    const ai = (o: Record<string, unknown>, provider = 'ollama') =>
      configSchema.shape.ai.parse({
        provider,
        ollama: { url: 'http://gpu:11434', model: 'gemma3:12b', contextSize: 16384, ...o },
      });
    const v = settings({ url: 'http://GPU:11434/api/', model: 'gemma3:12b' });
    expect(sharedOllamaContext(ai({}), v)).toBe(16384);
    expect(sharedOllamaContext(ai({ model: 'qwen3:14b' }), v)).toBe(0);
    expect(sharedOllamaContext(ai({ url: 'http://other:11434' }), v)).toBe(0);
    expect(sharedOllamaContext(ai({ contextSize: 0 }), v)).toBe(0);
    expect(sharedOllamaContext(ai({}, 'openai'), v)).toBe(0);
  });

  it('uses the context of the analysis when it is large enough, else its own', async () => {
    const m = await smallGpuModel(9999, 'oom');
    await new VisionOcrEngine(settings({ url: m.url }), 16384).run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    await new VisionOcrEngine(settings({ url: m.url }), 4096).run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    expect(m.contexts).toEqual([16384, 8192]);
  });

  it('leaves out the token limit, then makes the page smaller, when an OpenAI-compatible server has too little context', async () => {
    const seen: { side: number; limit: boolean }[] = [];
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw) as { max_tokens?: number; messages: { content: { image_url?: { url: string } }[] }[] };
        const side = pngSide(body.messages[0].content[1].image_url!.url.replace(/^data:image\/png;base64,/, ''));
        seen.push({ side, limit: 'max_tokens' in body });
        const refuse = (message: string) => {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
        };
        // vLLM: image and token limit together exceed the context; llama.cpp: the image alone does.
        if ('max_tokens' in body)
          return refuse(
            "This model's maximum context length is 4096 tokens. However, you requested 6900 tokens (2804 in the messages, 4096 in the completion).",
          );
        if (side > 1500) return refuse('the request exceeds the available context size, try increasing it');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Seite' }, finish_reason: 'stop' }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const engine = new VisionOcrEngine(settings({ provider: 'openai', url, model: 'small-context' }));
    const res = await engine.run(makeScanPdf(2), { dpi: 150, maxPages: 0 });
    expect(res.text).toBe('Seite\n\nSeite');
    expect(seen).toEqual([
      { side: 1754, limit: true },
      { side: 1754, limit: false },
      { side: 1315, limit: false },
      { side: 1315, limit: false },
    ]);
  });

  it('sends pages at most as large as set', async () => {
    const m = await fakeModel('ollama', ['Text']);
    closers.push(m.close);
    await new VisionOcrEngine(settings({ url: m.url, maxSide: 800 })).run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    expect(pngSide((m.seen[0].body as { messages: { images: string[] }[] }).messages[0].images[0])).toBe(800);
  });
});

describe('vision model OCR in the archive', () => {
  let h: Harness | null = null;
  afterEach(async () => {
    await h?.close();
    h = null;
  });

  it('reads scans with the model, never lays a text layer and keeps a better text', async () => {
    const m = await fakeModel('ollama', [
      'Rechnung Nr. 4711 der Stadtwerke Musterstadt über 106,72 EUR vom 03.11.2026, zahlbar bis 17.11.2026',
    ]);
    closers.push(m.close);
    h = await createHarness({
      archive: 'builtin',
      config: { ocr: { searchablePdf: true, engine: 'vision', vision: { provider: 'ollama', url: m.url, model: 'glm-ocr' } } },
    });
    const cookie = await h.login();
    const upload = async (name: string, data: Buffer) => {
      const res = await h!.inject({
        method: 'POST',
        url: '/api/documents/upload',
        headers: { cookie, 'content-type': 'multipart/form-data; boundary=B' },
        payload: Buffer.concat([
          Buffer.from(
            `--B\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`,
          ),
          data,
          Buffer.from('\r\n--B--\r\n'),
        ]),
      });
      return res.json().results[0].documentId as number;
    };
    const id = await upload('scan.pdf', makeScanPdf(1));
    await h.engine.drain(10_000);
    const doc = (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
    expect(doc.content).toContain('Rechnung Nr. 4711');
    // No positions, no searchable PDF.
    expect(doc.has_archive).toBeFalsy();
    expect(h.ctx.repos.ocr.result(id)).toMatchObject({ provider: 'glm-ocr', mean_score: null, pdf: null });
    expect((await h.inject({ method: 'GET', url: '/api/ocr/status', headers: { cookie } })).json()).toMatchObject({
      engine: 'vision',
      provider: 'glm-ocr',
    });
    // The history names the model, not PaddleOCR.
    const activity = (await h.inject({ method: 'GET', url: `/api/documents/${id}/activity`, headers: { cookie } })).json() as {
      kind: string;
      actor: string | null;
    }[];
    expect(activity.find((a) => a.kind === 'ocr')).toMatchObject({ actor: 'glm-ocr' });

    // A document with a good text of its own keeps it when the model reads less.
    m.seen.length = 0;
    const good =
      'Mietvertrag zwischen Erika Mustermann und der Wohnbau GmbH über die Wohnung in der Musterstraße 1, Beginn 01.04.2024, Kaltmiete 850,00 EUR monatlich.';
    const id2 = await upload('vertrag.pdf', makePdf([[good]]));
    await h.engine.drain(10_000);
    const weak = await fakeModel('ollama', ['Mietv']);
    closers.push(weak.close);
    h.ctx.config.update({ ocr: { vision: { url: weak.url } } });
    const run = await h.inject({ method: 'POST', url: '/api/ocr/run', headers: { cookie }, payload: { ids: [id2] } });
    expect(run.statusCode, run.body).toBe(200);
    await h.engine.drain(10_000);
    expect(weak.seen).toHaveLength(1);
    expect(h.ctx.repos.ocr.result(id2)).toMatchObject({ provider: 'glm-ocr', kept_original: 1 });
    expect(
      ((await h.inject({ method: 'GET', url: `/api/documents/${id2}`, headers: { cookie } })).json() as DocumentDetail).content,
    ).toContain('Kaltmiete 850,00 EUR');
  }, 30_000);

  it('tests the settings with the stored key when the form shows it masked', async () => {
    const m = await fakeModel('openai', ['Rechnung Nr. 4711 vom 12.03.2026\nGesamtbetrag: 1.234,56 EUR']);
    closers.push(m.close);
    h = await createHarness({ config: { ocr: { vision: { apiKey: 'sk-stored' } } } });
    const cookie = await h.login();
    const res = await h.inject({
      method: 'POST',
      url: '/api/settings/test-ocr-vision',
      headers: { cookie },
      payload: { vision: { provider: 'openai', url: `${m.url}/v1`, model: 'gpt-4o-mini', apiKey: SECRET_MASK } },
    });
    expect(res.json()).toMatchObject({ ok: true });
    expect(m.seen[0].auth).toBe('Bearer sk-stored');
  });
});
