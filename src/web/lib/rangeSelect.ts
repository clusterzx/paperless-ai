/**
 * Selecting documents with Shift+click (#1160), as in a file manager: the documents from the anchor
 * (the last one clicked without Shift) to the clicked one, in the order shown, all take the state the
 * clicked one gets. So a second Shift+click on the end of a selected range clears it again.
 */

/**
 * The selection after a click on `id`. `range`: with Shift; without an anchor on screen it is a plain
 * click. Returns the new selection and the anchor for the next click.
 */
export function clickSelect(
  selected: ReadonlySet<number>,
  order: readonly number[],
  anchor: number | null,
  id: number,
  range: boolean,
): { selected: Set<number>; anchor: number } {
  const next = new Set(selected);
  const on = !selected.has(id);
  const from = range && anchor != null ? order.indexOf(anchor) : -1;
  const to = order.indexOf(id);
  if (from < 0 || to < 0) {
    if (on) next.add(id);
    else next.delete(id);
    return { selected: next, anchor: id };
  }
  for (const d of order.slice(Math.min(from, to), Math.max(from, to) + 1)) {
    if (on) next.add(d);
    else next.delete(d);
  }
  return { selected: next, anchor: anchor ?? id };
}
