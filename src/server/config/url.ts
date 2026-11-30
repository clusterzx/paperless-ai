import { trimEnd } from '../util/trim.js';

/** Strip a trailing "/api" (and slashes) from a Paperless URL. */
export function normalizePaperlessUrl(url: string): string {
  let u = trimEnd(url.trim());
  if (/\/api$/i.test(u)) u = u.slice(0, -4);
  return trimEnd(u);
}
