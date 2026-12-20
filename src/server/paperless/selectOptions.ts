/**
 * Select options of a custom field, cleaned up. Paperless-ngx only validates `select_options` on
 * fields of type select, so other fields can carry leftovers such as `[null]` that crashed every
 * reader of the options (#1144). Options are `{id, label}` since Paperless-ngx 2.x and plain labels
 * before; anything else is dropped.
 */
export type RawSelectOption = { id: string; label: string } | string;

export function cleanSelectOptions(raw: unknown): RawSelectOption[] {
  if (!Array.isArray(raw)) return [];
  const out: RawSelectOption[] = [];
  for (const o of raw) {
    if (typeof o === 'string') out.push(o);
    else if (o && typeof o === 'object') {
      const { id, label } = o as { id?: unknown; label?: unknown };
      if ((typeof id === 'string' || typeof id === 'number') && typeof label === 'string') out.push({ id: String(id), label });
    }
  }
  return out;
}

/**
 * Options as `{id, label}`: plain labels get their position in the original list as id, as the
 * migration stores them.
 */
export function selectOptionObjects(raw: unknown): { id: string; label: string }[] {
  if (!Array.isArray(raw)) return [];
  const out: { id: string; label: string }[] = [];
  raw.forEach((o, i) => {
    if (typeof o === 'string') out.push({ id: String(i), label: o });
    else out.push(...(cleanSelectOptions([o]) as { id: string; label: string }[]));
  });
  return out;
}
