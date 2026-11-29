/**
 * Languages of the web interface: English (the texts in the code) and German.
 *
 * The English text is the key: `t('Save changes')` gives the German text when the interface is
 * German and the dictionary has it, else the English one – a missing translation never breaks
 * anything. Placeholders: `t('{n} document(s)', { n })`; with elements: `tr('Connected as {name}', { name: <b>…</b> })`.
 *
 * The language is fixed when the page loads (browser language, or the choice in the account menu,
 * kept in this browser) – changing it reloads the page. So `t()` also works in constants at module level.
 * Always pass a literal text to `t()`: test/web/i18n.test.ts finds them and checks the dictionary.
 *
 * A word with two meanings in German gets a context after "|": `t('Select|field type')` shows
 * "Select" in English and has a German text of its own.
 */
import { Fragment, type ReactNode } from 'react';
import { de } from '../i18n/de/index.js';

export type Lang = 'en' | 'de';
export const LANGUAGES: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'de', label: 'Deutsch' },
];
const STORAGE_KEY = 'pai-lang';

function detect(): Lang {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (stored === 'en' || stored === 'de') return stored;
  } catch {
    // no storage (private window): the browser language
  }
  const nav = globalThis.navigator;
  for (const l of nav?.languages?.length ? nav.languages : [nav?.language ?? 'en']) {
    const code = String(l).slice(0, 2).toLowerCase();
    if (code === 'de') return 'de';
    if (code === 'en') return 'en';
  }
  return 'en';
}

/** The language of this page load. */
export const lang: Lang = detect();
/** For Intl (dates, numbers): German when the interface is German, else the browser's own. */
export const locale: string | undefined = lang === 'de' ? 'de-DE' : undefined;
const dict: Record<string, string> = lang === 'de' ? de : {};
if (typeof document !== 'undefined') document.documentElement.lang = lang;

type Vars = Record<string, string | number | null | undefined>;

/** The text of a key: German from the dictionary, else the English text (without a "|context"). */
function lookup(text: string): string {
  const found = dict[text];
  if (found !== undefined) return found;
  const bar = text.indexOf('|');
  return bar < 0 ? text : text.slice(0, bar);
}

/** The text in the language of the interface, with its placeholders filled in. */
export function t(text: string, vars?: Vars): string {
  const s = lookup(text);
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? '') : m)) : s;
}

/** Like t(), with React elements for placeholders (a link or bold name inside a sentence). */
export function tr(text: string, parts: Record<string, ReactNode>): ReactNode {
  const s = lookup(text);
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of s.matchAll(/\{(\w+)\}/g)) {
    out.push(s.slice(last, m.index));
    out.push(<Fragment key={m.index}>{m[1] in parts ? parts[m[1]] : m[0]}</Fragment>);
    last = m.index + m[0].length;
  }
  out.push(s.slice(last));
  return out;
}

/** Switch the language (kept in this browser) – the page loads again. */
export function setLanguage(next: Lang): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // not kept – applies to this load only
  }
  window.location.reload();
}
