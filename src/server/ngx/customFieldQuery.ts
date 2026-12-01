/**
 * `custom_field_query` of Paperless-ngx's document list, with which its web UI and the apps filter
 * by custom fields – a JSON expression:
 *   [field, op, value]          the field by id or by name: ["Amount", "gte", 100]
 *   ["AND" | "OR", [expr, …]]
 *   ["NOT", expr]
 * Checked as Paperless-ngx checks it (operators by data type, values, at most 10 levels and 20
 * tests) and refused with its messages, nested by position as there: `{"1": {"0": {"2": [...]}}}`.
 */
import type { CustomFieldCondition, CustomFieldTest, CustomFieldType } from '../backend/types.js';

/** A custom field as the compatible API lists it. */
export interface QueryField {
  id: number;
  name: string;
  data_type?: string;
  extra_data?: Record<string, unknown> | null;
}

/** A query Paperless-ngx would refuse; `detail` is its error object under `custom_field_query`. */
export class CustomFieldQueryError extends Error {
  constructor(
    message: string,
    readonly detail: unknown,
  ) {
    super(message);
  }
}

type Op = CustomFieldTest['op'];
type Path = (string | number)[];
type Check = (value: unknown, path: Path) => unknown;

const MAX_DEPTH = 10;
const MAX_TESTS = 20;

const BASIC: Op[] = ['exact', 'in', 'isnull', 'exists'];
const TEXT: Op[] = ['icontains', 'istartswith', 'iendswith'];
const ARITHMETIC: Op[] = ['gt', 'gte', 'lt', 'lte', 'range'];
const OPS: Record<CustomFieldType, Op[]> = {
  string: [...BASIC, ...TEXT],
  longtext: [...BASIC, ...TEXT],
  url: [...BASIC, ...TEXT],
  date: [...BASIC, ...ARITHMETIC],
  boolean: BASIC,
  integer: [...BASIC, ...ARITHMETIC],
  float: [...BASIC, ...ARITHMETIC],
  monetary: [...BASIC, ...TEXT, ...ARITHMETIC],
  documentlink: [...BASIC, 'contains'],
  select: BASIC,
};

const fail = (path: Path, message: string) =>
  new CustomFieldQueryError(
    message,
    path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), [message]),
  );

/** Python's repr, as the messages of Paperless-ngx show the values. */
function repr(v: unknown): string {
  if (typeof v === 'string') return `'${v}'`;
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  return JSON.stringify(v);
}

/** Python's name of a JSON value's type. */
function pyType(v: unknown): string {
  if (typeof v === 'string') return 'str';
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
  return 'dict';
}

// The value checks of Django REST framework's fields, with their messages.
const notNull =
  (check: Check): Check =>
  (v, path) => {
    if (v === null || v === undefined) throw fail(path, 'This field may not be null.');
    return check(v, path);
  };
const bool = notNull((v, path) => {
  const s = typeof v === 'string' ? v.toLowerCase() : v;
  if (s === true || s === 1 || ['t', 'y', 'yes', 'true', 'on', '1'].includes(s as string)) return true;
  if (s === false || s === 0 || ['f', 'n', 'no', 'false', 'off', '0'].includes(s as string)) return false;
  throw fail(path, 'Must be a valid boolean.');
});
const text = notNull((v, path) => {
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  throw fail(path, 'Not a valid string.');
});
/** A number or a string as trimmed text; '' for anything else. */
const trimmed = (v: unknown) => (typeof v === 'number' || typeof v === 'string' ? String(v).trim() : '');
const integer = notNull((v, path) => {
  const s = trimmed(v);
  if (!/^-?\d+(\.0*)?$/.test(s)) throw fail(path, 'A valid integer is required.');
  return Math.trunc(Number(s));
});
const number = notNull((v, path) => {
  const s = trimmed(v);
  const n = s ? Number(s) : NaN;
  if (!Number.isFinite(n)) throw fail(path, 'A valid number is required.');
  return n;
});
/** An amount: "100" or, as saved views keep it, "EUR100.00". */
const amount = notNull((v, path) => {
  const s = trimmed(v);
  return number(s && !/^[\d-]/.test(s) ? s.slice(3) : s, path);
});
const date = notNull((v, path) => {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))) return v;
  throw fail(path, 'Date has wrong format. Use one of these formats instead: YYYY-MM-DD.');
});
const listOf = (check: Check, size: { nonEmpty?: boolean; length?: number } = {}): Check =>
  notNull((v, path) => {
    if (!Array.isArray(v)) throw fail(path, `Expected a list of items but got type "${pyType(v)}".`);
    if (size.nonEmpty && !v.length) throw fail(path, 'This list may not be empty.');
    if (size.length && v.length < size.length) throw fail(path, `Ensure this field has at least ${size.length} elements.`);
    if (size.length && v.length > size.length) throw fail(path, `Ensure this field has no more than ${size.length} elements.`);
    return v.map((x, i) => check(x, [...path, i]));
  });

/** The check of the value of a test: its operator's form, the field's type for each value. */
function checkOf(dataType: CustomFieldType, op: Op): Check {
  if (op === 'exists' || op === 'isnull') return bool;
  const one = valueCheckOf(dataType, op);
  if (op === 'in') return listOf(one, { nonEmpty: true });
  if (op === 'range') return listOf(one, { length: 2 });
  return one;
}

function valueCheckOf(dataType: CustomFieldType, op: Op): Check {
  switch (dataType) {
    case 'documentlink':
      return listOf(integer);
    case 'boolean':
      return bool;
    case 'integer':
      return integer;
    case 'float':
      return number;
    case 'date':
      return date;
    case 'monetary':
      return TEXT.includes(op) ? text : amount;
    default:
      return text;
  }
}

/**
 * Parse and check a `custom_field_query` against the custom fields the caller can read. Throws a
 * CustomFieldQueryError for what Paperless-ngx refuses.
 */
export function parseCustomFieldQuery(raw: string, fields: QueryField[]): CustomFieldCondition {
  let expr: unknown;
  try {
    expr = JSON.parse(raw);
  } catch {
    throw fail([], 'Value must be valid JSON.');
  }
  let tests = 0;

  const parse = (e: unknown, path: Path, depth: number): CustomFieldCondition => {
    if (depth > MAX_DEPTH) throw fail(path, 'Maximum nesting depth exceeded.');
    if (Array.isArray(e) && e.length === 2) return logical(e[0], e[1], path, depth);
    if (Array.isArray(e) && e.length === 3) {
      if (++tests > MAX_TESTS) throw fail(path, 'Maximum number of query conditions exceeded.');
      return test(e[0], e[1], e[2], path);
    }
    throw fail(path, 'Invalid custom field query expression');
  };

  const logical = (op: unknown, args: unknown, path: Path, depth: number): CustomFieldCondition => {
    const name = String(op).toLowerCase();
    if (name === 'not') return { not: parse(args, [...path, 1], depth + 1) };
    if (name !== 'and' && name !== 'or') throw fail([...path, 0], `Invalid logical operator ${repr(op)}`);
    if (!Array.isArray(args) || !args.length) throw fail([...path, 1], 'Invalid expression list. Must be nonempty.');
    const list = args.map((a, i) => parse(a, [...path, 1, i], depth + 1));
    return name === 'and' ? { and: list } : { or: list };
  };

  const test = (ref: unknown, rawOp: unknown, value: unknown, path: Path): CustomFieldTest => {
    const matches = fields
      .filter((f) => (typeof ref === 'string' ? f.name === ref : Number.isInteger(ref) && f.id === ref))
      .sort((a, b) => a.id - b.id);
    if (!matches.length) throw fail([...path, 0], `${repr(ref)} is not a valid custom field.`);
    // A name can be a field in several libraries; the first one's type decides.
    const dataType = matches[0].data_type as CustomFieldType;
    const same = matches.filter((f) => f.data_type === dataType);
    const op = String(rawOp) as Op;
    if (!OPS[dataType]?.includes(op)) throw fail([...path, 1], `${dataType} does not support query expr ${repr(rawOp)}.`);

    const checked = checkOf(dataType, op)(value, [...path, 2]);
    const ids = same.map((f) => f.id);
    if (dataType === 'select' && (op === 'exact' || op === 'in')) {
      // An option by its id or its label: the ids of the option in each of the fields.
      const optionIds = (v: string) => [
        v,
        ...same.flatMap((f) =>
          ((f.extra_data?.select_options ?? []) as { id: string; label: string }[]).filter((o) => o.label === v).map((o) => o.id),
        ),
      ];
      const values = (op === 'in' ? (checked as string[]) : [checked as string]).flatMap(optionIds);
      return { fields: ids, dataType, op: 'in', value: [...new Set(values)] };
    }
    return { fields: ids, dataType, op, value: checked };
  };

  return parse(expr, [], 1);
}
