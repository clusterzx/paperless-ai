/**
 * Languages of the web interface: English (the texts in the code), German and French.
 *
 * The English text is the key: `t('Save changes')` gives the text of the dictionary of the
 * interface's language when it has it, else the English one – a missing translation never breaks
 * anything. Placeholders: `t('{n} document(s)', { n })`; with elements: `tr('Connected as {name}', { name: <b>…</b> })`.
 *
 * The language is fixed when the page loads (browser language, or the choice in the account menu,
 * kept in this browser) – changing it reloads the page. So `t()` also works in constants at module level.
 * Always pass a literal text to `t()`: test/web/i18n.test.ts finds them and checks the dictionaries.
 *
 * A word with two meanings in another language gets a context after "|": `t('Select|field type')`
 * shows "Select" in English and has a text of its own in the dictionaries.
 */
import { Fragment, type ReactNode } from 'react';
import { de } from '../i18n/de/index.js';
import { fr } from '../i18n/fr/index.js';

export type Lang = 'en' | 'de' | 'fr';
export const LANGUAGES: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'de', label: 'Deutsch' },
  { id: 'fr', label: 'Français' },
];
/** The dictionary of a language and its locale for Intl; English needs neither. */
const TRANSLATIONS: Partial<Record<Lang, { dict: Record<string, string>; locale: string }>> = {
  de: { dict: de, locale: 'de-DE' },
  fr: { dict: fr, locale: 'fr-FR' },
};
const STORAGE_KEY = 'pai-lang';

const known = (code: string | null | undefined): Lang | undefined => LANGUAGES.find((l) => l.id === code)?.id;

function detect(): Lang {
  try {
    const stored = known(globalThis.localStorage?.getItem(STORAGE_KEY));
    if (stored) return stored;
  } catch {
    // no storage (private window): the browser language
  }
  const nav = globalThis.navigator;
  for (const l of nav?.languages?.length ? nav.languages : [nav?.language ?? 'en']) {
    const found = known(String(l).slice(0, 2).toLowerCase());
    if (found) return found;
  }
  return 'en';
}

/** The language of this page load. */
export const lang: Lang = detect();
/** For Intl (dates, numbers): the locale of a translated interface, else the browser's own. */
export const locale: string | undefined = TRANSLATIONS[lang]?.locale;
const dict: Record<string, string> = TRANSLATIONS[lang]?.dict ?? {};
if (typeof document !== 'undefined') document.documentElement.lang = lang;

type Vars = Record<string, string | number | null | undefined>;

/** The text of a key: from the dictionary, else the English text (without a "|context"). */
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
