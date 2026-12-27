/**
 * The plain export ("Folders library/correspondent/year") keeps every file in its own folder,
 * whatever the libraries, correspondents and documents are called.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { safeName } from '../../src/server/migration/export.js';

let h: Harness;
afterEach(() => h?.close());

const NAMES = ['. ..', './..', '..', '. .', 'a/../../b', 'Example Inc.'];

it('writes only below the folder of the export', async () => {
  h = await createHarness({ archive: 'builtin' });
  const cookie = await h.login();
  const backend = h.ctx.archive() as LocalBackend;
  for (const name of NAMES) {
    const library = (
      (await h.inject({ method: 'POST', url: '/api/libraries', headers: { cookie }, payload: { name } })).json() as { id: number }
    ).id;
    const stored = await backend.ingest(SYSTEM_SCOPE, { data: makePdf([[`letter of ${name}`]]), filename: 'letter.pdf' }, 'api', {
      libraryId: library,
      correspondent: name,
      title: name,
      created: '2024-01-02',
      skipAnalysis: true,
    });
    expect(stored.status, stored.reason).toBe('stored');
    const res = await h.inject({
      method: 'POST',
      url: `/api/libraries/${library}/export`,
      headers: { cookie },
      payload: { format: 'plain' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const { directory } = res.json() as { directory: string };
    // library/correspondent/year/file
    const files = fs.readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.pdf'));
    expect(files, name).toHaveLength(1);
    expect(files[0].split(path.sep), name).toHaveLength(4);
    const listed = JSON.parse(fs.readFileSync(path.join(directory, 'metadata.json'), 'utf8')) as {
      file: string;
      library: string;
    }[];
    expect(listed).toMatchObject([{ file: files[0].split(path.sep).join('/'), library: name }]);
  }
  // Nothing next to the exports.
  expect(fs.readdirSync(h.ctx.dataDir).filter((f) => /^\d{4}$/.test(f))).toEqual([]);
  expect(fs.readdirSync(path.join(h.ctx.dataDir, 'exports')).every((f) => f.startsWith('plain-'))).toBe(true);
});

it('never names a folder "." or ".."', () => {
  for (const name of [...NAMES, '...', ' .. ', '. . ..', '.\\..', '\u0000..'])
    expect(['.', '..', '']).not.toContain(safeName(name));
});
