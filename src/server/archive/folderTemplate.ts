/**
 * Path templates of the folder view (folderView.ts), in the format of Paperless-ngx's storage paths
 * and PAPERLESS_FILENAME_FORMAT: `{{ correspondent }}/{{ created_year }}/{{ title }}` – also the old
 * single braces `{correspondent}`. The extension is added (the template names folders and the file).
 */

export interface TemplateDocument {
  id: number;
  title: string;
  /** YYYY-MM-DD (document date) */
  created: string | null;
  /** ISO time stamp */
  added: string;
  asn: number | null;
  library: string;
  correspondent: string | null;
  documentType: string | null;
  storagePath: string | null;
  owner: string | null;
  originalName: string | null;
  tags: string[];
  /** Custom field name → value as text. */
  fields: Record<string, string>;
}

export const DEFAULT_FOLDER_TEMPLATE = '{{ library }}/{{ correspondent }}/{{ created_year }}/{{ title }}';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Every placeholder the templates know (the list shown in the settings). */
export const TEMPLATE_VARIABLES = [
  'title',
  'correspondent',
  'document_type',
  'storage_path',
  'library',
  'tag_list',
  'owner_username',
  'original_name',
  'asn',
  'doc_pk',
  'created',
  'created_year',
  'created_year_short',
  'created_month',
  'created_month_name',
  'created_month_name_short',
  'created_day',
  'added',
  'added_year',
  'added_year_short',
  'added_month',
  'added_month_name',
  'added_month_name_short',
  'added_day',
] as const;

function dateParts(prefix: 'created' | 'added', iso: string | null): Record<string, string> {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  if (!m) {
    const none: Record<string, string> = {};
    for (const k of ['', '_year', '_year_short', '_month', '_month_name', '_month_name_short', '_day']) none[`${prefix}${k}`] = 'none';
    return none;
  }
  const name = MONTHS[Number(m[2]) - 1] ?? 'none';
  return {
    [prefix]: `${m[1]}-${m[2]}-${m[3]}`,
    [`${prefix}_year`]: m[1],
    [`${prefix}_year_short`]: m[1].slice(2),
    [`${prefix}_month`]: m[2],
    [`${prefix}_month_name`]: name,
    [`${prefix}_month_name_short`]: name.slice(0, 3),
    [`${prefix}_day`]: m[3],
  };
}

function variables(d: TemplateDocument): Record<string, string> {
  const or = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? 'none' : String(v));
  return {
    title: d.title.trim() || `document-${d.id}`,
    correspondent: or(d.correspondent),
    document_type: or(d.documentType),
    storage_path: or(d.storagePath),
    library: or(d.library),
    tag_list: d.tags.length ? [...d.tags].sort((a, b) => a.localeCompare(b)).join(',') : 'none',
    owner_username: or(d.owner),
    original_name: or(d.originalName ? d.originalName.replace(/\.[^./\\]{1,10}$/, '') : null),
    asn: d.asn === null ? 'none' : String(d.asn).padStart(7, '0'),
    doc_pk: String(d.id).padStart(7, '0'),
    // Without a document date: the day it was added (as Paperless-ngx, which always has a date).
    ...dateParts('created', d.created ?? d.added),
    ...dateParts('added', d.added),
  };
}

/** One folder or file name: no separators, no characters Windows or SMB refuse, no "." / "..". */
export function safeSegment(value: string): string {
  // eslint-disable-next-line no-control-regex
  let s = value.slice(0, 500).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_');
  let start = 0;
  let end = s.length;
  const edge = (c: string) => c === '.' || c.trim() === '';
  while (start < end && edge(s[start])) start++;
  while (end > start && edge(s[end - 1])) end--;
  s = s.slice(start, end);
  return s.length > 120 ? s.slice(0, 120).trimEnd() : s;
}

/**
 * The path of a document (folders and the file name, without the extension) as segments. A
 * placeholder whose value contains "/" does not open a folder: values are made safe, then the
 * template's own "/" separate the folders.
 */
export function renderTemplate(template: string, d: TemplateDocument): string[] {
  const vars = variables(d);
  const MARK = '\u0000';
  const value = (expr: string): string => {
    const e = expr.trim();
    // {{ custom_fields | get_cf_value('Name', 'default') }} as in Paperless-ngx
    const cf = /^custom_fields\s*\|\s*get_cf_value\(\s*(['"])(.*?)\1\s*(?:,\s*(['"])(.*?)\3\s*)?\)$/.exec(e);
    if (cf) {
      const v = d.fields[cf[2]];
      return v !== undefined && v !== '' ? v : (cf[4] ?? 'none');
    }
    return vars[e] ?? '';
  };
  // Placeholders become marked, made-safe values – the "/" of a value never splits a folder.
  const filled = template
    .slice(0, 1000)
    .replace(/\{\{\s*([^{}]{1,200}?)\s*\}\}|\{([a-z_]{1,40})\}/g, (_m, expr: string | undefined, legacy: string | undefined) => `${MARK}${safeSegment(value(expr ?? legacy ?? '')).replace(/\//g, '_')}${MARK}`)
    .replace(new RegExp(MARK, 'g'), '');
  const segments = filled
    .split('/')
    .map(safeSegment)
    .filter((s) => s && s !== '.' && s !== '..');
  return segments.length ? segments : [safeSegment(vars.title) || `document-${d.id}`];
}
