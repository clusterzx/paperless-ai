/**
 * #1160: Shift+click selects the documents from the last one clicked to the clicked one, in the
 * order shown, and a second Shift+click on the end of the range clears it.
 */
import { describe, expect, it } from 'vitest';
import { clickSelect } from '../../src/web/lib/rangeSelect.js';

const order = [10, 20, 30, 40, 50, 60];
const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b);

describe('Shift+click selection (#1160)', () => {
  it('selects the range from the anchor, in both directions, and keeps the anchor', () => {
    let state = clickSelect(new Set(), order, null, 20, false);
    expect(state).toEqual({ selected: new Set([20]), anchor: 20 });
    state = clickSelect(state.selected, order, state.anchor, 50, true);
    expect(sorted(state.selected)).toEqual([20, 30, 40, 50]);
    expect(state.anchor).toBe(20);
    // Upwards from the same anchor: added to what is selected.
    state = clickSelect(state.selected, order, state.anchor, 10, true);
    expect(sorted(state.selected)).toEqual([10, 20, 30, 40, 50]);
  });

  it('clears the range with a second Shift+click on its end', () => {
    let state = clickSelect(new Set(), order, null, 20, false);
    state = clickSelect(state.selected, order, state.anchor, 50, true);
    state = clickSelect(state.selected, order, state.anchor, 50, true);
    expect(sorted(state.selected)).toEqual([]);
    // Documents outside the range stay as they are.
    const kept = clickSelect(new Set([60]), order, 20, 40, true);
    expect(sorted(kept.selected)).toEqual([20, 30, 40, 60]);
  });

  it('is a plain click without Shift, without an anchor or when the anchor is not on screen', () => {
    expect(clickSelect(new Set([20]), order, 20, 50, false)).toEqual({ selected: new Set([20, 50]), anchor: 50 });
    expect(clickSelect(new Set(), order, null, 40, true)).toEqual({ selected: new Set([40]), anchor: 40 });
    // The anchor was on another page.
    expect(clickSelect(new Set([99]), order, 99, 30, true)).toEqual({ selected: new Set([99, 30]), anchor: 30 });
    // A click on a selected document clears it.
    expect(clickSelect(new Set([30, 40]), order, 30, 40, false)).toEqual({ selected: new Set([30]), anchor: 40 });
  });
});
