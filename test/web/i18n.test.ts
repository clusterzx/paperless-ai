/**
 * The German interface: every text of the web interface given to t() / tr() has a translation with
 * the same placeholders, and the dictionary holds no texts the interface no longer uses.
 */
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkFiles, extractTexts, placeholders, webFiles } from '../../scripts/i18n-check.js';
import { de } from '../../src/web/i18n/de/index.js';

describe('German interface', () => {
  it('finds the texts given to t() and tr()', () => {
    expect(
      extractTexts(
        `t('Save'); tr("Connected as {name}", { name }); t(\`{n} file(s)\`, { n }); set('x'); a.t('no'); t(label); t('It\\'s')`,
      ),
    ).toEqual(['Save', 'Connected as {name}', '{n} file(s)', "It's"]);
    expect(placeholders('{n} von {total}')).toEqual(['n', 'total']);
  });

  it('has every text translated, with the same placeholders', () => {
    const problems = checkFiles(webFiles(), de);
    expect(problems.map((p) => `${p.problem} ${p.file}: ${p.text}`)).toEqual([]);
  });

  it('holds no texts the interface does not use', () => {
    const used = new Set(webFiles().flatMap((f) => extractTexts(fs.readFileSync(f, 'utf8'))));
    expect(Object.keys(de).filter((k) => !used.has(k))).toEqual([]);
  });
});
