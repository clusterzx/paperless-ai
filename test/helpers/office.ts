/**
 * Office-like files for tests: ZIP (OOXML, OpenDocument), OLE2 compound files (old Office formats,
 * Outlook .msg), .tar.gz packages – and a stand-in for the LibreOffice process.
 */
import zlib from 'node:zlib';
import type { OfficeEngine, OfficeFormat } from '../../src/server/office/service.js';
import { makePdf } from './pdf.js';

/** A ZIP file with uncompressed entries. */
export function makeZip(entries: { name: string; data: Buffer | string }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const name = Buffer.from(e.name);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

/**
 * A minimal, valid Word document (.docx) with one paragraph per entry; optionally in a font, with a
 * header and with a text box (as Word saves one: DrawingML).
 */
export function makeDocx(paragraphs: string[], o: { font?: string; header?: string; textBox?: string[] } = {}): Buffer {
  const font = o.font ? `<w:rPr><w:rFonts w:ascii="${o.font}" w:hAnsi="${o.font}" w:cs="${o.font}"/></w:rPr>` : '';
  const para = (text: string) => `<w:p><w:r>${font}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
  const box = o.textBox
    ? `<w:p><w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="2743200" cy="914400"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Text box 1"/><wp:cNvGraphicFramePr/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2743200" cy="914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr><wps:txbx><w:txbxContent>${o.textBox.map(para).join('')}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>`
    : '';
  const ns = `${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"`;
  const section = o.header ? '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/></w:sectPr>' : '';
  return makeZip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${o.header ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ''}</Types>`,
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    },
    {
      name: 'word/document.xml',
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${ns}><w:body>${box}${paragraphs.map(para).join('')}${section}</w:body></w:document>`,
    },
    ...(o.header
      ? [
          {
            name: 'word/_rels/document.xml.rels',
            data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>',
          },
          {
            name: 'word/header1.xml',
            data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}>${para(o.header)}</w:hdr>`,
          },
        ]
      : []),
  ]);
}

/** The start of an OpenDocument file: the uncompressed `mimetype` entry first. */
export function makeOdf(mimetype: string): Buffer {
  return makeZip([
    { name: 'mimetype', data: mimetype },
    {
      name: 'content.xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"/>',
    },
    {
      name: 'META-INF/manifest.xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>',
    },
  ]);
}

/** An OLE2 compound file (512 byte sectors) whose directory holds these streams. */
export function makeOle(streams: string[]): Buffer {
  const END = 0xfffffffe;
  const names = ['Root Entry', ...streams];
  const dirSectors = Math.ceil(names.length / 4);
  const header = Buffer.alloc(512, 0);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x3e, 0x18);
  header.writeUInt16LE(3, 0x1a);
  header.writeUInt16LE(0xfffe, 0x1c);
  header.writeUInt16LE(9, 0x1e);
  header.writeUInt16LE(6, 0x20);
  header.writeUInt32LE(1, 0x2c);
  header.writeUInt32LE(0, 0x30);
  header.writeUInt32LE(4096, 0x38);
  header.writeUInt32LE(END, 0x3c);
  header.writeUInt32LE(END, 0x44);
  for (let i = 0; i < 109; i++) header.writeUInt32LE(0xffffffff, 0x4c + i * 4);
  header.writeUInt32LE(dirSectors, 0x4c); // the FAT follows the directory
  const dir = Buffer.alloc(dirSectors * 512, 0);
  names.forEach((name, i) => {
    const e = i * 128;
    dir.write(name, e, 'utf16le');
    dir.writeUInt16LE((name.length + 1) * 2, e + 0x40);
    dir[e + 0x42] = i === 0 ? 5 : 2;
  });
  const fat = Buffer.alloc(512, 0xff);
  for (let s = 0; s < dirSectors; s++) fat.writeUInt32LE(s === dirSectors - 1 ? END : s + 1, s * 4);
  fat.writeUInt32LE(0xfffffffd, dirSectors * 4);
  return Buffer.concat([header, dir, fat]);
}

/** A .tar.gz file (ustar; names longer than 100 characters get a pax header). */
export function makeTarGz(entries: { name: string; data?: string; type?: '0' | '2' | '5' }[]): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string) => {
    const h = Buffer.alloc(512, 0);
    h.write(name.slice(0, 100), 0, 'utf8');
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(type, 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return h;
  };
  const pad = (data: Buffer) => Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512, 0)]);
  for (const e of entries) {
    const data = Buffer.from(e.data ?? '');
    if (Buffer.byteLength(e.name) > 100) {
      const recordOf = (len: number) => `${len} path=${e.name}\n`;
      let len = 10;
      while (Buffer.byteLength(recordOf(len)) !== len) len++;
      const record = recordOf(len);
      blocks.push(header('PaxHeader', Buffer.byteLength(record), 'x'), pad(Buffer.from(record)));
    }
    blocks.push(header(e.name, e.type === '5' || e.type === '2' ? 0 : data.length, e.type ?? '0'));
    if (e.type !== '5' && e.type !== '2') blocks.push(pad(data));
  }
  blocks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(blocks));
}

/**
 * An OpenDocument text file as LibreOffice exports one: paragraphs of the body, a header and a footer
 * of the page style, and XML to put into the body as it is (a text box, a footnote …).
 */
export function makeOdt(o: { paragraphs?: string[]; header?: string; footer?: string; bodyXml?: string }): Buffer {
  const ns =
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  const page = (tag: string, text?: string) => (text ? `<style:${tag}><text:p>${xmlEscape(text)}</text:p></style:${tag}>` : '');
  return makeZip([
    { name: 'mimetype', data: 'application/vnd.oasis.opendocument.text' },
    {
      name: 'content.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${ns}><office:body><office:text>${(o.paragraphs ?? []).map((p) => `<text:p>${xmlEscape(p)}</text:p>`).join('')}${o.bodyXml ?? ''}</office:text></office:body></office:document-content>`,
    },
    {
      name: 'styles.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="pm1"><style:header-style/><style:footer-style/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard">${page('header', o.header)}${page('footer', o.footer)}</style:master-page></office:master-styles></office:document-styles>`,
    },
  ]);
}

/**
 * Stands in for the LibreOffice process: a PDF with these lines; for Writer documents also their
 * text export and OpenDocument file (`text`, `odt`; by default the same lines).
 */
export class FakeOfficeEngine implements OfficeEngine {
  loaded = false;
  rss: number | null = null;
  starts = 0;
  stops = 0;
  calls: { ext: string; format: OfficeFormat; text: string }[] = [];
  /** Answer of each call (1-based); default: a PDF of `lines`, the text export, the OpenDocument file. */
  behave: (call: number, ext: string, format: OfficeFormat) => Uint8Array | Promise<Uint8Array> = (_call, _ext, format) =>
    format === 'txt'
      ? Buffer.from(this.text ?? this.lines.join('\n'))
      : format === 'odt'
        ? (this.odt ?? makeOdt({ paragraphs: this.lines }))
        : makePdf([this.lines]);
  lines = ['Mietvertrag für die Wohnung', 'Musterstraße 1, 12345 Musterstadt'];
  /** What the text export gives (default: `lines`). */
  text: string | null = null;
  /** The OpenDocument export (default: the paragraphs of `lines`). */
  odt: Uint8Array | null = null;

  /** How each start (1-based) goes; default: at once. */
  startBehave: (start: number) => Promise<void> = async () => undefined;

  async start(): Promise<void> {
    this.starts++;
    await this.startBehave(this.starts);
    this.loaded = true;
  }

  async convert(data: Uint8Array, ext: string, _timeoutMs?: number, format: OfficeFormat = 'pdf'): Promise<Uint8Array> {
    this.calls.push({ ext, format, text: ext === 'html' ? Buffer.from(data).toString('utf8') : '' });
    return this.behave(this.calls.length, ext, format);
  }

  stop(): void {
    this.stops++;
    this.loaded = false;
  }
}
