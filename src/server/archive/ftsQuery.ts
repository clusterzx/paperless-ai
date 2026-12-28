/**
 * From what someone types into the search of the built-in archive to a condition of its full text
 * index (docs/guide/search-and-metadata.md). Unlike a question to the archive (rag/text.ts), where
 * any matching word helps, every word typed here must be in the document, so a word may only be
 * left out when it cannot matter:
 *
 *   rechnung strom       both words; endings of longer words do not count ("Rechnungen")
 *   rec                  the last word may be unfinished: its beginning is enough, however short,
 *                        also of numbers - otherwise a document disappears while its title is
 *                        typed (#1189)
 *   rechnung             also inside a word ("Stromrechnung"), from five letters on; with four only
 *                        at its end ("Krankenhaus"): "zahl" or "eine" is inside too many others
 *   "Example Ltd"        in quotes: these words next to each other, exactly as typed (#1186)
 *   A&B, 1&2, E.ON       names with single letters stay together, too
 *
 * The expression quotes every word: nobody can use the syntax of FTS5 by accident or on purpose.
 */
import { splitWords } from '../../shared/searchSyntax.js';
import { isStopWord, stem } from '../rag/text.js';
import { foldWord } from './words.js';

/** Words that stand next to each other (mostly one); `prefix`: the last one may go on. */
export interface FtsTerm {
  tokens: string[];
  prefix: boolean;
  /** Enough inside another word, too (with four letters: at its end). */
  part?: string;
}

const MAX_TERMS = 24;
/** Each takes a pass over the list of words: only for the first words of a long text. */
const MAX_PARTS = 6;
const TOKENS = /[\p{L}\p{N}\p{M}]+/gu;
/** Words joined by hyphens belong together ("Kfz-Versicherung"). */
const GROUPS = /[\p{L}\p{N}\p{M}]+(?:-+[\p{L}\p{N}\p{M}]+)*/gu;
const tokensOf = (text: string): string[] => text.match(TOKENS) ?? [];

/** The pieces of a word at its apostrophes that carry its meaning: "d'électricité", "O'Brien's". */
function meaningful(word: string): string[] {
  const pieces = word
    .replace(/['’](?:ll|re|ve)$/, '')
    .split(/['’]/)
    .filter((p) => tokensOf(p).length);
  if (pieces.length < 2) return pieces;
  const kept = pieces.filter((p) => p.length > 1 && !isStopWord(p));
  return kept.length ? kept : pieces.slice(-1);
}

/** The words of an unquoted word as the index has them: one term, or several that must all be there. */
function groupsOf(word: string): string[][] {
  return meaningful(word).flatMap((piece) => {
    const all = tokensOf(piece);
    // A letter on its own is in almost every document: "A&B" means both, next to each other.
    if (all.length > 1 && all.some((t) => [...t].length === 1)) return [all];
    return (piece.match(GROUPS) ?? []).map(tokensOf);
  });
}

function term(tokens: string[], unfinished: boolean): FtsTerm {
  const whole = tokens.join('-');
  // "E.ON" is not the beginning of "e one": of a name with a single letter only a long last word is.
  const name = tokens.some((t) => [...t].length === 1);
  if ((name ? tokens.at(-1)! : whole).length < 4 || /^\d+$/.test(whole)) return { tokens, prefix: unfinished };
  return { tokens: stem(whole).split('-'), prefix: true };
}

/** What to look for inside of other words: the word without the ending of a plural. */
function partOf(tokens: string[]): string | undefined {
  const [word] = tokens;
  if (tokens.length > 1 || !/^[\p{L}\p{M}]{4,}$/u.test(word) || isStopWord(word)) return undefined;
  const singular = word.replace(/(?:en|es|e|n|s)$/, '');
  return singular.length > 4 ? singular : word;
}

/**
 * What a search text asks for; empty when it has no letter or digit. `typing`: the last word may be
 * unfinished (not for words that leave documents out: "-ab" must not leave out "Abrechnung").
 */
export function ftsTerms(text: string, typing = true): FtsTerm[] {
  const words = splitWords(text.toLowerCase().normalize('NFC')).filter((w) => tokensOf(w.value).length);
  const found = new Map<string, FtsTerm & { stop: boolean }>();
  words.forEach((w, i) => {
    const last = typing && i === words.length - 1;
    const add = (t: FtsTerm, stop: boolean) => found.set(`${expression(t)} ${t.part ?? ''}`, { ...t, stop });
    if (w.quoted) return add({ tokens: tokensOf(w.value), prefix: last && !w.closed }, false);
    const groups = groupsOf(w.value);
    groups.forEach((tokens, g) =>
      add(
        { ...term(tokens, last && g === groups.length - 1), part: partOf(tokens) },
        tokens.length === 1 && isStopWord(tokens[0]),
      ),
    );
  });
  const all = [...found.values()];
  const kept = all.some((t) => !t.stop) ? all.filter((t) => !t.stop) : all;
  let parts = 0;
  return kept
    .slice(0, MAX_TERMS)
    .map(({ tokens, prefix, part }) => (part && parts++ < MAX_PARTS ? { tokens, prefix, part } : { tokens, prefix }));
}

const expression = (t: FtsTerm): string => `"${t.tokens.join(' ')}"${t.prefix ? '*' : ''}`;

/** The condition for lib_fts (whole words and beginnings), in one column or all of them; null when the text has nothing to search for. */
export function ftsMatch(text: string, opts: { column?: 'title' | 'body'; any?: boolean } = {}): string | null {
  const terms = ftsTerms(text, !opts.any).map(expression);
  if (!terms.length) return null;
  const all = terms.join(opts.any ? ' OR ' : ' AND ');
  return opts.column ? `${opts.column} : (${all})` : all;
}

/** The same as a condition for the id of a document, with the words that have a word of the text inside. */
export function ftsWhere(
  id: string,
  text: string,
  column?: 'title' | 'body',
): { sql: string; params: string[]; parts: boolean } | null {
  const terms = ftsTerms(text);
  if (!terms.length) return null;
  const col = column ? `${column} : ` : '';
  const conds: string[] = [];
  const params: string[] = [];
  const whole = terms.filter((t) => !t.part);
  if (whole.length) {
    conds.push(`${id} IN (SELECT rowid FROM lib_fts WHERE lib_fts MATCH ?)`);
    params.push(`${col}(${whole.map(expression).join(' AND ')})`);
  }
  for (const t of terms) {
    if (!t.part) continue;
    const part = foldWord(t.part);
    const inside =
      part.length > 4 ? 'instr(w.word, ?) > 1' : `substr(w.word, -${part.length}) = ? AND length(w.word) > ${part.length}`;
    conds.push(
      `${id} IN (SELECT rowid FROM lib_fts WHERE lib_fts MATCH ? UNION ALL
        SELECT f.rowid FROM lib_words w CROSS JOIN lib_fts f WHERE ${inside} AND f.lib_fts MATCH ? || w.word || '"')`,
    );
    params.push(`${col}(${expression(t)})`, part, `${col}"`);
  }
  return { sql: conds.join(' AND '), params, parts: whole.length < terms.length };
}

/** The words of a search in a text, for highlighting; null when there is nothing to search for. */
export function ftsHighlight(text: string): RegExp | null {
  const terms = ftsTerms(text);
  if (!terms.length) return null;
  const letter = '[\\p{L}\\p{N}\\p{M}]';
  const inside = (part: string) => `|${letter}+${part}${part.length > 4 ? `${letter}*` : `(?!${letter})`}`;
  const one = (t: FtsTerm) =>
    t.tokens.join('[^\\p{L}\\p{N}\\p{M}]+') + (t.prefix ? `${letter}*` : `(?!${letter})`) + (t.part ? inside(t.part) : '');
  return new RegExp(`(?<!${letter})(?:${terms.map(one).join('|')})`, 'giu');
}
