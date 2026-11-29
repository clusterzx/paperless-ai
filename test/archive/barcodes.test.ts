/**
 * Barcodes on scans: separator pages split a stack into documents (and are removed or kept), ASN
 * barcodes set the archive serial number (and start a document when splitting), TAG barcodes add
 * tags – read from real barcodes rendered into PDFs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { barcodePng, makeBarcodePdf } from '../helpers/barcodes.js';
import { asnOf, planBarcodes, readFileBarcodes, tagOf, type BarcodeSettings } from '../../src/server/archive/barcodes.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { DocumentDetail } from '../../src/shared/api.js';

const settings = (s: Partial<BarcodeSettings> = {}): BarcodeSettings => ({
  split: true,
  separator: 'PATCHT',
  keepSeparatorPages: false,
  asn: true,
  asnPrefix: 'ASN',
  tags: true,
  tagPrefix: 'TAG:',
  maxPages: 0,
  ...s,
});
const code = (page: number, text: string) => ({ page, text, format: 'Code128' });

describe('barcode plan', () => {
  it('reads ASN and TAG barcodes', () => {
    expect([
      asnOf('ASN00042', 'ASN'),
      asnOf('asn 7', 'ASN'),
      asnOf('ASN-12', 'ASN'),
      asnOf('ASNx', 'ASN'),
      asnOf('ASN0', 'ASN'),
      asnOf('Rechnung', 'ASN'),
    ]).toEqual([42, 7, 12, null, null, null]);
    expect([tagOf('TAG:Steuer 2025', 'TAG:'), tagOf('tag:x', 'TAG:'), tagOf('TAG:', 'TAG:'), tagOf('ASN1', 'TAG:')]).toEqual([
      'Steuer 2025',
      'x',
      null,
      null,
    ]);
  });

  it('splits at separator pages, carries their codes to the next document and starts one at an ASN label', () => {
    // 0 doc A, 1 separator (+ TAG for the next), 2 doc B, 3 doc B, 4 label ASN 9 → doc C, 5 doc C
    const found = [code(0, 'ASN00005'), code(1, 'PATCHT'), code(1, 'TAG:Bank'), code(3, 'TAG:Konto'), code(4, 'ASN00009')];
    expect(planBarcodes(6, found, settings())!.parts).toEqual([
      { pages: [0], asn: 5, tags: [] },
      { pages: [2, 3], asn: null, tags: ['Bank', 'Konto'] },
      { pages: [4, 5], asn: 9, tags: [] },
    ]);
    // Kept: the separator page starts the next document.
    expect(planBarcodes(6, found, settings({ keepSeparatorPages: true }))!.parts.map((p) => p.pages)).toEqual([
      [0],
      [1, 2, 3],
      [4, 5],
    ]);
    // Without splitting: one document, the first ASN, all tags.
    expect(planBarcodes(6, found, settings({ split: false }))).toEqual({
      parts: [{ pages: [0, 1, 2, 3, 4, 5], asn: 5, tags: ['Bank', 'Konto'] }],
      changed: false,
      found,
    });
    // Nothing that matters; only separators.
    expect(planBarcodes(3, [code(0, 'https://example.com')], settings())).toBeNull();
    expect(planBarcodes(2, [code(0, 'PATCHT'), code(1, 'PATCHT')], settings())).toBeNull();
    // A separator in front only removes that page.
    expect(planBarcodes(3, [code(0, 'PATCHT')], settings())).toMatchObject({ parts: [{ pages: [1, 2] }], changed: true });
  });
});

let h: Harness;
afterEach(async () => {
  await h?.close();
});
const local = () => h.ctx.archive() as LocalBackend;

describe('barcodes on intake', () => {
  it('reads Code 128 and QR codes from the pages of a PDF and from images', async () => {
    const pdf = await makeBarcodePdf([
      { text: 'Seite eins', barcode: 'PATCHT' },
      { text: 'Seite zwei' },
      { text: 'Seite drei', barcode: 'TAG:Steuer', format: 'QRCode' },
    ]);
    const res = await readFileBarcodes(pdf, 'application/pdf', 0);
    expect(res.pages).toBe(3);
    expect(res.barcodes.map((b) => [b.page, b.text])).toEqual([
      [0, 'PATCHT'],
      [2, 'TAG:Steuer'],
    ]);
    expect((await readFileBarcodes(pdf, 'application/pdf', 1)).barcodes).toHaveLength(1);
    const photo = await sharp({ create: { width: 900, height: 700, channels: 3, background: '#fff' } })
      .composite([{ input: await barcodePng('ASN00123'), left: 100, top: 100 }])
      .jpeg()
      .toBuffer();
    expect((await readFileBarcodes(photo, 'image/jpeg', 0)).barcodes.map((b) => b.text)).toEqual(['ASN00123']);
  }, 30_000);

  it('splits a scanned stack into documents with their ASN and tags', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    h.ctx.config.update({ archive: { builtin: { barcodes: { split: true, asn: true, tags: true } } } });
    const stack = await makeBarcodePdf([
      { text: 'Stromrechnung Januar', barcode: 'ASN00011' },
      { text: 'Stromrechnung Seite 2' },
      { barcode: 'PATCHT' },
      { text: 'Kontoauszug März', barcode: 'TAG:Bank' },
      { text: 'Mietvertrag', barcode: 'ASN00012' },
    ]);
    const upload = await h.inject({
      method: 'POST',
      url: '/api/documents/upload',
      headers: { cookie, 'content-type': 'multipart/form-data; boundary=X' },
      payload: Buffer.concat([
        Buffer.from(
          '--X\r\nContent-Disposition: form-data; name="skipAnalysis"\r\n\r\ntrue\r\n--X\r\nContent-Disposition: form-data; name="tags"\r\n\r\nScan\r\n',
        ),
        Buffer.from(
          '--X\r\nContent-Disposition: form-data; name="file"; filename="stapel.pdf"\r\nContent-Type: application/pdf\r\n\r\n',
        ),
        stack,
        Buffer.from('\r\n--X--\r\n'),
      ]),
    });
    expect(upload.statusCode, upload.body).toBe(200);
    const [result] = upload.json().results;
    expect(result).toMatchObject({ status: 'stored', documentIds: [expect.any(Number), expect.any(Number), expect.any(Number)] });
    const docs = await Promise.all(
      (result.documentIds as number[]).map(
        async (id) =>
          (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail,
      ),
    );
    expect(docs.map((d) => [d.page_count, d.archive_serial_number, d.original_file_name])).toEqual([
      [2, 11, 'stapel_1.pdf'],
      [1, null, 'stapel_2.pdf'],
      [1, 12, 'stapel_3.pdf'],
    ]);
    const tagNames = (d: DocumentDetail) =>
      d.tags.map((t) => h.ctx.db.prepare('SELECT name FROM lib_tags WHERE id = ?').pluck().get(t)).sort();
    expect(docs.map(tagNames)).toEqual([['Scan'], ['Bank', 'Scan'], ['Scan']]);
    expect(docs[0].content).toContain('Stromrechnung Seite 2');
    // The separator page is gone.
    const parts = await Promise.all(
      docs.map(async (d) =>
        PDFDocument.load((await h.inject({ method: 'GET', url: `/api/documents/${d.id}/file`, headers: { cookie } })).rawPayload),
      ),
    );
    expect(parts.map((p) => p.getPageCount())).toEqual([2, 1, 1]);

    // The same stack again: a duplicate as a whole.
    const again = await local().ingest(SYSTEM_SCOPE, { data: stack, filename: 'stapel-kopie.pdf' }, 'api', {
      skipAnalysis: true,
    });
    expect(again).toMatchObject({ status: 'duplicate', documentId: docs[0].id });

    // An ASN another document has: stored without it, a note says why.
    const reused = await local().ingest(
      SYSTEM_SCOPE,
      { data: await makeBarcodePdf([{ text: 'Nachtrag', barcode: 'ASN00012' }]), filename: 'nachtrag.pdf' },
      'api',
      { skipAnalysis: true },
    );
    expect(reused.status).toBe('stored');
    const doc = (
      await h.inject({ method: 'GET', url: `/api/documents/${reused.documentId}`, headers: { cookie } })
    ).json() as DocumentDetail;
    expect(doc.archive_serial_number).toBeNull();
    expect(local().notes(SYSTEM_SCOPE, doc.id)).toEqual([
      expect.objectContaining({
        author: 'Barcodes',
        text: expect.stringContaining(`document ${docs[2].id} has this archive serial number`),
      }),
    ]);
  }, 60_000);

  it('leaves files alone while barcodes are off, and never splits versions or imports', async () => {
    h = await createHarness({ archive: 'builtin' });
    await h.login();
    const stack = await makeBarcodePdf([{ text: 'A' }, { barcode: 'PATCHT' }, { text: 'B' }]);
    const off = await local().ingest(SYSTEM_SCOPE, { data: stack, filename: 'aus.pdf' }, 'api', { skipAnalysis: true });
    expect(off.documentIds).toBeUndefined();
    expect(local().row(off.documentId!)!.page_count).toBe(3);
    h.ctx.config.update({ archive: { builtin: { barcodes: { split: true } } } });
    const version = await local().ingest(
      SYSTEM_SCOPE,
      { data: await makeBarcodePdf([{ text: 'A2' }, { barcode: 'PATCHT' }, { text: 'B2' }]), filename: 'v2.pdf' },
      'api',
      { skipAnalysis: true, replaces: off.documentId },
    );
    expect(version.documentIds).toBeUndefined();
    expect(local().row(off.documentId!)!.page_count).toBe(3);
    const imported = await local().ingest(
      SYSTEM_SCOPE,
      { data: await makeBarcodePdf([{ text: 'A3' }, { barcode: 'PATCHT' }, { text: 'B3' }]), filename: 'i.pdf' },
      'import',
      { skipAnalysis: true },
    );
    expect(imported.documentIds).toBeUndefined();
  }, 60_000);
});
