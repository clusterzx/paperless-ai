import yauzl from 'yauzl';
import { SaxesParser } from 'saxes';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MAX_SOURCE = 16 * 1024 * 1024,
  MAX_XML = 2 * 1024 * 1024,
  MAX_ENTRIES = 2000;
const PART = 'word/document.xml';
const allowedStyles = new Set(['Normal', 'Title', 'Subtitle', ...Array.from({ length: 9 }, (_, i) => 'Heading' + (i + 1))]);
const skip = new Set([
  'headerReference',
  'footerReference',
  'numPr',
  'fldSimple',
  'fldChar',
  'instrText',
  'footnoteReference',
  'endnoteReference',
  'del',
  'ins',
  'moveFrom',
  'moveTo',
  'sdt',
  'drawing',
  'pict',
  'object',
  'gridSpan',
  'vMerge',
  'altChunk',
  'subDoc',
  'txbxContent',
]);
function readPart(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      { lazyEntries: true, autoClose: false },
      (error, zip) => {
        if (error) return reject(error);
        let done = false,
          part = null,
          n = 0;
        const finish = (err) => {
          if (done) return;
          done = true;
          zip.close();
          if (err) reject(err);
          else resolve(part);
        };
        zip.on('error', finish);
        zip.on('end', () => finish());
        zip.on('entry', (e) => {
          if (++n > MAX_ENTRIES) return finish(new Error('Entry limit'));
          if (e.fileName !== PART) return zip.readEntry();
          if (part !== null || e.uncompressedSize > MAX_XML) return finish(new Error('Unsupported part'));
          zip.openReadStream(e, (err, stream) => {
            if (err) return finish(err);
            let size = 0;
            const chunks = [];
            stream.on('error', finish);
            stream.on('data', (chunk) => {
              if (done) return;
              size += chunk.length;
              if (size > MAX_XML) {
                stream.destroy();
                finish(new Error('Part limit'));
                return;
              }
              chunks.push(chunk);
            });
            stream.on('end', () => {
              if (!done) {
                part = Buffer.concat(chunks, size);
                zip.readEntry();
              }
            });
          });
        });
        zip.readEntry();
      },
    );
  });
}
function sourceText(xml) {
  const p = new SaxesParser({ xmlns: true });
  const stack = [],
    output = [];
  let bad = false,
    inText = false,
    hasBody = false,
    sawRoot = false;
  p.on('doctype', () => {
    bad = true;
  });
  p.on('opentag', (t) => {
    if (stack.length >= 100) throw new Error('Depth limit');
    const name = t.uri === W ? t.local : '';
    const parent = stack.at(-1);
    if (stack.length === 0) {
      sawRoot = name === 'document';
      if (!sawRoot) bad = true;
    }
    if (name === 'body' && parent === 'document') hasBody = true;
    if (skip.has(name) || (!name && stack.includes('body'))) bad = true;
    if (
      name === 'pStyle' &&
      !Object.values(t.attributes).some((a) => a.uri === W && a.local === 'val' && allowedStyles.has(a.value))
    )
      bad = true;
    // Body text is accepted only for the ordinary paragraph/table structure tested here.
    if (
      (parent === 'body' && !['p', 'tbl', 'sectPr'].includes(name)) ||
      (parent === 'tr' && !['tc', 'trPr'].includes(name)) ||
      (parent === 'tc' && !['p', 'tcPr'].includes(name))
    )
      bad = true;
    if (stack.includes('body')) {
      if (name === 'tab') output.push('\t');
      if (name === 'br' || name === 'cr') output.push('\n');
    }
    inText = name === 't' && stack.includes('body');
    stack.push(name);
  });
  p.on('text', (s) => {
    if (inText) output.push(s);
  });
  p.on('closetag', () => {
    const name = stack.pop();
    inText = false;
    if (name === 'p') {
      if (stack.at(-1) !== 'tc') output.push('\n');
      else output.push('\u0000');
    }
    if (name === 'tc') {
      if (output.at(-1) === '\u0000') output.pop();
      output.push('\t');
    }
    if (name === 'tr') {
      if (output.at(-1) === '\t') output.pop();
      output.push('\n');
    }
  });
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(xml);
  p.write(decoded).close();
  if (bad || !hasBody || !sawRoot) return null;
  return output.join('').replaceAll('\u0000', '\n').trim() || null;
}
export async function readSimpleDocx(bytes) {
  if (bytes.byteLength > MAX_SOURCE) return null;
  try {
    const part = await readPart(bytes);
    return part ? sourceText(part) : null;
  } catch {
    return null;
  }
}
export function chooseDocxIndexText(pdfText, sourceText) {
  if (!sourceText || pdfText.length > 250000 || sourceText.length > 250000) return pdfText;
  const spaced = (s) => s.normalize('NFC').replace(/\s+/gu, ' ').trim();
  const a = spaced(pdfText),
    b = spaced(sourceText);
  if (a === b) return pdfText;
  // Limit the alternative to the observed displaced Vietnamese-letter symptom.
  const detached = (s) => s.match(/(?<![\p{L}\p{M}])[\u1EA0-\u1EF9](?![\p{L}\p{M}])/gu)?.length ?? 0;
  if (detached(a) <= detached(b)) return pdfText;
  const bag = (s) => [...s.replace(/ /g, '')].sort().join('');
  return bag(a) === bag(b) ? sourceText : pdfText;
}
