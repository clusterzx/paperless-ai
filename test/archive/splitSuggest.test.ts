import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { isBlankImage } from '../../src/server/archive/files.js';
import { pageExcerpt, partsOfAnswer } from '../../src/server/archive/splitSuggest.js';

describe('split suggestion', () => {
  it('sends the top and the bottom of a page only', () => {
    const text = Array.from({ length: 30 }, (_, i) => `Zeile ${i + 1}`).join('\n');
    expect(pageExcerpt(text, 2, 1)).toBe('Zeile 1\nZeile 2\n[…]\nZeile 30');
    expect(pageExcerpt('a\n\n  b  c ', 2, 1)).toBe('a\nb c');
  });

  it('takes dust and shine-through for blank, but no signature and no pencil', async () => {
    const page = async (content: string, paper = '#fff') => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1130"><rect width="800" height="1130" fill="${paper}"/>${content}</svg>`;
      const { data, info } = await sharp(Buffer.from(svg)).greyscale().extractChannel(0).raw().toBuffer({ resolveWithObject: true });
      return isBlankImage(data, info.width, info.height);
    };
    const line = (colour: string) => `<path d="M300 600 q20 -60 40 0 t40 0 t40 0 t60 -10" stroke="${colour}" fill="none" stroke-width="1.5"/>`;
    expect(await page('')).toBe(true);
    expect(await page('', '#d8d0c0')).toBe(true);
    expect(await page('<circle cx="60" cy="400" r="4"/><rect x="0" y="0" width="15" height="1130"/>')).toBe(true);
    expect(await page('<rect x="100" y="100" width="600" height="800" fill="#e8e8e8"/>')).toBe(true);
    expect(await page(line('#335'))).toBe(false);
    expect(await page(line('#999'))).toBe(false);
  });

  it('covers every page once, whatever the model answers', () => {
    const doc = (first_page: unknown, title = 'x') => ({ first_page, title, confidence: 0.9 });
    const ranges = (documents: unknown[]) => partsOfAnswer({ documents }, 6).map((d) => [d.from, d.to]);
    expect(ranges([doc(1), doc(3), doc(4)])).toEqual([[1, 2], [3, 3], [4, 6]]);
    // Out of order, twice, outside the file, not a number.
    expect(ranges([doc(4), doc(1), doc(4), doc(9), doc('?'), doc(0)])).toEqual([[1, 3], [4, 6]]);
    // Page 1 forgotten: its document is there, and marked as unsure.
    expect(partsOfAnswer({ documents: [doc(3)] }, 6)[0]).toEqual({ from: 1, to: 2, title: '', confidence: 0 });
    expect(() => partsOfAnswer({ documents: [] }, 6)).toThrow(/did not name/);
    expect(() => partsOfAnswer({}, 6)).toThrow(/did not name/);
  });
});
