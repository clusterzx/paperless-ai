/**
 * #1158: the most text a vision model may write for one page (Settings → OCR → Max. text per page,
 * OCR_VISION_MAX_OUTPUT_TOKENS). Default 4096 as before; a higher limit reaches both providers,
 * grows the context on Ollama and is named when a page is cut off. Against fake model servers.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The log is silent in tests; this file reads the warning about a cut-off page from it.
vi.hoisted(() => {
  process.env.LOG_LEVEL = 'warn';
});

import { resetVisionPacing, visionContext, VisionOcrEngine, type VisionSettings } from '../../src/server/ocr/vision.js';
import { VisionPageStore } from '../../src/server/ocr/visionPages.js';
import { HttpError } from '../../src/server/util/http.js';
import { configSchema, DEFAULT_VISION_OUTPUT_TOKENS } from '../../src/server/config/schema.js';
import { configFromEnv } from '../../src/server/config/legacy.js';
import { ConfigStore } from '../../src/server/config/store.js';
import { logBuffer } from '../../src/server/logger.js';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';
import { makeScanPdf } from '../helpers/pdf.js';

const settings = (s: Partial<VisionSettings>): VisionSettings => ({
  ...configSchema.shape.ocr.parse({}).vision,
  model: 'glm-ocr',
  ...s,
});

/** A model server that stops every page at its limit and keeps the requests. */
async function cuttingModel(kind: 'ollama' | 'openai', refuseMaxTokens = false) {
  const seen: Record<string, unknown>[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>;
      seen.push(body);
      if (refuseMaxTokens && 'max_tokens' in body) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message:
                "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
            },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          kind === 'ollama'
            ? { message: { role: 'assistant', content: 'Register A bis K' }, done: true, done_reason: 'length' }
            : { choices: [{ message: { role: 'assistant', content: 'Register A bis K' }, finish_reason: 'length' }] },
        ),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const cutOffWarnings = () => logBuffer.list({ level: 'warn', search: 'cut off' }).map((e) => e.msg);

let closers: (() => Promise<unknown>)[] = [];
let h: Harness | undefined;
let stdout: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  resetVisionPacing();
  logBuffer.clear();
  // Keep the warnings out of the test output; they still reach the log buffer.
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterEach(async () => {
  stdout?.mockRestore();
  for (const c of closers) await c();
  closers = [];
  await h?.close();
  h = undefined;
});

describe('vision OCR: text limit per page (#1158)', () => {
  it('keeps 4096 tokens and the context of before by default', async () => {
    expect(DEFAULT_VISION_OUTPUT_TOKENS).toBe(4096);
    expect(configSchema.shape.ocr.parse({}).vision.maxOutputTokens).toBe(4096);
    // Settings stored before the limit existed get the default.
    expect(configSchema.shape.ocr.parse({ vision: { maxSide: 1800 } }).vision.maxOutputTokens).toBe(4096);

    const m = await cuttingModel('ollama');
    await new VisionOcrEngine(settings({ url: m.url })).run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    expect(m.seen[0]).toMatchObject({ options: { num_predict: 4096, num_ctx: 8192 } });
    expect(cutOffWarnings()).toEqual([
      'glm-ocr: the text of a page was cut off at 4096 tokens - raise "Max. text per page" (Settings → OCR, OCR_VISION_MAX_OUTPUT_TOKENS)',
    ]);
  });

  it('sends a higher limit to Ollama with a context large enough for it, and names it when a page is cut off', async () => {
    const m = await cuttingModel('ollama');
    const v = settings({ url: m.url, maxOutputTokens: 8192, timeoutSeconds: 360 });
    const res = await new VisionOcrEngine(v).run(makeScanPdf(2), { dpi: 150, maxPages: 0 });
    // A cut-off page keeps the text it has; only the log tells.
    expect(res.text).toBe('Register A bis K\n\nRegister A bis K');
    expect(m.seen).toHaveLength(2);
    for (const body of m.seen) expect(body).toMatchObject({ options: { num_predict: 8192, num_ctx: 14336 } });
    expect(cutOffWarnings()).toHaveLength(2);
    expect(cutOffWarnings()[0]).toMatch(/cut off at 8192 tokens - raise "Max\. text per page"/);
  });

  it('sizes the Ollama context from the page size and the limit', async () => {
    // Up to the default the room for the text stays 3,072 tokens, as before.
    expect(visionContext(2200)).toBe(8192);
    expect(visionContext(2200, 4096)).toBe(8192);
    expect(visionContext(1315, 4096)).toBe(6144);
    // A higher limit gets its full room: image (about 4,370 tokens at 2200 px) + instruction + limit.
    expect(visionContext(2200, 8192)).toBe(14336);
    expect(visionContext(2200, 16384)).toBe(22528);
    expect(visionContext(1315, 8192)).toBe(10240);
    // A lower one only what it may write.
    expect(visionContext(2200, 1024)).toBe(6144);

    // The context of the analysis on the same model is taken only when it holds the limit too.
    const m = await cuttingModel('ollama');
    const v = settings({ url: m.url, maxOutputTokens: 8192 });
    await new VisionOcrEngine(v, 16384).run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    await new VisionOcrEngine(v, 8192).run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    expect(m.seen.map((b) => (b.options as { num_ctx: number }).num_ctx)).toEqual([16384, 14336]);
  });

  it('sends the limit to OpenAI-compatible servers, also as max_completion_tokens', async () => {
    const m = await cuttingModel('openai');
    await new VisionOcrEngine(settings({ provider: 'openai', url: `${m.url}/v1`, maxOutputTokens: 8192 })).run(makeScanPdf(1), {
      dpi: 150,
      maxPages: 0,
    });
    expect(m.seen[0]).toMatchObject({ max_tokens: 8192 });
    expect(cutOffWarnings()[0]).toMatch(/^glm-ocr: the text of a page was cut off at 8192 tokens/);

    const r = await cuttingModel('openai', true);
    await new VisionOcrEngine(
      settings({ provider: 'openai', url: `${r.url}/v1`, model: 'reasoning-model', maxOutputTokens: 6000 }),
    ).run(makeScanPdf(1), { dpi: 150, maxPages: 0 });
    expect(r.seen).toHaveLength(2);
    expect(r.seen[1]).toMatchObject({ max_completion_tokens: 6000 });
    expect(r.seen[1]).not.toHaveProperty('max_tokens');
  });

  it('keeps the pages read before the update, and reads them anew with another limit', async () => {
    const dir = makeTempDir();
    const store = new VisionPageStore(dir);
    let broken = true;
    let requests = 0;
    const server = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        requests++;
        res.writeHead(broken && requests === 2 ? 400 : 200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify(
            broken && requests === 2
              ? { error: { message: 'bad request' } }
              : { choices: [{ message: { role: 'assistant', content: `Text ${requests}` } }] },
          ),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const v = settings({ provider: 'openai', url });
    const scan = makeScanPdf(2);
    const opts = { dpi: 150, maxPages: 0 };

    expect(await new VisionOcrEngine(v, 0, store).run(scan, opts).catch((e: unknown) => e)).toBeInstanceOf(HttpError);
    // With the default limit the kept pages have the name they had before the limit existed (#1118),
    // so pages read before the update still count.
    const before = createHash('sha256')
      .update(scan)
      .update(JSON.stringify(['openai', url, 'glm-ocr', '', 0, 2200, 150]))
      .digest('hex');
    expect(fs.readdirSync(dir)).toEqual([`${before}.json`]);

    // A higher limit is set because pages were cut off: those pages are read again, not taken over.
    broken = false;
    const res = await new VisionOcrEngine({ ...v, maxOutputTokens: 8192 }, 0, store).run(scan, opts);
    expect(requests).toBe(4);
    expect(res.text).toBe('Text 3\n\nText 4');
    // The same settings as before continue after the kept page: only the second page is sent.
    requests = 10;
    const again = await new VisionOcrEngine(v, 0, store).run(scan, opts);
    expect(requests).toBe(11);
    expect(again.text).toBe('Text 1\n\nText 11');
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads OCR_VISION_MAX_OUTPUT_TOKENS and ignores invalid values', () => {
    expect(configFromEnv({ OCR_VISION_MAX_OUTPUT_TOKENS: '8192' }).values.ocr).toEqual({ vision: { maxOutputTokens: 8192 } });
    expect(configFromEnv({ OCR_VISION_MAX_OUTPUT_TOKENS: 'lots' }).values.ocr).toBeUndefined();

    const store = (value: string) => ConfigStore.load(makeTempDir(), { OCR_VISION_MAX_OUTPUT_TOKENS: value });
    const set = store('8192');
    expect(set.current.ocr.vision.maxOutputTokens).toBe(8192);
    // Locked in the web interface, as every value from the environment.
    expect(set.lockedPaths['ocr.vision.maxOutputTokens']).toBe('OCR_VISION_MAX_OUTPUT_TOKENS');
    // Not a positive number of at least 256: the default stays, and the variable is not shown as locked.
    for (const bad of ['0', '-100', '100', '100000']) {
      const s = store(bad);
      expect(s.current.ocr.vision.maxOutputTokens).toBe(4096);
      expect(s.lockedPaths).not.toHaveProperty('ocr.vision.maxOutputTokens');
    }
  });

  it('is set in the settings and refuses values out of range', async () => {
    h = await createHarness();
    const cookie = await h.login();
    const put = (maxOutputTokens: unknown) =>
      h!.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { cookie },
        payload: { config: { ocr: { vision: { maxOutputTokens } } } },
      });
    expect((await put(8192)).statusCode).toBe(200);
    expect(h.ctx.cfg.ocr.vision.maxOutputTokens).toBe(8192);
    for (const bad of [0, -1, 1.5, 100, 40000]) expect((await put(bad)).statusCode).toBe(400);
    expect(h.ctx.cfg.ocr.vision.maxOutputTokens).toBe(8192);
    // The time per page stays a setting of its own.
    expect(h.ctx.cfg.ocr.vision.timeoutSeconds).toBe(180);
  });
});
