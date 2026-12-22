/**
 * Text files, HTML, e-mails and Office documents in the built-in archive. LibreOffice is replaced by
 * a fake engine (test/helpers/office.ts); the real one: test/office/libreoffice.test.ts (opt-in).
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentDetail, DocumentVersionInfo, OfficeStatus, UploadResult } from '../../src/shared/api.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import type { AppContext } from '../../src/server/context.js';
import { MAIN_THREAD_WAIT, OfficeRefused, OfficeService, patchMainThreadWait } from '../../src/server/office/service.js';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';
import { FakeOfficeEngine, makeDocx, makeOdt, makeZip } from '../helpers/office.js';
import { makePdf } from '../helpers/pdf.js';

let h: Harness;
let cookie: string;
let fake: FakeOfficeEngine;

beforeEach(async () => {
  h = await createHarness({ archive: 'builtin' });
  cookie = await h.login();
  fake = new FakeOfficeEngine();
});
afterEach(() => h.close());

const local = () => h.ctx.archive() as LocalBackend;

function enableOffice(): void {
  local().office.engineFactory = () => fake;
  h.ctx.config.update({ archive: { builtin: { office: { enabled: true } } } });
}

async function upload(name: string, data: Buffer, type = 'application/octet-stream'): Promise<UploadResult> {
  const boundary = 'XBOUNDARYX';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="skipAnalysis"\r\n\r\ntrue\r\n`),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`,
    ),
    data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await h.inject({
    method: 'POST',
    url: '/api/documents/upload',
    headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { results: UploadResult[] }).results[0];
}

const detail = async (id: number) =>
  (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
const file = (id: number, query = '') =>
  h.inject({ method: 'GET', url: `/api/documents/${id}/file${query}`, headers: { cookie } });

const MAIL = [
  'From: Hausverwaltung Muster <info@hv.example>',
  'To: max@example.com',
  'Subject: Nebenkostenabrechnung 2024',
  'Date: Tue, 15 Apr 2025 10:00:00 +0200',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<html><body><p>Die Nachzahlung beträgt <b>212,40 EUR</b>.</p><img src="https://tracker.example/open.gif"></body></html>',
  '',
].join('\r\n');

describe('text files and e-mails (always on)', () => {
  it('stores text in any common encoding, with its text, a thumbnail and the right charset', async () => {
    const csv = Buffer.from([
      ...Buffer.from('Datum;Empf', 'latin1'),
      0xe4,
      ...Buffer.from('nger;Betrag\r\n01.03.;Stadtwerke M', 'latin1'),
      0xfc,
      ...Buffer.from('nchen;84,20 ', 'latin1'),
      0x80,
      0x0d,
      0x0a,
    ]);
    const r = await upload('konto.csv', csv, 'text/csv');
    expect(r.status, r.reason).toBe('stored');
    const doc = await detail(r.documentId!);
    expect(doc.mime_type).toBe('text/csv');
    expect(doc.content).toBe('Datum;Empfänger;Betrag\n01.03.;Stadtwerke München;84,20 €');
    expect(doc.has_archive).toBe(false);
    const f = await file(doc.id, '?original=true');
    expect(f.headers['content-type']).toBe('text/csv; charset=windows-1252');
    expect(f.rawPayload.equals(csv)).toBe(true);
    const thumb = await h.inject({ method: 'GET', url: `/api/documents/${doc.id}/thumb`, headers: { cookie } });
    expect(thumb.headers['content-type']).toBe('image/webp');
  });

  it('stores an e-mail with its sender, subject, date and message; OCR leaves it alone', async () => {
    const r = await upload('nebenkosten.eml', Buffer.from(MAIL), 'message/rfc822');
    expect(r.status, r.reason).toBe('stored');
    const doc = await detail(r.documentId!);
    expect(doc.title).toBe('Nebenkostenabrechnung 2024');
    expect(doc.created).toBe('2025-04-15');
    expect(doc.mime_type).toBe('message/rfc822');
    expect(doc.content).toContain('From: Hausverwaltung Muster <info@hv.example>');
    expect(doc.content).toContain('Die Nachzahlung beträgt 212,40 EUR.');
    expect(h.ocr.autoNeeded({ ...(await h.ctx.backend().getDocument(doc.id)), content: '' })).toBe(false);
  });

  it('serves HTML only sandboxed (no scripts, nothing loaded from elsewhere)', async () => {
    const r = await upload(
      'seite.html',
      Buffer.from(
        '<!doctype html><html><head><title>Kündigung</title></head><body><p>Hiermit kündige ich.</p><script>alert(1)</script></body></html>',
      ),
      'text/html',
    );
    const doc = await detail(r.documentId!);
    expect(doc.title).toBe('Kündigung');
    expect(doc.content).toBe('Hiermit kündige ich.');
    const f = await file(doc.id, '?original=true');
    expect(f.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(f.headers['content-disposition']).toMatch(/^inline/);
    expect(f.headers['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
  });
});

describe('Office documents', () => {
  it('are refused with a hint while the converter is off', async () => {
    const r = await upload('vertrag.docx', makeDocx(['Mietvertrag']));
    expect(r.status).toBe('rejected');
    expect(r.reason).toMatch(/Office converter.*Settings → Archive/);
    expect(fake.calls).toHaveLength(0);
  });

  it('become a PDF next to the original: shown, searched and offered to the apps', async () => {
    enableOffice();
    const docx = makeDocx(['Mietvertrag für die Wohnung']);
    const r = await upload('mietvertrag.docx', docx);
    expect(r.status, r.reason).toBe('stored');
    // The PDF, and the text from LibreOffice itself (#1111).
    expect(fake.calls.map((c) => `${c.ext} to ${c.format}`)).toEqual(['docx to pdf', 'docx to txt', 'docx to odt']);
    const doc = await detail(r.documentId!);
    expect(doc.mime_type).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(doc.has_archive).toBe(true);
    expect(doc.page_count).toBe(1);
    expect(doc.content).toContain('Musterstraße 1, 12345 Musterstadt');
    // The file is the PDF; the original stays as it was uploaded.
    const pdf = await file(doc.id);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toContain('mietvertrag.pdf');
    const original = await file(doc.id, '?original=true');
    expect(original.rawPayload.equals(docx)).toBe(true);
    const versions = (
      await h.inject({ method: 'GET', url: `/api/documents/${doc.id}/versions`, headers: { cookie } })
    ).json() as DocumentVersionInfo[];
    expect(versions.map((v) => [v.version, v.kind, v.mimeType])).toEqual([
      [1, 'archive', 'application/pdf'],
      [1, 'original', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ]);

    // Paperless-ngx apps: the archive version is there.
    const key = h.apiKeyHeaders();
    const ngx = (await h.inject({ method: 'GET', url: `/ngx/api/documents/${doc.id}/`, headers: key })).json() as {
      archived_file_name: string | null;
    };
    expect(ngx.archived_file_name).toBe('mietvertrag.pdf');
    const meta = (await h.inject({ method: 'GET', url: `/ngx/api/documents/${doc.id}/metadata/`, headers: key })).json() as {
      has_archive_version: boolean;
      archive_size: number;
    };
    expect(meta.has_archive_version).toBe(true);
    expect(meta.archive_size).toBeGreaterThan(100);

    // A new version gets its own PDF.
    fake.lines = ['Mietvertrag - Nachtrag 2025'];
    const boundary = 'VB';
    const payload = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="nachtrag.docx"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      ),
      makeDocx(['Nachtrag']),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const v2 = await h.inject({
      method: 'POST',
      url: `/api/documents/${doc.id}/versions`,
      headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload,
    });
    expect(v2.statusCode, v2.body).toBe(200);
    expect((await detail(doc.id)).content).toBe('Mietvertrag - Nachtrag 2025');
    expect((await file(doc.id)).headers['content-disposition']).toContain('nachtrag.pdf');
  });

  it('take the text of Word documents from LibreOffice, not from the PDF (#1111)', async () => {
    enableOffice();
    // The PDF holds the Vietnamese marks of a fallback font after the line, as LibreOffice made it.
    fake.lines = ['Công ty TNHH Ví D - Phòng K toán ụ ế', 'Công ty TNHH công ngh cao Ví D - MST 0999999999 ệ ụ'];
    fake.text = 'Công ty TNHH công nghệ cao Ví Dụ - MST 0999999999\n    • Điều khoản thanh toán\nHạng mục\tĐơn giá\n';
    fake.odt = makeOdt({
      paragraphs: ['Công ty TNHH công nghệ cao Ví Dụ - MST 0999999999', 'Điều khoản thanh toán', 'Hạng mục', 'Đơn giá'],
      header: 'Công ty TNHH Ví Dụ - Phòng Kế toán',
      footer: 'Địa chỉ: Số 1 đường Ví Dụ',
      // An address in a text box and a footnote: not in the text export.
      bodyXml:
        '<text:p>Kính gửi: <draw:frame><draw:text-box><text:p>Người nhận: Trần Thị Mẫu</text:p></draw:text-box></draw:frame></text:p>' +
        '<text:p>Nội dung<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>Chú thích cuối trang</text:p></text:note-body></text:note></text:p>' +
        '<text:p>Ghi chú<office:annotation><text:p>Bình luận nội bộ</text:p></office:annotation></text:p>',
    });
    const r = await upload('hop-dong.docx', makeDocx(['Công ty TNHH công nghệ cao Ví Dụ - MST 0999999999']));
    expect(r.status, r.reason).toBe('stored');
    const doc = await detail(r.documentId!);
    expect(doc.content).toBe(
      [
        'Công ty TNHH Ví Dụ - Phòng Kế toán',
        'Công ty TNHH công nghệ cao Ví Dụ - MST 0999999999\n    • Điều khoản thanh toán\nHạng mục\tĐơn giá',
        'Kính gửi:\nNgười nhận: Trần Thị Mẫu\nNội dung1\nChú thích cuối trang\nGhi chú',
        'Địa chỉ: Số 1 đường Ví Dụ',
      ].join('\n\n'),
    );
    // Searchable with the words as written; the PDF is still the one LibreOffice made.
    const found = await h.inject({
      method: 'GET',
      url: `/api/documents?query=${encodeURIComponent('nghệ')}`,
      headers: { cookie },
    });
    expect((found.json() as { results: { id: number }[] }).results.map((d) => d.id)).toContain(doc.id);
    expect(doc.has_archive).toBe(true);
    expect((await file(doc.id)).headers['content-type']).toBe('application/pdf');
    const status = (await h.inject({ method: 'GET', url: '/api/archive/office', headers: { cookie } })).json() as OfficeStatus;
    expect(status.conversions).toBe(1); // one per document

    // A spreadsheet has no text export: its text comes from the PDF.
    fake.calls = [];
    fake.lines = ['Nebenkosten 2024', 'Summe 212,40 EUR'];
    const sheet = await upload(
      'kosten.xlsx',
      makeZip([
        { name: '[Content_Types].xml', data: '<Types/>' },
        { name: 'xl/workbook.xml', data: '<workbook/>' },
      ]),
    );
    expect(sheet.status, sheet.reason).toBe('stored');
    expect(fake.calls.map((c) => `${c.ext} to ${c.format}`)).toEqual(['xlsx to pdf']);
    expect((await detail(sheet.documentId!)).content).toContain('Summe 212,40 EUR');

    // When the text export fails, the text of the PDF is stored as before.
    fake.calls = [];
    fake.lines = ['Mietvertrag aus dem PDF'];
    fake.behave = (_call, _ext, format) => {
      if (format === 'txt') throw new OfficeRefused('no text export');
      return makePdf([fake.lines]);
    };
    const fallback = await upload('vertrag.docx', makeDocx(['Mietvertrag']));
    expect(fallback.status, fallback.reason).toBe('stored');
    expect((await detail(fallback.documentId!)).content).toBe('Mietvertrag aus dem PDF');
  });

  it('keeps HTML and e-mails as PDF too while the converter is on (the text is still their own)', async () => {
    enableOffice();
    const r = await upload('nebenkosten.eml', Buffer.from(MAIL));
    // The PDF is made after storing (#1161).
    await local().pagePdfs.idle();
    const doc = await detail(r.documentId!);
    expect(doc.has_archive).toBe(true);
    expect(doc.content).toContain('Die Nachzahlung beträgt 212,40 EUR.');
    expect(fake.calls.map((c) => c.ext)).toEqual(['html']);
    const page = fake.calls[0].text;
    expect(page).toContain('Nebenkostenabrechnung 2024');
    expect(page).not.toContain('https://tracker.example');

    // A failing conversion of an e-mail is no reason to refuse it.
    fake.behave = () => {
      throw new OfficeRefused('broken page');
    };
    const r2 = await upload('seite.html', Buffer.from('<html><body>Hallo</body></html>'));
    expect(r2.status).toBe('stored');
    await local().pagePdfs.idle();
    expect((await detail(r2.documentId!)).has_archive).toBe(false);
    expect(h.ctx.db.prepare('SELECT * FROM lib_pending_pdfs').all()).toEqual([]);
  });

  it('stores e-mails at once and adds the PDF afterwards, also after a restart (#1161)', async () => {
    enableOffice();
    let release!: () => void;
    const hanging = new Promise<void>((resolve) => (release = resolve));
    const normal = fake.behave;
    fake.behave = async (call, ext, format) => {
      if (ext !== 'html') return normal(call, ext, format);
      await hanging;
      throw new Error('LibreOffice stopped (SIGTERM)');
    };
    const r = await upload('nebenkosten.eml', Buffer.from(MAIL));
    expect(r.status).toBe('stored');
    let doc = await detail(r.documentId!);
    expect(doc.content).toContain('Die Nachzahlung beträgt 212,40 EUR.');
    expect(doc.has_archive).toBe(false);
    // The outline of the text until the PDF is there.
    const thumb = () => h.inject({ method: 'GET', url: `/api/documents/${r.documentId}/thumb`, headers: { cookie } });
    const textThumb = (await thumb()).rawPayload;
    // A file that needs no converter is stored meanwhile.
    expect((await upload('rechnung.pdf', makePdf([['Rechnung 4711']]), 'application/pdf')).status).toBe('stored');

    // Shut down while LibreOffice works on it: the document stays marked.
    local().pagePdfs.stop();
    release();
    await local().pagePdfs.idle();
    expect(h.ctx.db.prepare('SELECT document_id, version FROM lib_pending_pdfs').all()).toEqual([
      { document_id: r.documentId, version: 1 },
    ]);

    // After the start the PDF is made from the stored original.
    fake.behave = normal;
    const { PagePdfs } = await import('../../src/server/archive/pagePdfs.js');
    const next = new PagePdfs(local());
    expect(next.resume()).toBe(1);
    await next.idle();
    doc = await detail(r.documentId!);
    expect(doc.has_archive).toBe(true);
    expect(doc.page_count).toBe(1);
    expect(fake.calls.at(-1)?.text).toContain('Nebenkostenabrechnung 2024');
    expect(h.ctx.db.prepare('SELECT * FROM lib_pending_pdfs').all()).toEqual([]);
    expect(Buffer.compare((await thumb()).rawPayload, textThumb)).not.toBe(0);

    // With the converter switched off meanwhile, nothing waits any more.
    h.ctx.db.prepare('INSERT INTO lib_pending_pdfs (document_id, version, created_at) VALUES (?, 1, 0)').run(r.documentId);
    h.ctx.config.update({ archive: { builtin: { office: { enabled: false } } } });
    expect(new PagePdfs(local()).resume()).toBe(0);
    expect(h.ctx.db.prepare('SELECT * FROM lib_pending_pdfs').all()).toEqual([]);
  });

  it('tries a hanging conversion once more in a fresh process; a file LibreOffice cannot read is refused', async () => {
    enableOffice();
    fake.behave = (call) => {
      if (call === 1) throw new Error('the conversion took longer than 120 s');
      return Buffer.from('%PDF-1.4\n%%EOF\n');
    };
    expect((await upload('a.docx', makeDocx(['eins']))).status).toBe('stored');
    expect([fake.starts, fake.stops]).toEqual([2, 1]);

    fake.behave = () => {
      throw new Error('LibreOffice stopped (SIGKILL)');
    };
    const failed = await upload('b.docx', makeDocx(['zwei']));
    expect(failed.status).toBe('failed'); // retryable
    expect(failed.reason).toMatch(/did not finish.*tried again later/);

    fake.behave = () => {
      throw new OfficeRefused('General input/output error');
    };
    const refused = await upload('c.docx', makeDocx(['drei']));
    expect(refused.status).toBe('rejected');
    expect(refused.reason).toMatch(/LibreOffice could not convert this file: General input\/output error/);
    const status = (await h.inject({ method: 'GET', url: '/api/archive/office', headers: { cookie } })).json() as OfficeStatus;
    expect(status).toMatchObject({ enabled: true, state: 'ready', conversions: 1, failures: 2 });
  });

  it('says while it is not installed yet that the file can come again later', async () => {
    // (No download in tests.)
    const office = local().office;
    const install = vi.spyOn(office, 'install').mockReturnValue(new Promise(() => undefined));
    h.ctx.config.update({ archive: { builtin: { office: { enabled: true } } } });
    expect(install).toHaveBeenCalled(); // switching it on starts the download
    const r = await upload('a.docx', makeDocx(['eins']));
    expect(r.status).toBe('failed');
    expect(r.reason).toMatch(/being downloaded/);
    expect(office.status().state).toBe('not_installed');
  });
});

describe('OfficeService', () => {
  it('adjusts the converter so its main thread keeps serving the other threads (no hang at the start)', async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, 'wasm'));
    const file = path.join(dir, MAIN_THREAD_WAIT.file);
    fs.writeFileSync(
      file,
      `var a=1;function __emscripten_init_main_thread_js(tb){${MAIN_THREAD_WAIT.from}2097152,false)}var b=2;`,
    );
    expect(await patchMainThreadWait(dir)).toBe('patched');
    expect(fs.readFileSync(file, 'utf8')).toBe(
      `var a=1;function __emscripten_init_main_thread_js(tb){${MAIN_THREAD_WAIT.to}2097152,false)}var b=2;`,
    );
    expect(await patchMainThreadWait(dir)).toBe('already');
    // Another version of the converter: left alone.
    fs.writeFileSync(file, 'var other=1;');
    expect(await patchMainThreadWait(dir)).toBe('unknown');
    expect(fs.readFileSync(file, 'utf8')).toBe('var other=1;');
  });

  it('keeps LibreOffice loaded when asked to: loaded in advance, never unloaded, its memory shown', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const config = new EventEmitter();
      const cfg = { archive: { builtin: { office: { enabled: true, idleMinutes: 5, timeoutSeconds: 60 } } } };
      const ctx = { cfg, dataDir: makeTempDir(), config } as unknown as AppContext;
      const service = new OfficeService(ctx, { watchConfig: true });
      const engine = new FakeOfficeEngine();
      engine.rss = 1200 * 1048576;
      service.engineFactory = () => engine;
      expect(service.status()).toMatchObject({ loaded: false, memoryMb: null, keepLoaded: false });

      // "Keep LibreOffice loaded": loaded right away, before any Office document arrives.
      cfg.archive.builtin.office.idleMinutes = 0;
      config.emit('change', cfg);
      await vi.waitFor(() => expect(engine.loaded).toBe(true));
      expect(engine.starts).toBe(1);
      expect(service.status()).toMatchObject({ loaded: true, memoryMb: 1200, keepLoaded: true, lastStartMs: expect.any(Number) });
      await service.toPdf(Buffer.from('x'), 'docx');
      vi.advanceTimersByTime(24 * 60 * 60_000);
      expect(engine.loaded).toBe(true);
      expect(engine.starts).toBe(1);

      // Back to unloading when idle: the memory is given back, the settings still know how much it was.
      cfg.archive.builtin.office.idleMinutes = 5;
      config.emit('change', cfg);
      vi.advanceTimersByTime(5 * 60_000);
      expect(engine.loaded).toBe(false);
      expect(service.status()).toMatchObject({ loaded: false, memoryMb: null, lastMemoryMb: 1200 });
      service.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('unloads LibreOffice when idle and when switched off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const config = new EventEmitter();
      const cfg = { archive: { builtin: { office: { enabled: true, idleMinutes: 3, timeoutSeconds: 60 } } } };
      const ctx = { cfg, dataDir: makeTempDir(), config } as unknown as AppContext;
      const service = new OfficeService(ctx, { watchConfig: true });
      const engine = new FakeOfficeEngine();
      service.engineFactory = () => engine;
      await service.toPdf(Buffer.from('x'), 'docx');
      expect(service.status()).toMatchObject({ loaded: true, conversions: 1 });
      vi.advanceTimersByTime(2 * 60_000);
      expect(engine.loaded).toBe(true);
      vi.advanceTimersByTime(60_000);
      expect(engine.loaded).toBe(false);

      await service.toPdf(Buffer.from('x'), 'docx');
      expect(engine.starts).toBe(2);
      cfg.archive.builtin.office.enabled = false;
      config.emit('change', cfg);
      expect(engine.loaded).toBe(false);
      await expect(service.toPdf(Buffer.from('x'), 'docx')).rejects.toMatchObject({ status: 415 });
      service.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
