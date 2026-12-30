/** Going through the documents of a list: reading on after its first page (#1195). */
import { describe, expect, it } from 'vitest';
import { extendList, type OpenedList } from '../../src/web/lib/documentList.js';

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const opened = (ids: number[], total: number, pages: (string | null)[] = [null]): OpenedList => ({
  key: 'k',
  params: {},
  ids,
  pages,
  more: true,
  total,
});

/** Pages counted from the start, as Paperless-ngx has them; a page after the end is an error. */
function counted(archive: { ids: number[] }, size = 10) {
  const asked: (string | null)[] = [];
  const load = async (cursor: string | null) => {
    asked.push(cursor);
    const page = cursor ? Number(cursor.slice(1)) : 1;
    const results = archive.ids.slice((page - 1) * size, page * size).map((id) => ({ id }));
    if (!results.length && page > 1) throw new Error('Invalid page.');
    return { results, nextCursor: page * size < archive.ids.length ? `p${page + 1}` : null };
  };
  return { load, asked };
}

/** Pages that start after the last document of the page before, as the built-in archive has them. */
function keyset(archive: { ids: number[] }, size = 10) {
  return async (cursor: string | null) => {
    const rest = archive.ids.filter((id) => id > Number(cursor ?? 0));
    const results = rest.slice(0, size).map((id) => ({ id }));
    return { results, nextCursor: rest.length > size ? String(results.at(-1)!.id) : null };
  };
}

async function toTheEnd(list: OpenedList, load: Parameters<typeof extendList>[1], before?: (list: OpenedList) => void) {
  for (let i = 0; list.more && i < 50; i++) {
    before?.(list);
    list = await extendList(list, load);
  }
  return list;
}

describe('the list a document was opened from', () => {
  it('reads the following pages in their order', async () => {
    const archive = { ids: range(1, 35) };
    const list = await extendList(opened(range(1, 10), 35), counted(archive).load);
    expect(list).toMatchObject({ ids: range(1, 20), pages: [null, 'p2'], more: true, total: 35 });
    expect((await toTheEnd(list, counted(archive).load)).ids).toEqual(range(1, 35));
    expect(await toTheEnd(opened(range(1, 10), 35), keyset(archive))).toMatchObject({
      ids: range(1, 35),
      more: false,
      total: 35,
    });
  });

  it('skips no document when the ones already seen dropped out of the filter', async () => {
    for (const pages of [counted, (a: { ids: number[] }) => ({ load: keyset(a) })]) {
      const archive = { ids: range(1, 95) };
      // Every document seen is edited so that it no longer matches, e.g. "without a correspondent".
      const list = await toTheEnd(opened(range(1, 10), 95), pages(archive).load, (l) => {
        archive.ids = archive.ids.filter((id) => !l.ids.includes(id));
      });
      expect(list).toMatchObject({ ids: range(1, 95), more: false, total: 95 });
    }
  });

  it('finds the next documents further ahead when more than a page dropped out', async () => {
    // Pages 1 to 3 were read, then 25 of their 30 documents dropped out: 31 is on page 1 now, page 3 is gone.
    const archive = { ids: [1, 2, 3, 4, 5, ...range(31, 42)] };
    const { load, asked } = counted(archive);
    const list = await extendList(opened(range(1, 30), 42, [null, 'p2', 'p3']), load);
    expect(asked).toEqual(['p3', 'p2', null]);
    expect(list).toMatchObject({ ids: range(1, 35), pages: [null], more: true, total: 42 });
    expect(await toTheEnd(list, load)).toMatchObject({ ids: range(1, 42), more: false, total: 42 });
  });

  it('leaves out documents that came in at the top of the list', async () => {
    const archive = { ids: [101, 102, ...range(1, 25)] };
    expect((await toTheEnd(opened(range(1, 10), 25), counted(archive).load)).ids).toEqual(range(1, 25));
  });

  it('corrects the total at the end of the list', async () => {
    // Deleted meanwhile: 21 to 25.
    expect(await toTheEnd(opened(range(1, 10), 25), counted({ ids: range(1, 20) }).load)).toMatchObject({
      ids: range(1, 20),
      total: 20,
    });
  });

  it('passes an error on when the archive does not answer', async () => {
    const down = async () => Promise.reject(new Error('No answer'));
    await expect(extendList(opened(range(1, 20), 40, [null, 'p2']), down)).rejects.toThrow('No answer');
  });
});
