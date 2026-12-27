/**
 * #1165: the tag filter of the documents page with the switch "any of them" / "all of them".
 */
import { describe, expect, it } from 'vitest';
import { includedTags, nextTagFilter, tagModeOf, withTagMode } from '../../src/web/lib/tagFilter.js';

describe('tag filter (#1165)', () => {
  it('adds a tag to the mode in use and cycles chosen → excluded → removed', () => {
    expect(nextTagFilter({}, 3)).toEqual({ tags: '3' });
    expect(nextTagFilter({ tags: '3' }, 5)).toEqual({ tags: '3,5' });
    expect(nextTagFilter({ tagsAll: '3' }, 5)).toEqual({ tagsAll: '3,5' });
    // A chosen tag (in either list) is excluded with the next click, then removed.
    expect(nextTagFilter({ tags: '3,5' }, 5)).toEqual({ tags: '3', tagsNone: '5' });
    expect(nextTagFilter({ tagsAll: '3,5' }, 3)).toEqual({ tagsAll: '5', tagsNone: '3' });
    expect(nextTagFilter({ tagsAll: '5', tagsNone: '3' }, 3)).toEqual({ tagsNone: undefined });
  });

  it('moves the chosen tags between "any" and "all", the excluded ones stay', () => {
    expect(tagModeOf({ tags: '1,2' })).toBe('any');
    expect(tagModeOf({ tagsAll: '1,2' })).toBe('all');
    expect(withTagMode({ tags: '1,2', tagsNone: '9' }, 'all')).toEqual({ tags: undefined, tagsAll: '1,2' });
    expect(withTagMode({ tagsAll: '1,2' }, 'any')).toEqual({ tags: '1,2', tagsAll: undefined });
    // A saved view with both lists: both are chosen, and the switch puts them together.
    expect(includedTags({ tags: '1', tagsAll: '2,1' })).toEqual([1, 2]);
    expect(withTagMode({ tags: '1', tagsAll: '2' }, 'any')).toEqual({ tags: '1,2', tagsAll: undefined });
  });
});
