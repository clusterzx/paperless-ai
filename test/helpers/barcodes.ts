/**
 * PDFs and images with real barcodes for tests (ZXing writer): a page per entry with its text and,
 * optionally, a barcode (Code 128 or QR code).
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { prepareZXingModule, writeBarcode } from 'zxing-wasm/writer';

const require = createRequire(import.meta.url);
const wasm = fs.readFileSync(require.resolve('zxing-wasm/writer/zxing_writer.wasm'));
prepareZXingModule({
  overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer },
  fireImmediately: true,
});

export interface BarcodePage {
  text?: string;
  barcode?: string;
  format?: 'Code128' | 'QRCode';
}

/** A PNG of a barcode. */
export async function barcodePng(text: string, format: 'Code128' | 'QRCode' = 'Code128'): Promise<Buffer> {
  const out = await writeBarcode(text, { format, scale: 3 });
  if (out.error || !out.image) throw new Error(`No barcode: ${out.error}`);
  return Buffer.from(await out.image.arrayBuffer());
}

export async function makeBarcodePdf(pages: BarcodePage[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([595, 842]);
    if (p.text) page.drawText(p.text, { x: 72, y: 760, size: 14, font });
    if (p.barcode) {
      const img = await doc.embedPng(await barcodePng(p.barcode, p.format));
      const width = p.format === 'QRCode' ? 120 : 220;
      page.drawImage(img, { x: 72, y: 560, width, height: (img.height / img.width) * width });
    }
  }
  return Buffer.from(await doc.save());
}
