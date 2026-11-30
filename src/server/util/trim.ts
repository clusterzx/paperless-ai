/** Small string helpers without dependencies (also checked with the web interface). */

/**
 * The text without the given character at its end. A scan from the end: `replace(/\/+$/, '')`
 * tries every run of the character and is slow on a long run that is not at the end.
 */
export function trimEnd(text: string, char = '/'): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end--;
  return text.slice(0, end);
}
