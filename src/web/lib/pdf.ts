/**
 * Whether this browser shows a PDF inside of the page (in an `iframe`).
 *
 * Browsers on phones and tablets do not: Chrome for Android shows an empty or broken frame, Safari on iOS
 * only the first page (although it reports a PDF viewer). There the interface draws the pages itself.
 */
export function showsPdfInFrame(nav: { pdfViewerEnabled?: boolean }, matches: (query: string) => boolean): boolean {
  if (nav.pdfViewerEnabled === false) return false;
  return !matches('(hover: none) and (pointer: coarse)');
}
