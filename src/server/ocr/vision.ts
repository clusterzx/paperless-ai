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
import type { AppConfig } from '../config/schema.js';
import { HttpError, request } from '../util/http.js';
import { renderPages, type RenderOptions } from './render.js';
import type { OcrEngine, OcrProgress, OcrResult } from './runner.js';
import type { RawImage } from './image.js';
import type { OcrPageSummary } from './worker.js';
import { trimEnd } from '../util/trim.js';

export type VisionSettings = AppConfig['ocr']['vision'];

/** The instruction for each page when none is set. */
export const DEFAULT_VISION_PROMPT =
  'Transcribe all text on this page exactly as it is written, in reading order. Keep the original language, numbers, dates and line breaks. Do not translate, correct, summarise or explain anything. Output only the text.';

/** Longest side of a page image: enough for print, small enough for the image limits of the models. */
const MAX_SIDE = 2200;
/** Most text a page may produce (tokens). */
const MAX_TOKENS = 8192;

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

async function toPng(image: RawImage): Promise<string> {
  const sharp = (await import('sharp')).default;
  const png = await sharp(Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength), {
    raw: { width: image.width, height: image.height, channels: 3 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();
  return png.toString('base64');
}

/** The address without slashes at the end. */
export function base(url: string): string {
  return trimEnd(url.trim());
}

/**
 * Parameters an OpenAI-compatible server refused for a model, per address and model: OpenAI's
 * reasoning models take no temperature but the default and want max_completion_tokens.
 */
const refused = new Map<string, { temperature?: boolean; maxTokens?: boolean }>();

function refusedParameter(err: unknown): 'temperature' | 'maxTokens' | null {
  if (!(err instanceof HttpError) || err.status !== 400) return null;
  const text = `${err.message} ${typeof err.body === 'string' ? err.body : JSON.stringify(err.body ?? '')}`;
  if (/max_tokens/.test(text)) return 'maxTokens';
  if (/temperature/.test(text)) return 'temperature';
  return null;
}

/** Read the text of one page image (PNG, base64) with the model. */
export async function readPageImage(v: VisionSettings, pngBase64: string, signal?: AbortSignal): Promise<string> {
  if (!v.url.trim() || !v.model.trim())
    throw new Error('The vision model for OCR is not set up (address and model, Settings → OCR)');
  const prompt = v.prompt.trim() || DEFAULT_VISION_PROMPT;
  const timeoutMs = v.timeoutSeconds * 1000;
  try {
    if (v.provider === 'ollama') {
      const res = await request<{ message?: { content?: string }; error?: string }>(
        `${base(v.url).replace(/\/api$/, '')}/api/chat`,
        {
          method: 'POST',
          body: {
            model: v.model.trim(),
            stream: false,
            messages: [{ role: 'user', content: prompt, images: [pngBase64] }],
            options: { temperature: v.temperature, num_predict: MAX_TOKENS },
          },
          timeoutMs,
          signal,
        },
      );
      return cleanVisionText(res?.message?.content ?? '');
    }
    const endpoint = /\/chat\/completions$/.test(base(v.url)) ? base(v.url) : `${base(v.url)}/chat/completions`;
    const key = `${endpoint}\n${v.model.trim()}`;
    let res: { choices?: { message?: { content?: string | { type: string; text?: string }[] } }[] } | undefined;
    for (let attempt = 0; ; attempt++) {
      const skip = refused.get(key) ?? {};
      try {
        res = await request(endpoint, {
          method: 'POST',
          headers: v.apiKey.trim() ? { authorization: `Bearer ${v.apiKey.trim()}` } : {},
          body: {
            model: v.model.trim(),
            ...(skip.temperature ? {} : { temperature: v.temperature }),
            ...(skip.maxTokens ? { max_completion_tokens: MAX_TOKENS } : { max_tokens: MAX_TOKENS }),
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
        if (!param || skip[param] || attempt >= 2) throw err;
        refused.set(key, { ...skip, [param]: true });
      }
    }
    const content = res?.choices?.[0]?.message?.content;
    return cleanVisionText(Array.isArray(content) ? content.map((c) => c.text ?? '').join('') : (content ?? ''));
  } catch (err) {
    if (err instanceof HttpError && err.status === 404 && v.provider === 'ollama') {
      throw new Error(
        `Ollama does not know the model "${v.model.trim()}" - pull it there first (ollama pull ${v.model.trim()})`,
        { cause: err },
      );
    }
    throw err;
  }
}

export class VisionOcrEngine implements OcrEngine {
  constructor(private readonly settings: VisionSettings) {}

  get provider(): string {
    return this.settings.model.trim() || 'vision';
  }

  async run(bytes: Uint8Array, render: RenderOptions, onProgress?: OcrProgress, signal?: AbortSignal): Promise<OcrResult> {
    const started = Date.now();
    const pages: OcrPageSummary[] = [];
    let total = 0;
    for await (const page of renderPages(bytes, { ...render, maxSide: MAX_SIDE })) {
      signal?.throwIfAborted();
      total = page.total;
      const count = render.maxPages > 0 ? Math.min(total, render.maxPages) : total;
      onProgress?.(page.index + 1, count);
      const t0 = Date.now();
      const text = await readPageImage(this.settings, await toPng(page.image), signal);
      pages.push({
        text,
        lines: text ? text.split('\n').filter((l) => l.trim()).length : 0,
        // No positions: no text layer for a searchable PDF.
        layout: { lines: [], textChars: page.textChars },
        meanScore: 0,
        rotation: 0,
        width: page.image.width,
        height: page.image.height,
        ms: Date.now() - t0,
      });
    }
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

/** Send a small printed test page to the model and show what it reads. */
export async function testVision(
  v: VisionSettings,
  signal?: AbortSignal,
): Promise<{ ok: boolean; message: string; text?: string; ms?: number }> {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([420, 200]);
  TEST_LINES.forEach((line, i) => page.drawText(line, { x: 30, y: 160 - i * 34, size: i === 0 ? 18 : 15, font }));
  const started = Date.now();
  try {
    let text = '';
    for await (const p of renderPages(await doc.save(), { dpi: 200, maxPages: 1, maxSide: MAX_SIDE })) {
      text = await readPageImage(v, await toPng(p.image), signal);
    }
    const ms = Date.now() - started;
    const ok = text.includes('4711') && /1\.234,56/.test(text);
    return {
      ok,
      message: ok
        ? `The model read the test page in ${(ms / 1000).toFixed(1)} s`
        : 'The model answered, but did not read the test page correctly - see its answer',
      text: text.slice(0, 2000),
      ms,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
