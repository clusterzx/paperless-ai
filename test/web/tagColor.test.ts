/** Colours of tags (#1116): the own one, or one by the name; readable text on it. */
import { describe, expect, it } from 'vitest';
import { tagColor, textOn } from '../../src/web/lib/tagColor.js';

describe('tag colours', () => {
  it('takes the colour of a tag, else always the same one for a name', () => {
    expect(tagColor('Steuer', '#a6cee3')).toBe('#a6cee3');
    expect(tagColor('Steuer', ' #ABC ')).toBe('#ABC');
    const picked = tagColor('Steuer', null);
    expect(picked).toMatch(/^#[0-9a-f]{6}$/);
    expect(tagColor('steuer ', undefined)).toBe(picked); // case and spaces do not matter
    expect(tagColor('Steuer', 'not a colour')).toBe(picked);
    expect(new Set(['Rechnung', 'Versicherung', 'Auto', 'Steuer', 'Strom', 'Telefon', 'Wohnung'].map((n) => tagColor(n))).size).toBeGreaterThan(3);
  });

  it('writes black or white, whichever reads better', () => {
    expect(textOn('#ffffff')).toBe('#000000');
    expect(textOn('#a6cee3')).toBe('#000000'); // the light blue of Paperless-ngx
    expect(textOn('#000000')).toBe('#ffffff');
    expect(textOn('#4f46e5')).toBe('#ffffff');
    expect(textOn('#ff0')).toBe('#000000');
  });
});
