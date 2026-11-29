import { describe, expect, it } from 'vitest';
import { safeZipName, ZipWriter } from '../../src/server/util/zip.js';
import { zipEntries } from '../../src/server/archive/formats.js';
import { readZip } from '../helpers/unzip.js';

describe('ZipWriter', () => {
  it('writes a ZIP file that other readers understand, with UTF-8 names and dates', () => {
    const zip = new ZipWriter();
    const when = new Date(2024, 2, 31, 14, 30, 10);
    const parts = [
      ...zip.entry({ name: 'Rechnung März.pdf', data: Buffer.from('%PDF-1.7 eins'), modified: when }),
      ...zip.entry({ name: 'leer.txt', data: Buffer.alloc(0) }),
      ...zip.entry({ name: 'bild.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) }),
    ];
    const file = Buffer.concat([...parts, zip.finish()]);
    expect(zipEntries(file)).toEqual(['Rechnung März.pdf', 'leer.txt', 'bild.png']);
    const read = readZip(file);
    expect(read.map((e) => e.data.toString('latin1'))).toEqual(['%PDF-1.7 eins', '', '\x89PNG\x01\x02\x03']);
    expect(read[0].modified).toEqual(when);
  });

  it('knows when a file would not fit without ZIP64', () => {
    const zip = new ZipWriter();
    expect(zip.fits('a.pdf', 1024)).toBe(true);
    expect(zip.fits('a.pdf', 0xffffffff)).toBe(false);
  });
});

describe('safeZipName', () => {
  it('keeps names usable on every system', () => {
    expect(safeZipName('Rechnung März.pdf', 'x')).toBe('Rechnung März.pdf');
    expect(safeZipName('../../etc/passwd', 'x')).toBe('_.._etc_passwd');
    expect(safeZipName('a\\b:c*d?e"f<g>h|i\u0000.pdf', 'x')).toBe('a_b_c_d_e_f_g_h_i_.pdf');
    expect(safeZipName(' .hidden. ', 'x')).toBe('hidden');
    expect(safeZipName('...', 'document-7')).toBe('document-7');
    const long = safeZipName(`${'a'.repeat(300)}.pdf`, 'x');
    expect(long).toHaveLength(150);
    expect(long.endsWith('.pdf')).toBe(true);
    const started = Date.now();
    safeZipName(`${'.'.repeat(100_000)}x${' '.repeat(100_000)}`, 'x');
    expect(Date.now() - started).toBeLessThan(500);
  });
});
