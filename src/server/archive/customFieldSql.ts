/**
 * Conditions on custom field values (`custom_field_query` of the compatible API) as SQL on the
 * documents `d`, over the typed columns of lib_custom_field_values (archive/fields.ts).
 */
import type { CustomFieldCondition, CustomFieldTest } from '../backend/types.js';

const IN_JSON = 'IN (SELECT value FROM json_each(?))';
/** A monetary value as the API shows it ("EUR12.50", as fromColumns in fields.ts), for the text operators. */
const MONEY_TEXT =
  "CASE WHEN v.value_num IS NULL THEN NULL ELSE COALESCE(json_extract(v.value_json, '$.currency'), '') || printf('%.2f', v.value_num) END";
const COMPARE = { exact: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
const LIKE = {
  icontains: (s: string) => `%${s}%`,
  istartswith: (s: string) => `${s}%`,
  iendswith: (s: string) => `%${s}`,
} as const;

function columnOf(t: CustomFieldTest): string {
  switch (t.dataType) {
    case 'boolean':
    case 'integer':
    case 'float':
      return 'v.value_num';
    case 'monetary':
      return t.op in LIKE ? MONEY_TEXT : 'v.value_num';
    case 'date':
      return 'v.value_date';
    case 'documentlink':
      return 'v.value_json';
    default:
      return 'v.value_text';
  }
}

/** A value in the form of its column: booleans as 1 / 0, document links as their JSON. */
const stored = (v: unknown): unknown => (typeof v === 'boolean' ? Number(v) : Array.isArray(v) ? JSON.stringify(v) : v);

/**
 * The condition as SQL on the documents `d`. `in` starts from the field's values (their indexes: best
 * for counts and rare values), `exists` checks each document (best when many match and the rows come
 * in index order) – as whereOf chooses for tags.
 */
export function customFieldSql(
  condition: CustomFieldCondition,
  via: 'exists' | 'in' = 'exists',
): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const valueTest = (t: CustomFieldTest): string => {
    const col = columnOf(t);
    switch (t.op) {
      case 'isnull':
        return `${col} IS ${t.value ? '' : 'NOT '}NULL`;
      case 'in':
        params.push(JSON.stringify((t.value as unknown[]).map(stored)));
        return `${col} ${IN_JSON}`;
      case 'range':
        params.push(...(t.value as unknown[]).map(stored));
        return `${col} BETWEEN ? AND ?`;
      case 'icontains':
      case 'istartswith':
      case 'iendswith':
        params.push(LIKE[t.op](String(t.value).replace(/[%_\\]/g, (m) => `\\${m}`)));
        return `${col} LIKE ? ESCAPE '\\'`;
      case 'contains': {
        // Links to all these documents (with none: any links at all). One subquery however many
        // there are: a condition per document goes past SQLite's expression depth from about 500.
        const ids = [...new Set(t.value as number[])];
        if (!ids.length) return `${col} IS NOT NULL`;
        params.push(JSON.stringify(ids), ids.length);
        return `(SELECT COUNT(DISTINCT j.value) FROM json_each(${col}) j WHERE j.value ${IN_JSON}) = ?`;
      }
      default:
        params.push(stored(t.value));
        return `${col} ${COMPARE[t.op as keyof typeof COMPARE]} ?`;
    }
  };
  const walk = (c: CustomFieldCondition): string => {
    if ('and' in c) return `(${c.and.map(walk).join(' AND ')})`;
    if ('or' in c) return `(${c.or.map(walk).join(' OR ')})`;
    if ('not' in c) return `NOT (${walk(c.not)})`;
    params.push(JSON.stringify(c.fields));
    const values = `FROM lib_custom_field_values v WHERE v.field_id ${IN_JSON}`;
    const having = (test: string) =>
      via === 'in'
        ? `d.id IN (SELECT v.document_id ${values}${test})`
        : `EXISTS (SELECT 1 ${values} AND v.document_id = d.id${test})`;
    if (c.op === 'exists') return c.value ? having('') : `NOT ${having('')}`;
    return having(` AND ${valueTest(c)}`);
  };
  return { sql: walk(condition), params };
}
