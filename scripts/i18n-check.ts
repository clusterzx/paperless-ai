/**
 * Checks the translations of the web interface: every literal text given to t() / tr() in the
 * given files (default: all of src/web) must be in every dictionary (German, French), with the same placeholders.
 *
 *   npx tsx scripts/i18n-check.ts [files…]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The literal texts of t('…') / tr('…') calls in a source file. */
export function extractTexts(source: string): string[] {
  const out: string[] = [];
  const re = /(?<![\w$.])(?:t|tr)\(\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\$])*)`)\s*[,)]/g;
  for (const m of source.matchAll(re)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? '';
    out.push(raw.replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n'));
  }
  return out;
}

export const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

export function webFiles(dir = 'src/web'): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'i18n') out.push(...webFiles(p));
    } else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts') && p !== path.join('src', 'web', 'lib', 'i18n.tsx'))
      out.push(p);
  }
  return out;
}

export interface I18nProblem {
  file: string;
  text: string;
  problem: 'missing' | 'placeholders';
}

export function checkFiles(files: string[], dict: Record<string, string>): I18nProblem[] {
  const problems: I18nProblem[] = [];
  for (const file of files) {
    for (const text of extractTexts(fs.readFileSync(file, 'utf8'))) {
      const translation = dict[text];
      if (translation === undefined) problems.push({ file, text, problem: 'missing' });
      else if (placeholders(translation).join() !== placeholders(text).join())
        problems.push({ file, text, problem: 'placeholders' });
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { de } = await import('../src/web/i18n/de/index.js');
  const { fr } = await import('../src/web/i18n/fr/index.js');
  const files = process.argv.slice(2).length ? process.argv.slice(2) : webFiles();
  const problems = Object.entries({ de, fr }).flatMap(([lang, dict]) => checkFiles(files, dict).map((p) => ({ lang, ...p })));
  for (const p of problems)
    console.log(`${p.lang} ${p.problem === 'missing' ? 'MISSING     ' : 'PLACEHOLDERS'} ${p.file}: ${JSON.stringify(p.text)}`);
  const texts = new Set(files.flatMap((f) => extractTexts(fs.readFileSync(f, 'utf8'))));
  console.log(`${texts.size} texts in ${files.length} file(s), ${problems.length} problem(s)`);
  process.exit(problems.length ? 1 : 0);
}
