/**
 * The list a document was opened from (#1195): its documents in their order, so that the document
 * page can say "3 of 47" and go to the previous and the next one.
 *
 * The order is the one the list had when the document was opened. A document that no longer matches
 * the search after an edit keeps its place; otherwise the place would jump while working through a
 * list such as "without a correspondent". Kept for this browser tab, also over a reload.
 */
export interface OpenedList {
  /** In the history entry of a document opened from this list; other entries show no place. */
  key: string;
  /** Search, filters and order, as the API takes them. */
  params: Record<string, string>;
  ids: number[];
  /** Cursors of the pages read so far, the first page is null. */
  pages: (string | null)[];
  /** The list goes on after `ids`. */
  more: boolean;
  total: number;
}

export const LIST_PAGE = 50;

interface Page {
  results: { id: number }[];
  nextCursor: string | null;
}

/**
 * The list with its next documents. The last page is read again first: with Paperless-ngx the pages
 * are counted from the start, and when documents dropped out of the filter since (edited while going
 * through them), the next ones moved up into a page that was already read.
 */
export async function extendList(list: OpenedList, load: (cursor: string | null) => Promise<Page>): Promise<OpenedList> {
  const known = new Set(list.ids);
  const pages = [...list.pages];
  /** The documents after the last known one; new ones at the top of the list are left out. */
  const following = (page: Page) => page.results.slice(page.results.findLastIndex((d) => known.has(d.id)) + 1);
  let page: Page;
  for (;;) {
    // A page after the end is an error with Paperless-ngx: the page before it says more.
    const read = await load(pages.at(-1)!).catch((err: unknown) => {
      if (pages.length > 1) return null;
      throw err;
    });
    if (read && (pages.length === 1 || read.results.some((d) => known.has(d.id)))) {
      page = read;
      break;
    }
    pages.pop();
  }
  let found = following(page);
  while (!found.length && page.nextCursor) {
    pages.push(page.nextCursor);
    page = await load(page.nextCursor);
    found = following(page);
  }
  const ids = [...list.ids, ...found.map((d) => d.id)];
  const more = page.nextCursor !== null;
  return { ...list, ids, pages, more, total: more ? Math.max(list.total, ids.length) : ids.length };
}

const STORED = 'pai-document-list';

/** undefined: not read from the storage yet. */
let current: OpenedList | null | undefined;

function keep(list: OpenedList): void {
  current = list;
  try {
    sessionStorage.setItem(STORED, JSON.stringify(list));
  } catch {
    /* storage unavailable or full: kept until the page is loaded again */
  }
}

/** Remember the list a document is opened from; returns the key for the history entry. */
export function rememberList(list: Omit<OpenedList, 'key'>): string {
  const key = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  keep({ ...list, key });
  return key;
}

export function openedList(key: string | undefined): OpenedList | null {
  if (current === undefined) {
    try {
      current = JSON.parse(sessionStorage.getItem(STORED) ?? 'null') as OpenedList | null;
    } catch {
      current = null;
    }
  }
  return key && current?.key === key ? current : null;
}

/** On sign-out: the next user must not see it. */
export function forgetList(): void {
  current = null;
  try {
    sessionStorage.removeItem(STORED);
  } catch {
    /* storage unavailable */
  }
}

let extending: { key: string; done: Promise<OpenedList> } | null = null;

/** Read the next documents of the list; two callers at once share one request. */
export function extendOpenedList(list: OpenedList, load: (cursor: string | null) => Promise<Page>): Promise<OpenedList> {
  if (extending?.key === list.key) return extending.done;
  const run = {
    key: list.key,
    done: extendList(list, load)
      .then((next) => {
        if (current?.key === next.key) keep(next);
        return next;
      })
      .finally(() => {
        if (extending === run) extending = null;
      }),
  };
  extending = run;
  return run.done;
}
