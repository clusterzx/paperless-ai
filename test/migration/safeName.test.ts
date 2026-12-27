import { describe, expect, it } from 'vitest';
import { safeName } from '../../src/server/migration/export.js';

describe('safeName', () => {
  it('removes dots and spaces at the end, which Windows and OneDrive refuse', () => {
    expect(safeName('Example Inc.')).toBe('Example Inc');
    expect(safeName('Musterverein e.V.')).toBe('Musterverein e.V');
    expect(safeName('Example . . ')).toBe('Example');
    // The cut to the maximum length can leave a dot at the end as well.
    expect(safeName('abc.def', 4)).toBe('abc');
  });

  it('keeps other dots and names a text of dots only', () => {
    expect(safeName('v1.2 notes')).toBe('v1.2 notes');
    expect(safeName('...')).toBe('untitled');
    expect(safeName(' . . ')).toBe('untitled');
  });
});
