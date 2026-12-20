/**
 * The text of a Writer document (docx, doc, odt, rtf) from LibreOffice itself instead of from the PDF
 * made of it (#1111). The PDF can hold the letters in another order than they are read: Vietnamese
 * marks that LibreOffice takes from a fallback font come after the line, so "nghệ" is stored as
 * "ngh … ệ".
 *
 * The main text is LibreOffice's text export: in reading order, with list numbers and table rows.
 * It leaves out what is not in the main flow: headers, footers, text boxes (often the address of a
 * letter) and footnotes. Those come from the OpenDocument export of the same document, where every
 * paragraph is text: a paragraph that is not in the main text already is added (headers before it,
 * the rest after it).
 */
import { readZipEntry } from '../util/zip.js';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/** Whitespace as one space, letters composed: for comparing lines. */
const norm = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();

/** Elements whose content is not on the page: comments, deleted text, descriptions of pictures, pictures. */
const HIDDEN = new Set(['office:annotation', 'text:tracked-changes', 'svg:title', 'svg:desc', 'office:binary-data']);

/**
 * The paragraphs of an OpenDocument XML part, one line each (paragraphs in text boxes too). A
 * scanner over the tags, not a pattern that removes them: the text between tags is kept, the tags
 * themselves never are.
 */
export function odfLines(xml: string): string[] {
  let text = '';
  let hidden = 0;
  let pos = 0;
  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt < 0) {
      if (!hidden) text += xml.slice(pos);
      break;
    }
    if (!hidden) text += xml.slice(pos, lt);
    const gt = xml.indexOf('>', lt);
    if (gt < 0) break;
    const tag = xml.slice(lt + 1, gt);
    pos = gt + 1;
    if (tag.startsWith('?') || tag.startsWith('!')) continue;
    const closing = tag.startsWith('/');
    const selfClosing = tag.endsWith('/');
    const name = (closing ? tag.slice(1) : tag).split(/[\s/]/, 1)[0];
    if (HIDDEN.has(name)) {
      if (closing) hidden = Math.max(0, hidden - 1);
      else if (!selfClosing) hidden++;
      continue;
    }
    if (hidden) continue;
    if (name === 'text:s' && !closing) text += ' '.repeat(Math.min(Number(/text:c="(\d+)"/.exec(tag)?.[1] ?? 1), 50));
    else if (name === 'text:tab' && !closing) text += '\t';
    else if (name === 'text:line-break' && !closing) text += '\n';
    // Every paragraph on a line of its own, also one inside another (a text box anchored in it).
    else if (name === 'text:p' || name === 'text:h') text += '\n';
  }
  return decode(text)
    .split('\n')
    .map((l) =>
      l
        .normalize('NFC')
        .replace(/[ \t]+/g, ' ')
        .trim(),
    )
    .filter(Boolean);
}

/** Header and footer lines of the page styles (the master pages in styles.xml). */
function pageLines(styles: string, part: 'header' | 'footer'): string[] {
  const masters = /<office:master-styles\b[\s\S]*?<\/office:master-styles>/.exec(styles)?.[0] ?? '';
  const out: string[] = [];
  // <style:header>, -left and -first with their content (not <style:header-style>, not empty ones).
  const re = new RegExp(`<style:(${part}(?:-left|-first)?)(\\s[^>]*[^/>])?>([\\s\\S]*?)</style:\\1>`, 'g');
  for (const m of masters.matchAll(re)) out.push(...odfLines(m[3]));
  return out;
}

/**
 * The text export with what only the OpenDocument export holds. Without a readable OpenDocument
 * file, the text export alone.
 */
export function writerText(exported: string, odt: Uint8Array | null): string {
  const body = exported
    .replace(/^\uFEFF/, '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const content = odt ? readZipEntry(odt, 'content.xml')?.toString('utf8') : undefined;
  const styles = odt ? readZipEntry(odt, 'styles.xml')?.toString('utf8') : undefined;
  if (content === undefined && styles === undefined) return body;
  const known = norm(body);
  const seen = new Set<string>();
  const extra = (lines: string[]) =>
    lines.filter((l) => {
      const key = norm(l);
      if (!key || known.includes(key) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const header = extra(styles ? pageLines(styles, 'header') : []);
  const rest = extra(content ? odfLines(content) : []);
  const footer = extra(styles ? pageLines(styles, 'footer') : []);
  return [header.join('\n'), body, rest.join('\n'), footer.join('\n')].filter(Boolean).join('\n\n');
}
