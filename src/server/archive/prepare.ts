/**
 * What the intake learns from a file before it is stored: its text, page count, a title and date
 * where the file has them (HTML title, e-mail subject and date) and – with the Office converter – an
 * archived PDF (Office documents always; HTML pages and e-mails when the converter is on, made after
 * storing: see pagePdfs.ts).
 */
import { describeError } from '../util/http.js';
import { logger } from '../logger.js';
import { WRITER_EXTENSIONS, type OfficeService } from '../office/service.js';
import { inspectFile } from './files.js';
import { kindOf, OFFICE_EXTENSIONS } from './formats.js';
import { readTextFile } from './textFormats.js';

const log = logger.child({ module: 'intake' });

export interface PreparedFile {
  text: string;
  pages: number | null;
  /** A PDF made of the file (kept next to the original). */
  archive: Uint8Array | null;
  title?: string;
  /** YYYY-MM-DD */
  created?: string;
  /** HTML pages and e-mails with the converter on: the page whose PDF is made after storing (#1161). */
  pdfLater?: string;
}

export type Converter = Pick<OfficeService, 'ready' | 'toPdf'> & Partial<Pick<OfficeService, 'writerText'>>;

export async function prepareFile(bytes: Uint8Array, mime: string, office: Converter | null): Promise<PreparedFile> {
  const kind = kindOf(mime);
  if (kind === 'office') {
    if (!office) throw new Error('No Office converter');
    const ext = OFFICE_EXTENSIONS[mime] ?? 'docx';
    const pdf = await office.toPdf(bytes, ext);
    const info = await inspectFile(pdf, 'application/pdf');
    let text = info.text;
    // Word and other text documents: the text from LibreOffice itself, not from the PDF, where
    // letters can come in another order (#1111). The text of the PDF if that does not work.
    if (WRITER_EXTENSIONS.has(ext) && office.writerText) {
      try {
        text = (await office.writerText(bytes, ext)) || info.text;
      } catch (err) {
        log.warn(`The text of the ${ext} document is read from its PDF: ${describeError(err)}`);
      }
    }
    return { text, pages: info.pages, archive: pdf };
  }
  if (kind === 'text' || kind === 'html' || kind === 'mail') {
    const content = await readTextFile(bytes, mime);
    // A faithful PDF of HTML pages and e-mails (layout, pictures) follows after storing: the text is
    // there without it, so the mail check does not wait for the converter (#1161).
    return {
      text: content.text,
      pages: null,
      archive: null,
      title: content.title,
      created: content.created,
      pdfLater: content.page && office?.ready() ? content.page : undefined,
    };
  }
  const info = await inspectFile(bytes, mime);
  return { text: info.text, pages: info.pages, archive: null };
}
