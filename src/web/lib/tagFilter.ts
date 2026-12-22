/**
 * The tag filter of the documents page. Chosen tags mean "any of these" (`tags`) or, with the
 * switch, "all of these" (`tagsAll`, #1165); a second click on a chosen tag excludes it (`tagsNone`),
 * a third one removes it. A saved view or link may hold both lists: both are shown as chosen.
 */
import type { DocumentFilterParams } from '../../shared/api.js';

type TagState = Pick<DocumentFilterParams, 'tags' | 'tagsAll' | 'tagsNone'>;

export type TagMode = 'any' | 'all';

const idSet = (v: string | undefined): number[] => (v ? v.split(',').filter(Boolean).map(Number) : []);
const toggleId = (v: string | undefined, id: number): string | undefined => {
  const ids = new Set(idSet(v));
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  return ids.size ? [...ids].join(',') : undefined;
};

/** "all" as soon as the filter has tags that must all be there. */
export function tagModeOf(state: TagState): TagMode {
  return state.tagsAll ? 'all' : 'any';
}

/** The chosen tags of both lists (not the excluded ones). */
export function includedTags(state: TagState): number[] {
  return [...new Set([...idSet(state.tags), ...idSet(state.tagsAll)])];
}

/** The next state of a tag after a click: chosen → excluded → removed; a new one joins the mode in use. */
export function nextTagFilter(state: TagState, id: number): Partial<TagState> {
  if (idSet(state.tags).includes(id)) return { tags: toggleId(state.tags, id), tagsNone: toggleId(state.tagsNone, id) };
  if (idSet(state.tagsAll).includes(id)) return { tagsAll: toggleId(state.tagsAll, id), tagsNone: toggleId(state.tagsNone, id) };
  if (idSet(state.tagsNone).includes(id)) return { tagsNone: toggleId(state.tagsNone, id) };
  return tagModeOf(state) === 'all' ? { tagsAll: toggleId(state.tagsAll, id) } : { tags: toggleId(state.tags, id) };
}

/** All chosen tags into the other mode; the excluded ones stay. */
export function withTagMode(state: TagState, mode: TagMode): Partial<TagState> {
  const ids = includedTags(state).join(',') || undefined;
  return mode === 'all' ? { tags: undefined, tagsAll: ids } : { tags: ids, tagsAll: undefined };
}
