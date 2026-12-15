import { describe, expect, it } from 'vitest';
import { chooseDocxIndexText, readSimpleDocx } from '../../src/server/archive/docxText.mjs';
import { makeDocx, makeZip } from '../helpers/office.js';

const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const doc = (body: string) =>
  makeZip([{ name: 'word/document.xml', data: `<w:document xmlns:w="${word}"><w:body>${body}</w:body></w:document>` }]);
const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;

describe('DOCX fallback text for archive indexing', () => {
  it('restores a displaced Vietnamese letter without editing rendered PDF text when it is correct', async () => {
    const expected = 'Công ty TNHH công nghệ cao Ví Dụ';
    const source = await readSimpleDocx(makeDocx([expected]));
    expect(source).toBe(expected);
    expect(chooseDocxIndexText('Công ty TNHH công ngh cao Ví D ệ ụ', source)).toBe(expected);
    expect(chooseDocxIndexText('Công ty TNHH\ncông nghệ cao Ví Dụ', source)).toBe('Công ty TNHH\ncông nghệ cao Ví Dụ');
  });

  it('keeps simple table cells and their row order', async () => {
    const input = doc(
      `<w:tbl><w:tr>${cell('Công nghệ')}${cell('Giá trị')}</w:tr><w:tr>${cell('Chữ Việt')}${cell('100')}</w:tr></w:tbl>`,
    );
    expect(await readSimpleDocx(input)).toBe('Công nghệ\tGiá trị\nChữ Việt\t100');
  });

  it('preserves PDF fallback for fields, list styles, headers and merged cells', async () => {
    const rich = [
      '<w:p><w:fldSimple w:instr="PAGE"/></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="ListNumber"/></w:pPr></w:p>',
      '<w:sectPr><w:headerReference/></w:sectPr>',
      '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr></w:tc></w:tr></w:tbl>',
    ];
    for (const xml of rich) expect(await readSimpleDocx(doc(xml))).toBeNull();
  });

  it('never replaces PDF text if visible non-space characters differ or the symptom is absent', () => {
    expect(chooseDocxIndexText('công ngh ệ', 'công nghệ ẩn')).toBe('công ngh ệ');
    expect(chooseDocxIndexText('có ở đây', 'ở đây có')).toBe('có ở đây');
    expect(chooseDocxIndexText('second first', 'first second')).toBe('second first');
  });
});
