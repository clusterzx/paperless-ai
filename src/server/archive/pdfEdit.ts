/**
 * Editing PDFs of the archive (pdf-lib): put pages in a new order, turn them, leave pages out,
 * split a PDF into several, merge several into one. Pages are copied as they are – text layer,
 * images and fonts stay untouched, nothing is rendered again.
 */
import { degrees, PDFDocument } from 'pdf-lib';
import { ArchiveError } from '../backend/types.js';

/** Most pages one edit may produce. */
export const MAX_PAGES = 5000;

/** A page of the result: its number in the source (1 = first) and how far it is turned on top (0/90/180/270). */
export interface PageEdit {
  page: number;
  rotate?: number;
}

async function load(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ArchiveError(
      /encrypt/i.test(msg) ? 'The PDF is encrypted – it cannot be edited' : `The PDF cannot be read: ${msg.slice(0, 200)}`,
      400,
      'invalid_pdf',
    );
  }
}

const turn = (r: number | undefined) => {
  const v = (((Math.round((r ?? 0) / 90) * 90) % 360) + 360) % 360;
  return v;
};

async function save(doc: PDFDocument): Promise<Uint8Array> {
  return doc.save({ useObjectStreams: true });
}

export async function pageCount(bytes: Uint8Array): Promise<number> {
  return (await load(bytes)).getPageCount();
}

/**
 * A new PDF with these pages of the source, in this order, turned as given. `stable`: without the
 * dates pdf-lib writes, so the same pages give the same file (recognised as a duplicate).
 */
export async function editPages(bytes: Uint8Array, pages: PageEdit[], opts: { stable?: boolean } = {}): Promise<Uint8Array> {
  const src = await load(bytes);
  const total = src.getPageCount();
  if (!pages.length) throw new ArchiveError('At least one page must remain', 400, 'no_pages');
  if (pages.length > MAX_PAGES) throw new ArchiveError(`At most ${MAX_PAGES} pages`, 400, 'too_many_pages');
  for (const p of pages)
    if (!Number.isInteger(p.page) || p.page < 1 || p.page > total)
      throw new ArchiveError(`There is no page ${p.page} (the PDF has ${total})`, 400, 'invalid_page');
  const out = await PDFDocument.create(opts.stable ? { updateMetadata: false } : undefined);
  const copied = await out.copyPages(
    src,
    pages.map((p) => p.page - 1),
  );
  copied.forEach((page, i) => {
    const extra = turn(pages[i].rotate);
    if (extra) page.setRotation(degrees((page.getRotation().angle + extra) % 360));
    out.addPage(page);
  });
  return save(out);
}

/** Several PDFs, each with the given pages of the source (in their order). */
export async function splitPdf(bytes: Uint8Array, parts: number[][]): Promise<Uint8Array[]> {
  if (parts.length < 2) throw new ArchiveError('Split into at least two parts', 400, 'invalid_split');
  const results: Uint8Array[] = [];
  for (const part of parts)
    results.push(
      await editPages(
        bytes,
        part.map((page) => ({ page })),
      ),
    );
  return results;
}

/** One PDF of all pages of these PDFs, one after the other. */
export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  if (files.length < 2) throw new ArchiveError('Merge at least two documents', 400, 'invalid_merge');
  const out = await PDFDocument.create();
  for (const bytes of files) {
    const src = await load(bytes);
    if (out.getPageCount() + src.getPageCount() > MAX_PAGES)
      throw new ArchiveError(`At most ${MAX_PAGES} pages`, 400, 'too_many_pages');
    for (const page of await out.copyPages(src, src.getPageIndices())) out.addPage(page);
  }
  return save(out);
}

/**
 * Parts of a split from text like "1-3, 4, 5-8" (each comma starts a part); pages after the last
 * part are left out. Every page at most once.
 */
export function parseParts(spec: string, total: number): number[][] {
  const parts: number[][] = [];
  const seen = new Set<number>();
  for (const raw of spec.split(',')) {
    const t = raw.trim();
    if (!t) continue;
    const m = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(t);
    if (!m) throw new ArchiveError(`“${t}” is not a page or a range like 2-5`, 400, 'invalid_split');
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (from < 1 || to > total || from > to)
      throw new ArchiveError(`${t}: the PDF has pages 1 to ${total}`, 400, 'invalid_split');
    const part: number[] = [];
    for (let p = from; p <= to; p++) {
      if (seen.has(p)) throw new ArchiveError(`Page ${p} is in two parts`, 400, 'invalid_split');
      seen.add(p);
      part.push(p);
    }
    parts.push(part);
  }
  return parts;
}
