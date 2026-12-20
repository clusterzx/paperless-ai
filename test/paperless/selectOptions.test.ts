import { describe, expect, it } from 'vitest';
import { cleanSelectOptions, selectOptionObjects } from '../../src/server/paperless/selectOptions.js';

describe('select options of custom fields (#1144)', () => {
  it('drops entries that are neither an option nor a label', () => {
    expect(cleanSelectOptions([null])).toEqual([]);
    expect(
      cleanSelectOptions([
        { id: 'a1', label: 'Strom' },
        null,
        'Gas',
        7,
        { id: 'x' },
        { label: 'ohne id' },
        { id: 3, label: 'Wasser' },
        [],
      ]),
    ).toEqual([{ id: 'a1', label: 'Strom' }, 'Gas', { id: '3', label: 'Wasser' }]);
    expect(cleanSelectOptions(null)).toEqual([]);
    expect(cleanSelectOptions(undefined)).toEqual([]);
    expect(cleanSelectOptions('Strom')).toEqual([]);
  });

  it('gives plain labels their position in the original list as id', () => {
    expect(selectOptionObjects(['Strom', null, 'Gas'])).toEqual([
      { id: '0', label: 'Strom' },
      { id: '2', label: 'Gas' },
    ]);
    expect(selectOptionObjects([null, { id: 'a1', label: 'Strom' }, { id: null, label: 'kaputt' }])).toEqual([
      { id: 'a1', label: 'Strom' },
    ]);
    expect(selectOptionObjects({ select_options: [] })).toEqual([]);
  });
});
