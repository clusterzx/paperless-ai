/**
 * #1111: the text of Writer documents from LibreOffice's own exports (text export plus what only the
 * OpenDocument export holds), and the ZIP reader it uses.
 */
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { odfLines, writerText } from '../../src/server/office/writerText.js';
import { readZipEntry, ZipWriter } from '../../src/server/util/zip.js';
import { makeOdt, makeZip } from '../helpers/office.js';

/** A ZIP file with one deflated entry (as LibreOffice writes content.xml). */
function deflatedZip(name: string, data: string): Buffer {
  const raw = Buffer.from(data);
  const packed = zlib.deflateRawSync(raw);
  const n = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(zlib.crc32(raw), 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(n.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(zlib.crc32(raw), 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(n.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + n.length, 12);
  end.writeUInt32LE(30 + n.length + packed.length, 16);
  return Buffer.concat([local, n, packed, central, n, end]);
}

describe('readZipEntry', () => {
  it('reads stored and deflated files', () => {
    const stored = makeZip([
      { name: 'mimetype', data: 'application/vnd.oasis.opendocument.text' },
      { name: 'content.xml', data: '<x>Công ty</x>' },
    ]);
    expect(readZipEntry(stored, 'content.xml')?.toString('utf8')).toBe('<x>Công ty</x>');
    expect(readZipEntry(stored, 'mimetype')?.toString('utf8')).toBe('application/vnd.oasis.opendocument.text');
    expect(readZipEntry(deflatedZip('content.xml', '<x>nghệ</x>'.repeat(100)), 'content.xml')?.toString('utf8')).toBe(
      '<x>nghệ</x>'.repeat(100),
    );
    // Our own writer's archives as well.
    const w = new ZipWriter();
    const parts = [...w.entry({ name: 'a.txt', data: Buffer.from('eins') }), w.finish()];
    expect(readZipEntry(Buffer.concat(parts), 'a.txt')?.toString('utf8')).toBe('eins');
  });

  it('gives null for missing files, damaged archives and files that unpack too large', () => {
    const zip = makeZip([{ name: 'content.xml', data: '<x/>' }]);
    expect(readZipEntry(zip, 'styles.xml')).toBeNull();
    expect(readZipEntry(Buffer.from('%PDF-1.4 no zip'), 'content.xml')).toBeNull();
    expect(readZipEntry(zip.subarray(0, zip.length - 30), 'content.xml')).toBeNull();
    expect(readZipEntry(deflatedZip('content.xml', 'x'.repeat(10_000)), 'content.xml', 1000)).toBeNull();
    // A packed size beyond the end of the file (in the central record, before the name and the end record).
    const tooLong = deflatedZip('content.xml', 'y'.repeat(5000));
    tooLong.writeUInt32LE(0xffffff, tooLong.length - 22 - 'content.xml'.length - 46 + 20);
    expect(readZipEntry(tooLong, 'content.xml')).toBeNull();
    // Damaged deflate data.
    const broken = deflatedZip('content.xml', 'z'.repeat(5000));
    broken.fill(0xff, 30 + 'content.xml'.length, 30 + 'content.xml'.length + 4);
    expect(readZipEntry(broken, 'content.xml')).toBeNull();
  });
});

describe('odfLines', () => {
  it('gives every paragraph a line: also those in text boxes, with spaces, tabs and line breaks', () => {
    const xml =
      '<office:text><text:h text:outline-level="1">Hợp đồng</text:h>' +
      '<text:p text:style-name="P1">A<text:s text:c="3"/>B<text:tab/>C<text:line-break/>D &amp; E &#x1EC7; &#7909;</text:p>' +
      '<text:p>Kính gửi: <draw:frame><draw:text-box><text:p>Người nhận</text:p></draw:text-box></draw:frame></text:p>' +
      '<text:p><text:span text:style-name="T1">Trang </text:span><text:page-number>1</text:page-number></text:p><text:p/></office:text>';
    expect(odfLines(xml)).toEqual(['Hợp đồng', 'A B C', 'D & E ệ ụ', 'Kính gửi:', 'Người nhận', 'Trang 1']);
  });

  it('leaves out comments, deleted text and descriptions of pictures', () => {
    const xml =
      '<text:tracked-changes><text:changed-region><text:deletion><text:p>gelöscht</text:p></text:deletion></text:changed-region></text:tracked-changes>' +
      '<text:p>Sichtbar<office:annotation><dc:creator>X</dc:creator><text:p>Kommentar</text:p></office:annotation></text:p>' +
      '<draw:frame><svg:title>Logo</svg:title><svg:desc>Beschreibung</svg:desc><draw:image/></draw:frame>';
    expect(odfLines(xml)).toEqual(['Sichtbar']);
  });

  it('composes letters written as base letter and mark', () => {
    expect(odfLines('<text:p>nghe\u0323\u0302</text:p>')).toEqual(['nghệ']);
  });
});

describe('writerText', () => {
  it('adds headers before and text boxes, footnotes and footers after the text export, once each', () => {
    const odt = makeOdt({
      paragraphs: ['Công ty TNHH công nghệ cao Ví Dụ', 'Hạng mục', '12'],
      header: 'Công ty TNHH Ví Dụ - Phòng Kế toán',
      footer: 'Địa chỉ: Số 1 đường Ví Dụ',
      bodyXml:
        '<draw:frame><draw:text-box><text:p>Người nhận: Trần Thị Mẫu</text:p><text:p>Người nhận: Trần Thị Mẫu</text:p></draw:text-box></draw:frame>',
    });
    const exported = '\uFEFFCông ty TNHH công nghệ cao Ví Dụ  \r\nHạng mục\t12\r\n\r\n\r\n\r\nEnde\r\n';
    expect(writerText(exported, odt)).toBe(
      [
        'Công ty TNHH Ví Dụ - Phòng Kế toán',
        'Công ty TNHH công nghệ cao Ví Dụ\nHạng mục\t12\n\nEnde',
        'Người nhận: Trần Thị Mẫu',
        'Địa chỉ: Số 1 đường Ví Dụ',
      ].join('\n\n'),
    );
  });

  it('takes headers and footers of every page style, but not their empty definitions', () => {
    const styles =
      '<office:document-styles><office:automatic-styles><style:page-layout><style:header-style><style:header-footer-properties/></style:header-style></style:page-layout></office:automatic-styles>' +
      '<office:master-styles><style:master-page style:name="Standard"><style:header style:display="false"/><style:header-first><text:p>Erste Seite</text:p></style:header-first>' +
      '<style:footer><text:p>Seite <text:page-number>1</text:page-number></text:p></style:footer><style:footer-left><text:p>Linke Seite</text:p></style:footer-left></style:master-page>' +
      '<style:master-page style:name="Anhang"><style:header><text:p>Anhang</text:p></style:header></style:master-page></office:master-styles></office:document-styles>';
    const odt = makeZip([
      {
        name: 'content.xml',
        data: '<office:document-content><office:body><office:text><text:p>Text</text:p></office:text></office:body></office:document-content>',
      },
      { name: 'styles.xml', data: styles },
    ]);
    expect(writerText('Text', odt)).toBe('Erste Seite\nAnhang\n\nText\n\nSeite 1\nLinke Seite');
  });

  it('is the text export alone without a readable OpenDocument file', () => {
    expect(writerText('Nur der Text\n', null)).toBe('Nur der Text');
    expect(writerText('Nur der Text\n', Buffer.from('%PDF-1.4'))).toBe('Nur der Text');
  });
});
