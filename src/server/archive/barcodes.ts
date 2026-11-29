/**
 * Barcodes on scanned documents (built-in archive), as in Paperless-ngx:
 *
 * - **Separator pages** (default text `PATCHT`, a "patch code" sheet put between documents) split a
 *   scanned stack into documents; the separator pages are removed unless they are to be kept.
 * - **ASN barcodes** (`ASN00042`) set the archive serial number of the document they are on; with
 *   splitting on, a page with an ASN barcode also starts a new document (the label on its first page).
 * - **TAG barcodes** (`TAG:Invoice`) add tags.
 *
 * Barcodes on a separator page belong to the document that follows. The pages are read in a worker
 * thread (barcodeWorker.ts).
 */
import { Worker } from 'node:worker_threads';
import type { AppConfig } from '../config/schema.js';
import type { FoundBarcode } from './barcodeWorker.js';
import { logger } from '../logger.js';

const log = logger.child({ module: 'barcodes' });

export type { FoundBarcode };
export type BarcodeSettings = AppConfig['archive']['builtin']['barcodes'];

/** One document of a scanned file: its pages (0-based, in order) and what its barcodes say. */
export interface BarcodePart {
  pages: number[];
  asn: number | null;
  tags: string[];
}

export interface BarcodePlan {
  /** The documents to store (one, when nothing splits). */
  parts: BarcodePart[];
  /** Whether the file has to be rebuilt (split, or separator pages removed). */
  changed: boolean;
  /** Barcodes found, for the log. */
  found: FoundBarcode[];
}

/** Rendering width of the pages (about 240 dpi for A4 – enough for 1D codes of a label printer). */
const RENDER_WIDTH = 2000;
const TIMEOUT_MS = 180_000;

export const barcodesOn = (b: BarcodeSettings) => b.split || b.asn || b.tags;

/** Read the barcodes of a PDF or image (in a worker thread). */
export function readFileBarcodes(
  bytes: Uint8Array,
  mime: string,
  maxPages: number,
): Promise<{ pages: number; barcodes: FoundBarcode[] }> {
  const ext = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(`./barcodeWorker.${ext}`, import.meta.url), {
      workerData: { bytes, mime, maxPages, width: RENDER_WIDTH },
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    const timer = setTimeout(() => {
      void worker.terminate();
      reject(new Error(`Reading the barcodes took longer than ${TIMEOUT_MS / 1000} s`));
    }, TIMEOUT_MS);
    worker.once('message', (msg: { ok: true; pages: number; barcodes: FoundBarcode[] } | { ok: false; error: string }) => {
      clearTimeout(timer);
      void worker.terminate();
      if (msg.ok) resolve({ pages: msg.pages, barcodes: msg.barcodes });
      else reject(new Error(msg.error));
    });
    worker.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    worker.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`The barcode reader stopped (${code})`));
    });
  });
}

/** The archive serial number of an ASN barcode ("ASN00042", "ASN 42", "asn-42" → 42), else null. */
export function asnOf(text: string, prefix: string): number | null {
  const t = text.trim();
  if (!t.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const digits = t.slice(prefix.length).replace(/^[\s:_-]+/, '');
  if (!/^\d{1,10}$/.test(digits)) return null;
  const n = Number(digits);
  return n > 0 && n <= 4_294_967_295 ? n : null;
}

/** The tag of a TAG barcode ("TAG:Invoice" → "Invoice"), else null. */
export function tagOf(text: string, prefix: string): string | null {
  const t = text.trim();
  if (!t.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const name = t.slice(prefix.length).trim();
  return name ? name.slice(0, 128) : null;
}

/**
 * What the barcodes of a file mean: which pages make up which document, and its ASN and tags.
 * Null when there is nothing to do (no barcode that matters).
 */
export function planBarcodes(pages: number, found: FoundBarcode[], b: BarcodeSettings): BarcodePlan | null {
  const separator = b.separator.trim().toLowerCase();
  const isSeparator = (page: number) =>
    b.split && found.some((f) => f.page === page && f.text.trim().toLowerCase() === separator);
  const asnOn = (page: number) =>
    b.asn
      ? (found
          .filter((f) => f.page === page)
          .map((f) => asnOf(f.text, b.asnPrefix))
          .find((n) => n !== null) ?? null)
      : null;
  const tagsOn = (page: number) =>
    b.tags
      ? found
          .filter((f) => f.page === page)
          .map((f) => tagOf(f.text, b.tagPrefix))
          .filter((t): t is string => t !== null)
      : [];
  const relevant = found.some(
    (f) => (b.split && f.text.trim().toLowerCase() === separator) || asnOn(f.page) !== null || tagsOn(f.page).length > 0,
  );
  if (!relevant) return null;

  const parts: BarcodePart[] = [];
  let current: BarcodePart = { pages: [], asn: null, tags: [] };
  // What a removed separator page said, for the document that follows.
  let carried: { asn: number | null; tags: string[] } = { asn: null, tags: [] };
  const close = () => {
    if (current.pages.length) parts.push(current);
    current = { pages: [], asn: null, tags: [] };
  };
  const addCodes = (part: BarcodePart, asn: number | null, tags: string[]) => {
    if (asn !== null && part.asn === null) part.asn = asn;
    for (const t of tags) if (!part.tags.some((x) => x.toLowerCase() === t.toLowerCase())) part.tags.push(t);
  };
  let changed = false;
  for (let p = 0; p < pages; p++) {
    const asn = asnOn(p);
    const tags = tagsOn(p);
    if (isSeparator(p)) {
      close();
      changed = true;
      if (b.keepSeparatorPages) {
        current.pages.push(p);
        addCodes(current, asn, tags);
      } else {
        carried = { asn: asn ?? carried.asn, tags: [...carried.tags, ...tags] };
      }
      continue;
    }
    // A label with an ASN starts a new document (when splitting) – unless it is the first page of one.
    if (b.split && asn !== null && current.pages.length > 0) {
      close();
      changed = true;
    }
    current.pages.push(p);
    addCodes(current, carried.asn, carried.tags);
    carried = { asn: null, tags: [] };
    addCodes(current, asn, tags);
  }
  close();
  // Nothing but separator pages: keep the file as it is.
  if (!parts.length) return null;
  return { parts, changed: changed && !(parts.length === 1 && parts[0].pages.length === pages), found };
}

/** Read and plan in one step; failures are logged and mean "no barcodes" (the file is stored as it is). */
export async function barcodePlan(
  bytes: Uint8Array,
  mime: string,
  b: BarcodeSettings,
  filename: string,
): Promise<BarcodePlan | null> {
  try {
    const started = Date.now();
    const { pages, barcodes } = await readFileBarcodes(bytes, mime, b.maxPages);
    const plan = planBarcodes(pages, barcodes, b);
    if (barcodes.length)
      log.info(
        `"${filename}": ${barcodes.length} barcode(s) in ${Date.now() - started} ms${plan ? ` – ${plan.parts.length} document(s)` : ''}`,
      );
    // A single image cannot be split.
    if (plan && mime !== 'application/pdf')
      return { parts: [{ ...plan.parts[0], pages: [0] }], changed: false, found: plan.found };
    return plan;
  } catch (err) {
    log.warn(
      `"${filename}": the barcodes could not be read – stored as it is (${err instanceof Error ? err.message : String(err)})`,
    );
    return null;
  }
}
