/**
 * Reads the barcodes of a PDF or image in a worker thread (barcodes.ts): every page is rendered by
 * PDFium and read by ZXing (both WebAssembly), so a long scan does not hold up the server.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { prepareZXingModule, readBarcodes, type ReaderOptions } from 'zxing-wasm/reader';

interface Job {
  bytes: Uint8Array;
  mime: string;
  maxPages: number;
  /** Width in pixels the pages are rendered at. */
  width: number;
}

export interface FoundBarcode {
  /** 0-based */
  page: number;
  format: string;
  text: string;
}

const require = createRequire(import.meta.url);
// The engine from the package itself – never loaded from the internet.
const wasm = fs.readFileSync(require.resolve('zxing-wasm/reader/zxing_reader.wasm'));
prepareZXingModule({
  overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer },
  fireImmediately: true,
});

const OPTIONS: ReaderOptions = {
  formats: [
    'Code128',
    'Code39',
    'Code93',
    'Codabar',
    'EAN-13',
    'EAN-8',
    'UPC-A',
    'ITF',
    'QRCode',
    'MicroQRCode',
    'DataMatrix',
    'PDF417',
    'Aztec',
  ],
  tryHarder: true,
  tryRotate: true,
  tryInvert: false,
  maxNumberOfSymbols: 16,
};

type Pixels = { data: Uint8ClampedArray; width: number; height: number; colorSpace: 'srgb' };

/** RGBA pixels of a bitmap with 1, 3 or 4 channels (PDFium gives BGRA – the order does not matter for black bars on white). */
function rgba(data: Uint8Array, width: number, height: number): Pixels {
  const channels = data.length / (width * height);
  if (channels === 4)
    return { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width, height, colorSpace: 'srgb' };
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    out[i * 4] = data[j];
    out[i * 4 + 1] = data[channels === 1 ? j : j + 1];
    out[i * 4 + 2] = data[channels === 1 ? j : j + 2];
    out[i * 4 + 3] = 255;
  }
  return { data: out, width, height, colorSpace: 'srgb' };
}

async function read(page: number, pixels: Pixels): Promise<FoundBarcode[]> {
  const found = await readBarcodes(pixels as unknown as Parameters<typeof readBarcodes>[0], OPTIONS);
  return found.filter((b) => b.isValid && b.text).map((b) => ({ page, format: String(b.format), text: b.text }));
}

async function scan(job: Job): Promise<{ pages: number; barcodes: FoundBarcode[] }> {
  if (job.mime !== 'application/pdf') {
    const sharp = (await import('sharp')).default;
    const { data, info } = await sharp(job.bytes, { limitInputPixels: 30_000 * 30_000 })
      .rotate()
      .flatten({ background: '#ffffff' })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { pages: 1, barcodes: await read(0, rgba(data, info.width, info.height)) };
  }
  const { PDFiumLibrary } = await import('@hyzyla/pdfium');
  const lib = await PDFiumLibrary.init();
  const doc = await lib.loadDocument(job.bytes);
  try {
    const total = doc.getPageCount();
    const pages = job.maxPages > 0 ? Math.min(total, job.maxPages) : total;
    const barcodes: FoundBarcode[] = [];
    for (let i = 0; i < pages; i++) {
      const page = doc.getPage(i);
      const { originalWidth } = page.getOriginalSize();
      const scale = Math.min(5, job.width / Math.max(originalWidth, 1));
      const r = await page.render({ scale, render: 'bitmap' } as Parameters<typeof page.render>[0]);
      barcodes.push(...(await read(i, rgba(r.data, r.width, r.height))));
    }
    return { pages: total, barcodes };
  } finally {
    doc.destroy();
    lib.destroy();
  }
}

const job = workerData as Job;
scan(job).then(
  (res) => parentPort!.postMessage({ ok: true, ...res }),
  (err: unknown) => parentPort!.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) }),
);
