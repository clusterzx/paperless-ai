/** Where the interface draws PDFs itself instead of leaving them to the browser. */
import { describe, expect, it } from 'vitest';
import { showsPdfInFrame } from '../../src/web/lib/pdf.js';

const desktop = () => false;
const phone = () => true;

describe('PDF viewer of the browser', () => {
  it('is used on a desktop', () => {
    expect(showsPdfInFrame({ pdfViewerEnabled: true }, desktop)).toBe(true);
    expect(showsPdfInFrame({}, desktop)).toBe(true); // older browsers do not say
  });

  it('is not used where the browser has none', () => {
    expect(showsPdfInFrame({ pdfViewerEnabled: false }, desktop)).toBe(false);
  });

  it('is not used on phones and tablets, whatever they report (iOS shows only the first page)', () => {
    expect(showsPdfInFrame({ pdfViewerEnabled: true }, phone)).toBe(false);
    expect(showsPdfInFrame({ pdfViewerEnabled: false }, phone)).toBe(false);
  });
});
