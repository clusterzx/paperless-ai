/**
 * OCR with a vision language model (#1055): every page is rendered as an image and sent to a model
 * on another server - Ollama (/api/chat) or an OpenAI-compatible API (/chat/completions: vLLM,
 * llama.cpp, LM Studio, OpenRouter, OpenAI …) - which writes down its text.
 *
 * Text only: a model gives no positions of the lines, so there is no text layer for a searchable
 * PDF from it, and the OCR API server keeps using PaddleOCR. Whether the text replaces the existing
 * one is decided by the same quality check as for PaddleOCR (models tend to produce clean-looking
 * text with invented or "corrected" numbers; the check keeps a better text that is already there).
 */
import { createHash } from 'node:crypto';
import { DEFAULT_VISION_OUTPUT_TOKENS, type AppConfig } from '../config/schema.js';
import { ollamaContextSize } from '../ai/factory.js';
import { HttpError, request, sleep } from '../util/http.js';
import { renderPages, type RenderOptions } from './render.js';
import type { OcrEngine, OcrProgress, OcrResult } from './runner.js';
import type { RawImage } from './image.js';
import type { OcrPageSummary } from './worker.js';
import type { StoredPage, VisionPageStore } from './visionPages.js';
import { emptyUsage, type Usage } from '../ai/types.js';
import { trimEnd } from '../util/trim.js';
import { logger } from '../logger.js';

const log = logger.child({ module: 'ocr' });

export type VisionSettings = AppConfig['ocr']['vision'];

/** The instruction for each page when none is set. */
export const DEFAULT_VISION_PROMPT =
  'Transcribe all text on this page exactly as it is written, in reading order. Keep the original language, numbers, dates and line breaks. Do not translate, correct, summarise or explain anything. Output only the text.';

/**
 * Room for the text in the context of a page request: a dense A4 page needs less than 3,000 tokens,
 * so up to the default limit 3,072 (the context stays as it was); a higher limit gets its full room
 * (#1158), a lower one only what it may write.
 */
export function textRoom(maxOutputTokens: number): number {
  return maxOutputTokens > DEFAULT_VISION_OUTPUT_TOKENS ? maxOutputTokens : Math.min(maxOutputTokens, 3072);
}

/** The limit of a page (tokens): from the settings, the default for settings stored before it. */
const outputLimit = (v: VisionSettings) => v.maxOutputTokens || DEFAULT_VISION_OUTPUT_TOKENS;

/** The log line when a page was cut off at the limit. */
const cutOff = (v: VisionSettings) =>
  `${v.model.trim()}: the text of a page was cut off at ${outputLimit(v)} tokens - raise "Max. text per page" (Settings → OCR, OCR_VISION_MAX_OUTPUT_TOKENS)`;

/** The automatic size reduction stops here: below it, ordinary print gets hard to read. */
const MIN_SIDE = 1000;

/**
 * Context (num_ctx) of the page requests on Ollama for pages of at most `side` px: the image of an
 * A4 page that large (about one token per 28 × 28 px, as glm-ocr and Qwen-VL count), the
 * instruction and the room for the text (textRoom), rounded up to 2,048. Without it Ollama takes its
 * default (often 4096) and cuts off dense pages; much more only costs GPU memory. It follows the size
 * limit, not the size of each page: a different num_ctx makes Ollama load the model again.
 */
export function visionContext(side: number, maxOutputTokens = DEFAULT_VISION_OUTPUT_TOKENS): number {
  const imageTokens = Math.ceil((side * Math.round(side / Math.SQRT2)) / 784);
  return Math.ceil((imageTokens + 300 + textRoom(maxOutputTokens)) / 2048) * 2048;
}

/**
 * The fixed num_ctx of the analysis when it uses the same model on the same Ollama server (else 0):
 * the page requests then take it, so that Ollama does not load the model again for every switch.
 */
export function sharedOllamaContext(ai: AppConfig['ai'], v: VisionSettings): number {
  const server = (url: string) =>
    base(url)
      .replace(/\/api$/, '')
      .toLowerCase();
  if (v.provider !== 'ollama' || ai.provider !== 'ollama') return 0;
  if (server(ai.ollama.url) !== server(v.url) || ai.ollama.model.trim() !== v.model.trim()) return 0;
  return ollamaContextSize(ai);
}

/**
 * The vision model of the OCR and a different analysis model run on the same server (host and port,
 * Ollama or OpenAI-compatible, #1103). A server that cannot keep both in memory loads one of them
 * for every document, so the processing reads the waiting documents first and analyses them after,
 * in rounds. On different servers, or with the same model, nothing has to be loaded again.
 */
export function ocrInRounds(cfg: Pick<AppConfig, 'ai' | 'ocr'>): boolean {
  const o = cfg.ocr;
  if (!o.enabled || o.engine !== 'vision' || !o.vision.model.trim()) return false;
  const ai = cfg.ai;
  const analysis =
    ai.provider === 'ollama'
      ? { url: ai.ollama.url, model: ai.ollama.model }
      : ai.provider === 'custom'
        ? { url: ai.custom.baseUrl, model: ai.custom.model }
        : null;
  if (!analysis || analysis.model.trim() === o.vision.model.trim()) return false;
  const host = (url: string): string | null => {
    try {
      return new URL(base(url)).host.toLowerCase() || null;
    } catch {
      return null;
    }
  };
  const server = host(analysis.url);
  return server !== null && server === host(o.vision.url);
}

/**
 * The Ollama server that the OCR and the analysis share (see ocrInRounds), to ask which models it
 * holds. Null without a shared server, or when neither side speaks to it as Ollama (an
 * OpenAI-compatible server cannot tell).
 */
export function sharedOllamaServer(cfg: Pick<AppConfig, 'ai' | 'ocr'>): { url: string; apiKey: string } | null {
  if (!ocrInRounds(cfg)) return null;
  const root = (url: string) => base(url).replace(/\/api$/, '');
  if (cfg.ocr.vision.provider === 'ollama') return { url: root(cfg.ocr.vision.url), apiKey: cfg.ocr.vision.apiKey.trim() };
  if (cfg.ai.provider === 'ollama') return { url: root(cfg.ai.ollama.url), apiKey: '' };
  return null;
}

/** "glm-ocr" and "glm-ocr:latest" are the same model to Ollama. */
const ollamaName = (name: string) => {
  const n = name.trim().toLowerCase();
  return n.includes(':') ? n : `${n}:latest`;
};

/**
 * Whether Ollama holds the model in memory right now (GET /api/ps); null when it cannot tell (an
 * old Ollama, the server cannot be reached).
 */
export async function ollamaHolds(server: { url: string; apiKey: string }, model: string): Promise<boolean | null> {
  try {
    const res = await request<{ models?: { name?: string; model?: string }[] }>(`${server.url}/api/ps`, {
      headers: server.apiKey ? { authorization: `Bearer ${server.apiKey}` } : {},
      timeoutMs: 5000,
    });
    const wanted = ollamaName(model);
    return (res.models ?? []).some((m) => [m.name, m.model].some((n) => typeof n === 'string' && ollamaName(n) === wanted));
  } catch {
    return null;
  }
}

/** The model ran out of memory on a page or gave no complete answer: a smaller image may work. */
export class PageTooLargeError extends Error {}

/** Errors of a server whose GPU had too little memory for the image (Ollama, llama.cpp, vLLM). */
const OUT_OF_MEMORY =
  /out of memory|cudaMalloc|failed to allocate|insufficient memory|OutOfMemory|runner process has terminated|unexpectedly stopped/i;
/** Errors of an OpenAI-compatible server whose context is too small for the request (vLLM, llama.cpp). */
const CONTEXT_TOO_SMALL =
  /maximum context length|exceeds? the (?:available )?context|exceed_context_size|context (?:length|size|window) (?:is |was )?exceeded|prompt is too long|too many tokens/i;

/** The model's answer without Markdown fences and a leading "Here is the text:". */
export function cleanVisionText(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n').trim();
  const fenced = /^```[\w-]*\n([\s\S]*?)\n?```$/.exec(text);
  if (fenced) text = fenced[1];
  text = text.replace(/^(?:here is|here's|sure[,!]?|below is|the text (?:on|of) (?:the|this) (?:page|image))[^\n]*:\s*\n+/i, '');
  // Markdown emphasis and heading marks are no part of the document.
  text = text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1');
  return text.trim();
}

/** The page as PNG (base64), its longest side at most `maxSide`. */
async function toPng(image: RawImage, maxSide: number): Promise<{ data: string; width: number; height: number }> {
  const sharp = (await import('sharp')).default;
  let img = sharp(Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength), {
    raw: { width: image.width, height: image.height, channels: 3 },
  });
  if (Math.max(image.width, image.height) > maxSide) img = img.resize({ width: maxSide, height: maxSide, fit: 'inside' });
  const { data, info } = await img.png({ compressionLevel: 6 }).toBuffer({ resolveWithObject: true });
  return { data: data.toString('base64'), width: info.width, height: info.height };
}

/** The address without slashes at the end. */
export function base(url: string): string {
  return trimEnd(url.trim());
}

/**
 * Parameters an OpenAI-compatible server refused for a model, per address and model: OpenAI's
 * reasoning models take no temperature but the default and want max_completion_tokens; a server
 * with a small context (vLLM, llama.cpp) refuses a token limit that does not fit next to the image.
 */
const refused = new Map<string, { temperature?: boolean; maxTokens?: boolean; noLimit?: boolean }>();

const errorText = (err: HttpError) =>
  `${err.message} ${typeof err.body === 'string' ? err.body : JSON.stringify(err.body ?? '')}`;

function refusedParameter(err: unknown): 'temperature' | 'maxTokens' | 'noLimit' | null {
  if (!(err instanceof HttpError) || err.status !== 400) return null;
  const text = errorText(err);
  if (CONTEXT_TOO_SMALL.test(text)) return 'noLimit';
  if (/max_tokens/.test(text)) return 'maxTokens';
  if (/temperature/.test(text)) return 'temperature';
  return null;
}

/** The tokens of an answered page request; none when the server does not report them. */
function usageOf(prompt: number | undefined, completion: number | undefined): Usage {
  if (!prompt && !completion) return emptyUsage();
  const [promptTokens, completionTokens] = [Math.round(prompt ?? 0), Math.round(completion ?? 0)];
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens };
}

/**
 * Read the text of one page image (PNG, base64) with the model. `numCtx`: the context of the
 * requests on Ollama (see visionContext). `onUsage`: called for every answer, also a useless one.
 */
export async function readPageImage(
  v: VisionSettings,
  pngBase64: string,
  signal?: AbortSignal,
  numCtx = visionContext(v.maxSide, outputLimit(v)),
  onUsage?: (usage: Usage) => void,
): Promise<string> {
  if (!v.url.trim() || !v.model.trim())
    throw new Error('The vision model for OCR is not set up (address and model, Settings → OCR)');
  const prompt = v.prompt.trim() || DEFAULT_VISION_PROMPT;
  const timeoutMs = v.timeoutSeconds * 1000;
  try {
    if (v.provider === 'ollama') {
      const res = await request<{
        message?: { content?: string };
        error?: string;
        done?: boolean;
        done_reason?: string;
        prompt_eval_count?: number;
        eval_count?: number;
      }>(
        `${base(v.url).replace(/\/api$/, '')}/api/chat`,
        {
          method: 'POST',
          body: {
            model: v.model.trim(),
            stream: false,
            messages: [{ role: 'user', content: prompt, images: [pngBase64] }],
            options: { temperature: v.temperature, num_predict: outputLimit(v), num_ctx: numCtx },
          },
          timeoutMs,
          signal,
        },
      );
      onUsage?.(usageOf(res?.prompt_eval_count, res?.eval_count));
      // An unfinished answer comes back when the model stopped on the page (e.g. out of memory).
      if (res?.done === false) throw new PageTooLargeError('The model gave no complete answer (see the log of Ollama)');
      if (res?.done_reason === 'length') log.warn(cutOff(v));
      return cleanVisionText(res?.message?.content ?? '');
    }
    const endpoint = /\/chat\/completions$/.test(base(v.url)) ? base(v.url) : `${base(v.url)}/chat/completions`;
    const key = `${endpoint}\n${v.model.trim()}`;
    let res:
      | {
          choices?: { message?: { content?: string | { type: string; text?: string }[] }; finish_reason?: string }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
        }
      | undefined;
    for (let attempt = 0; ; attempt++) {
      const skip = refused.get(key) ?? {};
      try {
        res = await request(endpoint, {
          method: 'POST',
          headers: v.apiKey.trim() ? { authorization: `Bearer ${v.apiKey.trim()}` } : {},
          body: {
            model: v.model.trim(),
            ...(skip.temperature ? {} : { temperature: v.temperature }),
            ...(skip.noLimit ? {} : skip.maxTokens ? { max_completion_tokens: outputLimit(v) } : { max_tokens: outputLimit(v) }),
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: prompt },
                  { type: 'image_url', image_url: { url: `data:image/png;base64,${pngBase64}` } },
                ],
              },
            ],
          },
          timeoutMs,
          signal,
        });
        break;
      } catch (err) {
        const param = refusedParameter(err);
        // Without a token limit the context is still too small: the image is too large for it.
        if (param === 'noLimit' && skip.noLimit)
          throw new PageTooLargeError(
            `The page needs more context than the server has: ${(err as Error).message.slice(0, 200)}`,
            {
              cause: err,
            },
          );
        if (!param || skip[param] || attempt >= 3) throw err;
        refused.set(key, { ...skip, [param]: true });
      }
    }
    onUsage?.(usageOf(res?.usage?.prompt_tokens, res?.usage?.completion_tokens));
    if (res?.choices?.[0]?.finish_reason === 'length') log.warn(cutOff(v));
    const content = res?.choices?.[0]?.message?.content;
    return cleanVisionText(Array.isArray(content) ? content.map((c) => c.text ?? '').join('') : (content ?? ''));
  } catch (err) {
    if (err instanceof HttpError && err.status >= 500 && OUT_OF_MEMORY.test(errorText(err))) {
      throw new PageTooLargeError(`The model ran out of memory on the page: ${err.message.slice(0, 200)}`, { cause: err });
    }
    if (err instanceof HttpError && err.timedOut) {
      throw new Error(`${err.message} - the model did not finish the page in time (Settings → OCR → Time per page)`, {
        cause: err,
      });
    }
    if (err instanceof HttpError && err.status === 404 && v.provider === 'ollama') {
      throw new Error(
        `Ollama does not know the model "${v.model.trim()}" - pull it there first (ollama pull ${v.model.trim()})`,
        { cause: err },
      );
    }
    throw err;
  }
}

/** The longest side that worked after the GPU ran out of memory, per server, model and setting (until a restart). */
const fittingSide = new Map<string, number>();

/**
 * The service keeps refusing pages for now (rate limit, overloaded, unreachable), also after waiting
 * and trying again: the document waits in the queue instead of failing, and continues after the pages
 * it has read (#1118).
 */
export class OcrServiceBusyError extends Error {
  constructor(
    message: string,
    /** How long the service asked to wait, if it said. */
    readonly retryAfterMs: number | undefined,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'OcrServiceBusyError';
  }
}

/** How a page is tried again and the pages are paced after rate limits (#1118); tests shorten it. */
export const visionRetry = {
  /** Tries of a page after the first one, on a rate limit or an error of the service. */
  retries: 5,
  /** First wait before trying a page again; doubled each time, at most `maxMs`. */
  baseMs: 5_000,
  maxMs: 120_000,
  /** A longer wait than this is left to the queue: the document waits, its pages read so far are kept. */
  waitLimitMs: 5 * 60_000,
  /** The pause between pages learned from rate limits: from, to, and halved after `calmPages` pages without one. */
  learnedMinMs: 4_000,
  learnedMaxMs: 60_000,
  calmPages: 20,
};

/**
 * Pacing per server and model, for all documents (also several at once): when the next page request
 * may start, and the pause learned from rate limits (until a restart).
 */
const pacing = new Map<string, { nextAt: number; learnedMs: number; calm: number }>();

/** Forget the learned pacing (tests). */
export function resetVisionPacing(): void {
  pacing.clear();
}

export class VisionOcrEngine implements OcrEngine {
  /** `sharedContext`: the num_ctx of the analysis on the same model and server (see sharedOllamaContext). */
  constructor(
    private readonly settings: VisionSettings,
    private readonly sharedContext = 0,
    /** Keeps the pages read so far, so that a new attempt continues after them (#1118). */
    private readonly store: VisionPageStore | null = null,
    /** Called for every answered page request, for the token statistics (#1198). */
    private readonly onUsage?: (usage: Usage, durationMs: number) => void,
  ) {}

  /** The context of the page requests for pages of at most `side` px. */
  private contextFor(side: number): number {
    const needed = visionContext(side, outputLimit(this.settings));
    return this.sharedContext >= needed ? this.sharedContext : needed;
  }

  get provider(): string {
    return this.settings.model.trim() || 'vision';
  }

  private get key(): string {
    const v = this.settings;
    // The limit sets the context on Ollama, and with it the GPU memory a page needs.
    return `${v.provider}|${base(v.url)}|${v.model.trim()}|${v.maxSide}|${outputLimit(v)}`;
  }

  /** Rate limits hold per server and model. */
  private get pace() {
    const v = this.settings;
    const key = `${v.provider}|${base(v.url)}|${v.model.trim()}`;
    let p = pacing.get(key);
    if (!p) pacing.set(key, (p = { nextAt: 0, learnedMs: 0, calm: 0 }));
    return p;
  }

  /**
   * Wait for the turn of the next page request: at least the time between pages of the settings, or
   * the pause learned from rate limits, between the starts of two requests.
   */
  private async awaitTurn(signal?: AbortSignal): Promise<void> {
    const p = this.pace;
    const gap = Math.max(this.settings.pageDelaySeconds * 1000, p.learnedMs);
    const now = Date.now();
    const start = Math.max(now, p.nextAt);
    p.nextAt = start + gap;
    if (start > now) await sleep(start - now, signal);
  }

  /** Send one page, again after a rate limit or an error of the service, waiting longer each time (#1118). */
  private async readWithRetries(png: string, side: number, page: number, signal?: AbortSignal): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      await this.awaitTurn(signal);
      try {
        const started = Date.now();
        const text = await readPageImage(this.settings, png, signal, this.contextFor(side), (usage) =>
          this.onUsage?.(usage, Date.now() - started),
        );
        const p = this.pace;
        if (p.learnedMs && ++p.calm >= visionRetry.calmPages) {
          p.learnedMs = p.learnedMs / 2 < visionRetry.learnedMinMs ? 0 : p.learnedMs / 2;
          p.calm = 0;
        }
        return text;
      } catch (err) {
        // Not the service's state: a refused request, a page too large, our own time limit.
        if (!(err instanceof HttpError) || !err.retryable || err.timedOut) throw err;
        if (err.rateLimited) {
          // The following pages go out slower.
          const p = this.pace;
          p.learnedMs = Math.min(Math.max(p.learnedMs * 2, visionRetry.learnedMinMs), visionRetry.learnedMaxMs);
          p.calm = 0;
        }
        const wait = err.retryAfterMs ?? Math.min(visionRetry.baseMs * 2 ** attempt, visionRetry.maxMs);
        const what = err.rateLimited ? `rate limit (HTTP ${err.status})` : `HTTP ${err.status || 'no answer'}`;
        if (attempt >= visionRetry.retries || wait > visionRetry.waitLimitMs) {
          if (err.rateLimited || err.unreachable) {
            throw new OcrServiceBusyError(
              `${this.provider}: ${what} on page ${page}, also after waiting - the document waits and continues after the pages read so far`,
              err.retryAfterMs,
              { cause: err },
            );
          }
          throw err;
        }
        log.warn(`${this.provider}: ${what} on page ${page} - trying again in ${Math.round(wait / 1000)} s (${attempt + 1}/${visionRetry.retries})`);
        await sleep(wait, signal);
      }
    }
  }

  /** The pages of this file read with these settings (see VisionPageStore). */
  private storeKey(bytes: Uint8Array, render: RenderOptions): string {
    const v = this.settings;
    return createHash('sha256')
      .update(bytes)
      .update(
        JSON.stringify([
          v.provider,
          base(v.url),
          v.model.trim(),
          v.prompt.trim(),
          v.temperature,
          v.maxSide,
          render.dpi,
          // Only a changed limit is part of the key: pages stored before it stay valid.
          ...(outputLimit(v) !== DEFAULT_VISION_OUTPUT_TOKENS ? [outputLimit(v)] : []),
        ]),
      )
      .digest('hex');
  }

  /**
   * Read one page; when the model runs out of memory on it (or stops without an answer), again a
   * quarter smaller, and the following pages go out at the size that worked.
   */
  private async readPage(image: RawImage, page: number, signal?: AbortSignal): Promise<{ text: string; width: number; height: number }> {
    let side = Math.min(this.settings.maxSide, fittingSide.get(this.key) ?? Infinity);
    for (;;) {
      const png = await toPng(image, side);
      try {
        const text = await this.readWithRetries(png.data, side, page, signal);
        return { text, width: png.width, height: png.height };
      } catch (err) {
        if (!(err instanceof PageTooLargeError)) throw err;
        const sent = Math.max(png.width, png.height);
        const smaller = Math.floor(sent * 0.75);
        if (smaller < MIN_SIDE) {
          throw new Error(
            `${err.message} - also at ${sent} px. Free the GPU (another model on it?) or use a model that needs less memory.`,
            {
              cause: err,
            },
          );
        }
        log.warn(`${this.provider}: ${err.message} (${png.width} × ${png.height} px) - trying again at ${smaller} px`);
        fittingSide.set(this.key, smaller);
        side = smaller;
      }
    }
  }

  async run(bytes: Uint8Array, render: RenderOptions, onProgress?: OcrProgress, signal?: AbortSignal): Promise<OcrResult> {
    const started = Date.now();
    const pages: OcrPageSummary[] = [];
    let total = 0;
    const key = this.store ? this.storeKey(bytes, render) : null;
    const before = key ? this.store!.load(key) : new Map<number, StoredPage>();
    if (this.store) this.store.prune();
    if (before.size) log.info(`${this.provider}: continuing after ${before.size} page(s) read in an earlier attempt`);
    for await (const page of renderPages(bytes, { ...render, maxSide: this.settings.maxSide })) {
      signal?.throwIfAborted();
      total = page.total;
      const count = render.maxPages > 0 ? Math.min(total, render.maxPages) : total;
      onProgress?.(page.index + 1, count);
      const t0 = Date.now();
      let read = before.get(page.index);
      if (!read) {
        read = { ...(await this.readPage(page.image, page.index + 1, signal)), ms: Date.now() - t0 };
        if (key) this.store!.save(key, page.index, read);
      }
      const { text, width, height, ms } = read;
      pages.push({
        text,
        lines: text ? text.split('\n').filter((l) => l.trim()).length : 0,
        // No positions: no text layer for a searchable PDF.
        layout: { lines: [], textChars: page.textChars },
        meanScore: 0,
        rotation: 0,
        width,
        height,
        ms,
      });
    }
    if (key) this.store!.clear(key);
    return {
      text: pages
        .map((p) => p.text)
        .join('\n\n')
        .trim(),
      pages,
      totalPages: total,
      provider: this.provider,
      durationMs: Date.now() - started,
      // A model gives no confidence.
      meanScore: null,
    };
  }

  async dispose(): Promise<void> {
    // Nothing loaded here: the model runs on its server.
  }
}

/** Text on the test page (Settings → OCR → Test): a number, a date and German umlauts. */
const TEST_LINES = [
  'Paperless-AI OCR test',
  'Rechnung Nr. 4711 vom 12.03.2026',
  'Gesamtbetrag: 1.234,56 EUR',
  'Müller & Söhne GmbH',
];

/**
 * Send a printed A4 test page to the model, at the size real pages get (resolution of the OCR
 * quality, Max. page size), and show what it reads.
 */
export async function testVision(
  v: VisionSettings,
  opts: { dpi: number; sharedContext?: number },
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string; text?: string; ms?: number }> {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  TEST_LINES.forEach((line, i) => page.drawText(line, { x: 60, y: 770 - i * 24, size: i === 0 ? 16 : 12, font }));
  const started = Date.now();
  try {
    const engine = new VisionOcrEngine(v, opts.sharedContext);
    const res = await engine.run(await doc.save(), { dpi: opts.dpi, maxPages: 1 }, undefined, signal);
    const { text, width, height } = res.pages[0];
    const ms = Date.now() - started;
    const ok = text.includes('4711') && /1\.234,56/.test(text);
    // A reduction takes a quarter off; a pixel less is rounding in the rendering.
    const reduced = Math.max(width, height) < 0.9 * Math.min(v.maxSide, (842 * opts.dpi) / 72);
    return {
      ok,
      message: ok
        ? `The model read the test page (A4, ${width} × ${height} px) in ${(ms / 1000).toFixed(1)} s` +
          (reduced ? ` - only after making it smaller: set Max. page size to ${Math.max(width, height)} px` : '')
        : 'The model answered, but did not read the test page correctly - see its answer',
      text: text.slice(0, 2000),
      ms,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
