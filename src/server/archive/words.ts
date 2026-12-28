/**
 * The words of the built-in archive (docs/guide/search-and-metadata.md): the full text index only
 * finds the beginning of a word, so "rechnung" does not find "Stromrechnung". `lib_words` lists every
 * longer word of the index once; the words with the part someone typed are looked up in it first
 * (one pass over the list), then each of them in the full text index (ftsQuery.ts).
 *
 * Not one full text condition with all of these words joined by OR: FTS5 asks every one of them for
 * every document. 16,000 words in 100,000 documents took 16 s, one by one they take 0.3 s.
 */
import type { Database } from 'better-sqlite3';

/** `lib_fts_terms` shows what is in the full text index: to fill the list, and to tidy it up. */
export const LIB_WORDS = `
CREATE TABLE IF NOT EXISTS lib_words (word TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE VIRTUAL TABLE IF NOT EXISTS lib_fts_terms USING fts5vocab(lib_fts, 'row');
`;

const MAX_LENGTH = 64;

/** As the full text index writes words (unicode61, remove_diacritics 2): "Élan" is "elan". */
export const foldWord = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase();

/** Long enough to have a part that is searched for, and not only a number. */
const isListed = (word: string): boolean => word.length <= MAX_LENGTH && /\p{L}{5}/u.test(word);

/** Put the words of a text on the list. */
export function addWords(db: Database, text: string): void {
  const words = [...new Set(foldWord(text).match(/[\p{L}\p{N}\p{M}]+/gu) ?? [])].filter(isListed);
  if (words.length)
    db.prepare('INSERT OR IGNORE INTO lib_words (word) SELECT value FROM json_each(?)').run(JSON.stringify(words));
}

/** Fill the list from the full text index (an archive from before the list). */
export function fillWords(db: Database): void {
  db.function('is_listed_word', { deterministic: true }, (word) => (isListed(String(word)) ? 1 : 0));
  db.exec('INSERT OR IGNORE INTO lib_words (word) SELECT term FROM lib_fts_terms WHERE is_listed_word(term)');
}

/** Words that are in no document any more (deleted, or their text has changed). Takes seconds for a large archive: for a reader. */
export const UNUSED_WORDS = 'SELECT word FROM lib_words EXCEPT SELECT term FROM lib_fts_terms';

/** Words of the index that are not on the list (an older version ran in between); with a few that do not belong on it. */
export const MISSING_WORDS = `SELECT term AS word FROM lib_fts_terms WHERE length(term) BETWEEN 5 AND ${MAX_LENGTH} AND term GLOB '*[^0-9]*'
  EXCEPT SELECT word FROM lib_words`;

/** Take these words off the list, except those a document has got meanwhile. */
export function removeWords(db: Database, words: string[]): number {
  return db
    .prepare(
      `DELETE FROM lib_words WHERE word IN (SELECT value FROM json_each(?))
       AND NOT EXISTS (SELECT 1 FROM lib_fts_terms t WHERE t.term = lib_words.word)`,
    )
    .run(JSON.stringify(words)).changes;
}
