import { describe, expect, it } from 'vitest';
import { currencyIn, formatMonetaryValue, parseMonetary } from '../../src/shared/numbers.js';

describe('amounts', () => {
  it('reads the stored form, written amounts and symbols', () => {
    expect(parseMonetary('EUR134.89')).toEqual({ currency: 'EUR', amount: 134.89 });
    expect(parseMonetary('134,89 €')).toEqual({ currency: 'EUR', amount: 134.89 });
    expect(parseMonetary('1.234,50 CHF')).toEqual({ currency: 'CHF', amount: 1234.5 });
    expect(parseMonetary('12.5')).toEqual({ currency: null, amount: 12.5 });
    expect(parseMonetary('')).toEqual({ currency: null, amount: null });
  });

  // Arabic invoice: model answers with Eastern Arabic digits and the Arabic decimal/thousands marks
  it('reads Arabic-Indic and Persian digits and separators', () => {
    expect(parseMonetary('١٢٣٫٥٠')).toEqual({ currency: null, amount: 123.5 });
    expect(parseMonetary('۱۲۳٫۵۰')).toEqual({ currency: null, amount: 123.5 });
    expect(parseMonetary('١٬٢٥٠٫٧٥ SAR')).toEqual({ currency: 'SAR', amount: 1250.75 });
    // Western digits with Arabic separators used to collapse to 125075
    expect(parseMonetary('1٬250٫75')).toEqual({ currency: null, amount: 1250.75 });
  });

  it('finds currency codes only as valid ISO 4217 words of their own', () => {
    expect(currencyIn('USD99')).toBe('USD');
    expect(currencyIn('MwSt 19 %')).toBeNull();
    expect(currencyIn('$ 12')).toBe('USD');
    expect(currencyIn('DEU134.89')).toBeNull();
    expect(currencyIn('DEU 134.89')).toBeNull();
    expect(currencyIn('DEU 134,89 €')).toBe('EUR');
    expect(currencyIn('VAT 134.89 EUR')).toBe('EUR');
    expect(parseMonetary('DEU134.89')).toEqual({ currency: null, amount: 134.89 });
  });

  it('writes the stored form', () => {
    expect(formatMonetaryValue('eur', 7.1)).toBe('EUR7.10');
    expect(formatMonetaryValue(null, 3)).toBe('3.00');
  });
});
