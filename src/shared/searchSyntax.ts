/**
 * Search syntax of the document list: free words plus `key:value` terms, as in modern web apps.
 *
 *   rechnung title:"Strom 2024" tag:steuer -tag:erledigt correspondent:adac created:2024 asn:17
 *
 * Shared by the server (which resolves names to ids) and the browser (autocomplete, help).
 */
import { localDay } from './dates.js';

export type SearchKey = 'title' | 'text' | 'correspondent' | 'tag' | 'type' | 'customField' | 'created' | 'added' | 'asn' | 'id' | 'library';

export interface SearchKeyInfo {
  key: SearchKey;
  /** Spellings that mean this key (the first one is shown). */
  aliases: string[];
  example: string;
  description: string;
  /** Values come from these names (autocomplete). */
  values?: 'tags' | 'correspondents' | 'documentTypes' | 'libraries';
  negatable?: boolean;
}

export const SEARCH_KEYS: SearchKeyInfo[] = [
  { key: 'title', aliases: ['title', 'titel'], example: 'title:"Strom 2024"', description: 'Words in the title', negatable: true },
  { key: 'text', aliases: ['text', 'content', 'body', 'inhalt'], example: 'text:kündigung', description: 'Words in the text of the document', negatable: true },
  { key: 'correspondent', aliases: ['correspondent', 'from', 'sender', 'von', 'korrespondent'], example: 'correspondent:adac', description: 'Correspondent (part of the name is enough)', values: 'correspondents', negatable: true },
  { key: 'tag', aliases: ['tag', 'tags'], example: 'tag:steuer', description: 'Has this tag (each tag: all must match)', values: 'tags', negatable: true },
  { key: 'type', aliases: ['type', 'doctype', 'documenttype', 'typ', 'dokumenttyp'], example: 'type:rechnung', description: 'Document type', values: 'documentTypes', negatable: true },
  { key: 'customField', aliases: ['cf'], example: 'cf:"Rechnungsnummer":"INV-2024"', description: 'Custom field: field and value (part of each is enough, quotes keep spaces)', negatable: true },
  { key: 'created', aliases: ['created', 'date', 'datum', 'erstellt'], example: 'created:2024-03', description: 'Document date: 2024, 2024-03, 2024-03-15, >2024-01-01, 2023..2024' },
  { key: 'added', aliases: ['added', 'hinzugefuegt', 'hinzugefügt'], example: 'added:>2025-01-01', description: 'Added to the archive (same forms as created)' },
  { key: 'asn', aliases: ['asn'], example: 'asn:17', description: 'Archive serial number' },
  { key: 'id', aliases: ['id'], example: 'id:120,121', description: 'Document ids' },
  { key: 'library', aliases: ['library', 'lib', 'bibliothek'], example: 'library:familie', description: 'Library (built-in archive)', values: 'libraries', negatable: false },
];

const ALIAS = new Map(SEARCH_KEYS.flatMap((k) => k.aliases.map((a) => [a, k.key] as const)));

export interface SearchTerm {
  key: SearchKey;
  value: string;
  /** Custom fields: the field name the value applies to. */
  field?: string;
  negate: boolean;
  /** In quotes: these words together. `open`: without the closing quote (still being typed). */
  quotes?: 'closed' | 'open';
}

export interface ParsedSearch {
  /** Free words and "phrases" (for the full text search), in the original order. */
  text: string;
  /** Words and "phrases" to exclude (-word, -"two words"). */
  exclude: string[];
  terms: SearchTerm[];
}

interface Token {
  start: number;
  end: number;
  negate: boolean;
  /** Known key (lower case, resolved alias). */
  key?: SearchKey;
  /** The key as typed (also unknown ones). */
  keyText?: string;
  /** Custom fields: the field name, and whether its colon (and so a value) is already typed. */
  field?: string;
  hasContent?: boolean;
  value: string;
  quoted: boolean;
  /** The closing quote is there. */
  closed: boolean;
  raw: string;
}

function tokenize(input: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < input.length) {
    while (i < input.length && /\s/.test(input[i])) i++;
    if (i >= input.length) break;
    const start = i;
    let negate = false;
    if (input[i] === '-' && i + 1 < input.length && !/\s/.test(input[i + 1])) {
      negate = true;
      i++;
    }
    let keyText: string | undefined;
    const m = /^([\p{L}_]+):/u.exec(input.slice(i));
    if (m) {
      keyText = m[1];
      i += m[0].length;
    }
    const key = keyText ? ALIAS.get(keyText.toLowerCase()) : undefined;
    if (key === 'customField') {
      // The field name up to its colon – spaces need no quotes because the colon ends the name
      // (a quoted name also keeps spaces); the value follows the second colon, quoted when it has spaces.
      let field: string;
      if (input[i] === '"') {
        const close = input.indexOf('"', i + 1);
        field = input.slice(i + 1, close < 0 ? input.length : close);
        i = close < 0 ? input.length : close + 1;
      } else {
        const colon = input.indexOf(':', i);
        field = input.slice(i, colon < 0 ? input.length : colon);
        i = colon < 0 ? input.length : colon;
      }
      let hasContent = false;
      let value = '';
      let quoted = false;
      let closed = false;
      if (input[i] === ':') {
        hasContent = true;
        i++;
        if (input[i] === '"') {
          quoted = true;
          const close = input.indexOf('"', i + 1);
          closed = close >= 0;
          value = input.slice(i + 1, close < 0 ? input.length : close);
          i = close < 0 ? input.length : close + 1;
        } else {
          const s = i;
          while (i < input.length && !/\s/.test(input[i])) i++;
          value = input.slice(s, i);
        }
      }
      out.push({ start, end: i, negate, key, keyText, field, hasContent, value, quoted, closed, raw: input.slice(start, i) });
      continue;
    }
    let value: string;
    let quoted = false;
    let closed = false;
    if (input[i] === '"') {
      quoted = true;
      const close = input.indexOf('"', i + 1);
      closed = close >= 0;
      value = input.slice(i + 1, close < 0 ? input.length : close);
      i = close < 0 ? input.length : close + 1;
    } else {
      const s = i;
      while (i < input.length && !/\s/.test(input[i])) i++;
      value = input.slice(s, i);
    }
    out.push({ start, end: i, negate, key, keyText, value, quoted, closed, raw: input.slice(start, i) });
  }
  return out;
}

const quote = (words: string, closed: boolean): string => `"${words}${closed ? '"' : ''}`;

/** The value of a term as typed, with its quotes. */
export function termText(t: SearchTerm): string {
  return t.quotes ? quote(t.value, t.quotes === 'closed') : t.value;
}

/** The words and "phrases" of a text without key:value terms, e.g. of ParsedSearch.text. */
export function splitWords(text: string): { value: string; quoted: boolean; closed: boolean }[] {
  const out: { value: string; quoted: boolean; closed: boolean }[] = [];
  for (const m of text.matchAll(/"([^"]*)("|$)|\S+/g)) {
    const quoted = m[1] !== undefined;
    out.push({ value: quoted ? m[1] : m[0], quoted, closed: quoted && m[2] === '"' });
  }
  return out;
}

/** Split a search into free text, excluded words and key:value terms. Unknown keys stay text ("http://…"). */
export function parseSearch(input: string): ParsedSearch {
  const text: string[] = [];
  const exclude: string[] = [];
  const terms: SearchTerm[] = [];
  for (const t of tokenize(input)) {
    if (t.key) {
      if (t.key === 'customField') {
        const field = t.field?.trim() ?? '';
        if (field && t.value.trim())
          terms.push({
            key: t.key,
            field,
            value: t.value.trim(),
            negate: t.negate,
            ...(t.quoted ? { quotes: t.closed ? 'closed' : 'open' } : {}),
          });
      } else if (t.value.trim())
        terms.push({ key: t.key, value: t.value.trim(), negate: t.negate, ...(t.quoted ? { quotes: t.closed ? 'closed' : 'open' } : {}) });
      continue;
    }
    const word = t.keyText ? `${t.keyText}:${t.value}` : t.value;
    if (!word.trim()) continue;
    (t.negate ? exclude : text).push(t.quoted && !t.keyText ? quote(word, t.closed) : word);
  }
  return { text: text.join(' '), exclude, terms };
}

/** Whether the search uses the syntax (then the server interprets it). */
export function hasSearchSyntax(input: string): boolean {
  return tokenize(input).some((t) => t.key || (t.negate && t.value));
}

/** The token at the cursor (autocomplete): its key, the value typed so far and where it is. */
export function tokenAt(input: string, cursor: number): {
  start: number;
  end: number;
  negate: boolean;
  key?: SearchKey;
  keyText?: string;
  field?: string;
  hasContent?: boolean;
  value: string;
} | null {
  const t = tokenize(input).find((x) => cursor >= x.start && cursor <= x.end);
  if (!t) return null;
  return {
    start: t.start,
    end: t.end,
    negate: t.negate,
    key: t.key,
    keyText: t.keyText,
    ...(t.field !== undefined ? { field: t.field, hasContent: t.hasContent } : {}),
    value: t.value,
  };
}

/** A value for the search: quoted when it has spaces or quotes are needed. */
export function searchValue(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '')}"` : value;
}

// ------------------------------------------------------------------ dates

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function shift(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** First and last day of a year, month or day: 2024, 2024-03, 2024-03-15, 15.03.2024, 03.2024. */
function period(v: string): { from: string; to: string } | null {
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})$/.exec(v))) return { from: `${m[1]}-01-01`, to: `${m[1]}-12-31` };
  if ((m = /^(\d{4})-(\d{1,2})$/.exec(v)) || (m = /^(\d{1,2})[./](\d{4})$/.exec(v))) {
    const [y, mo] = m[1].length === 4 ? [Number(m[1]), Number(m[2])] : [Number(m[2]), Number(m[1])];
    if (mo < 1 || mo > 12) return null;
    return { from: iso(y, mo, 1), to: iso(y, mo, lastDay(y, mo)) };
  }
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v)) || (m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(v))) {
    const [y, mo, d] = m[1].length === 4 ? [Number(m[1]), Number(m[2]), Number(m[3])] : [Number(m[3]), Number(m[2]), Number(m[1])];
    if (mo < 1 || mo > 12 || d < 1 || d > lastDay(y, mo)) return null;
    const day = iso(y, mo, d);
    return { from: day, to: day };
  }
  return null;
}

/** Date range of a created:/added: value; null when it cannot be read. `to` is inclusive. */
export function parseDateRange(value: string, today = new Date()): { from?: string; to?: string } | null {
  const v = value.trim().toLowerCase();
  const todayIso = localDay(today);
  if (v === 'today' || v === 'heute') return { from: todayIso, to: todayIso };
  if (v === 'yesterday' || v === 'gestern') return { from: shift(todayIso, -1), to: shift(todayIso, -1) };
  let m: RegExpExecArray | null;
  if ((m = /^(>=|<=|>|<)(.+)$/.exec(v))) {
    const p = period(m[2]);
    if (!p) return null;
    if (m[1] === '>') return { from: shift(p.to, 1) };
    if (m[1] === '>=') return { from: p.from };
    if (m[1] === '<') return { to: shift(p.from, -1) };
    return { to: p.to };
  }
  if ((m = /^(.*)\.\.(.*)$/.exec(v))) {
    const a = m[1] ? period(m[1]) : null;
    const b = m[2] ? period(m[2]) : null;
    if ((m[1] && !a) || (m[2] && !b) || (!a && !b)) return null;
    return { ...(a ? { from: a.from } : {}), ...(b ? { to: b.to } : {}) };
  }
  return period(v);
}
