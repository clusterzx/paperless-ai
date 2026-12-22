/**
 * Lenient normalisation of the JSON returned by the model into a
 * DocumentSuggestion. Accepts the various shapes models (and older prompts)
 * produce, e.g. custom_fields as an index-keyed object.
 */
import { EVENT_KINDS, type DocumentSuggestion, type EventKind, type SuggestedEvent } from '../../shared/api.js';
import { normalizeDigits } from '../../shared/numbers.js';
import { normalizeDate } from './dates.js';

const EMPTY = /^(|null|none|unknown|unbekannt|n\/a|na|-|nicht angegeben|not specified|undefined)$/i;

function cleanString(v: unknown, max = 256): string | null {
  if (typeof v === 'number') v = String(v);
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  if (EMPTY.test(s)) return null;
  return s.slice(0, max);
}

function cleanTags(v: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(v)) list = v;
  else if (typeof v === 'string') list = v.split(/[,;]/);
  const out = new Map<string, string>();
  for (const item of list) {
    const name = cleanString(typeof item === 'object' && item ? (item as { name?: unknown }).name : item, 128)?.replace(/^#/, '');
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), name);
  }
  return [...out.values()].slice(0, 25);
}

/** A custom field value as text: line breaks are kept (long text fields), lists and objects are flattened. */
function fieldValue(v: unknown): string | null {
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return fieldValue(v.map((x) => fieldValue(x)).filter(Boolean).join(', '));
  if (v && typeof v === 'object') {
    const parts = Object.entries(v).map(([k, x]) => [k, fieldValue(x)] as const).filter(([, x]) => x);
    return fieldValue(parts.map(([k, x]) => `${k}: ${x}`).join('\n'));
  }
  if (typeof v !== 'string') return null;
  const s = v
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return EMPTY.test(s) ? null : s.slice(0, 5000);
}

function cleanCustomFields(v: unknown): { field_name: string; value: string }[] {
  const entries: { field_name: unknown; value: unknown }[] = [];
  if (Array.isArray(v)) {
    for (const item of v) if (item && typeof item === 'object') entries.push(item as { field_name: unknown; value: unknown });
  } else if (v && typeof v === 'object') {
    for (const [key, item] of Object.entries(v)) {
      if (item && typeof item === 'object' && 'field_name' in item) entries.push(item as { field_name: unknown; value: unknown });
      else entries.push({ field_name: key, value: item });
    }
  }
  const out: { field_name: string; value: string }[] = [];
  for (const e of entries) {
    const name = cleanString(e.field_name ?? (e as { name?: unknown }).name, 128);
    const value = fieldValue(e.value);
    if (!name || !value || /fill in the value/i.test(value)) continue;
    if (!out.some((o) => o.field_name.toLowerCase() === name.toLowerCase())) out.push({ field_name: name, value });
  }
  return out;
}

/** Words models use for the kind of a date (also in German). */
const KIND_WORDS: [RegExp, EventKind][] = [
  [/appoint|meeting|termin|visit|besuch|consult|untersuch/, 'appointment'],
  [/due|pay|zahl|fällig|faellig|rate|instal/, 'due'],
  [/deadline|frist|cancel|kündig|kuendig|object|widerspruch|submit|einreich|apply|antrag/, 'deadline'],
  [/expir|renew|ablauf|verläng|verlaeng|gültig|gueltig|valid|warrant|garantie/, 'expiry'],
];

function cleanTime(v: unknown): string | null {
  const m = typeof v === 'string' ? /^(\d{1,2})[:.h](\d{2})/.exec(normalizeDigits(v).trim()) : null;
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function cleanKind(v: unknown): EventKind {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if ((EVENT_KINDS as readonly string[]).includes(s)) return s as EventKind;
  return KIND_WORDS.find(([re]) => re.test(s))?.[1] ?? 'other';
}

/** Dates with a title and a valid date; at most 20, no duplicates. */
export function cleanEvents(v: unknown): SuggestedEvent[] {
  if (!Array.isArray(v)) return [];
  const out: SuggestedEvent[] = [];
  for (const item of v) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Record<string, unknown>;
    const title = cleanString(e.title ?? e.summary ?? e.name ?? e.description, 200);
    const date = normalizeDate(e.date ?? e.day);
    if (!title || !date) continue;
    if (out.some((o) => o.date === date && o.title.toLowerCase() === title.toLowerCase())) continue;
    out.push({ title, date, time: cleanTime(e.time), kind: cleanKind(e.kind ?? e.type) });
    if (out.length >= 20) break;
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? ''));
}

export function normalizeSuggestion(raw: Record<string, unknown>): DocumentSuggestion {
  // Some models nest the result, e.g. {"document": {...}} or {"result": {...}}.
  const inner = ['document', 'result', 'data', 'analysis'].map((k) => raw[k]).find((v) => v && typeof v === 'object' && !Array.isArray(v));
  const r = (inner && !('title' in raw) && !('tags' in raw) ? inner : raw) as Record<string, unknown>;
  const language = cleanString(r.language, 16);
  return {
    title: cleanString(r.title, 512),
    correspondent: cleanString(r.correspondent, 128),
    tags: cleanTags(r.tags),
    document_type: cleanString(r.document_type ?? r.documentType ?? r.type, 128),
    document_date: normalizeDate(r.document_date ?? r.documentDate ?? r.date),
    language: language && language.toLowerCase() !== 'und' ? language.toLowerCase() : null,
    custom_fields: cleanCustomFields(r.custom_fields ?? r.customFields),
    events: cleanEvents(r.events ?? r.dates ?? r.appointments),
  };
}
