/**
 * The upload endpoint of Paperless-ngx (`POST /api/documents/post_document/`): scanner apps,
 * shortcuts and the Paperless-ngx mobile apps upload with it. Served at the same path as before
 * (/api/documents/post_document/) and in the compatible API (/ngx/api/documents/post_document/).
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import { LocalBackend } from '../archive/backend.js';
import { toColumns, type SelectOption } from '../archive/fields.js';
import { notSupported, type CustomFieldType, type IngestHints } from '../backend/types.js';
import { badRequest, HttpProblem } from '../http/helpers.js';
import { receiveUploads } from '../routes/documentOps.js';
import { documentDateOf, taskIdOf } from './format.js';

/** A refused custom field, answered as Paperless-ngx does: `{"custom_fields": ["…"]}`. */
const refuseField = (message: string) => badRequest(message, { fieldErrors: { custom_fields: [message] } });

/**
 * `custom_fields` of post_document, as Paperless-ngx takes it: a JSON object of field ids and values
 * (`{"3": "INV-42"}`), a list of ids (`[3, 4]`, the fields set without a value) or a single id; the
 * list also as repeated form fields. Ids are those of the lists the client got. An unknown id is
 * refused, as there. Gives the values by field id.
 */
export function customFieldsOf(values: string[] | undefined, known: (id: number) => boolean): Map<number, unknown> | undefined {
  if (!values?.length) return undefined;
  let parsed: unknown;
  if (values.length > 1) parsed = values;
  else {
    try {
      parsed = JSON.parse(values[0]);
    } catch {
      parsed = values[0];
    }
  }
  if (parsed === null || parsed === '') return undefined;
  const entries: [unknown, unknown][] =
    typeof parsed === 'object' && !Array.isArray(parsed)
      ? Object.entries(parsed as Record<string, unknown>)
      : (Array.isArray(parsed) ? parsed : [parsed]).map((id) => [id, null]);
  const out = new Map<number, unknown>();
  for (const [raw, value] of entries) {
    const id = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
    if (!Number.isInteger(id)) throw refuseField('Custom fields must be a list of integers or an object mapping ids to values.');
    if (!known(id)) throw refuseField(`Custom field with id ${id} does not exist`);
    out.set(id, value);
  }
  return out.size ? out : undefined;
}

interface FieldDef {
  name: string;
  data_type: string;
  extra_data?: { select_options?: SelectOption[]; default_currency?: string | null } | null;
}

/**
 * The fields of an upload for the library the document goes to, by name, with their values checked
 * before anything is stored. A field of another library the caller can read is created there with
 * its type (as tags are); a select option is matched by its label, since the option ids differ.
 */
export function fieldsForLibrary(
  values: Map<number, unknown>,
  defOf: (id: number) => FieldDef,
  inTarget: (name: string) => FieldDef | undefined,
): Pick<IngestHints, 'customFields' | 'customFieldTypes'> {
  const customFields: Record<string, unknown> = {};
  const customFieldTypes: NonNullable<IngestHints['customFieldTypes']> = {};
  for (const [id, raw] of values) {
    const def = defOf(id);
    const target = inTarget(def.name);
    let value = raw;
    if (def.data_type === 'select' && value != null) {
      value = def.extra_data?.select_options?.find((o) => o.id === String(value))?.label ?? value;
      if (!target)
        throw refuseField(`The custom field "${def.name}" is not in the library the document goes to: add it there first`);
    }
    const field = target ?? def;
    try {
      toColumns({ name: field.name, data_type: field.data_type, options: field.extra_data?.select_options ?? [] }, value);
    } catch (err) {
      throw refuseField(err instanceof Error ? err.message : String(err));
    }
    customFields[field.name] = value;
    if (!target) customFieldTypes[def.name] = { dataType: def.data_type as CustomFieldType, currency: def.extra_data?.default_currency ?? null };
  }
  return { customFields, customFieldTypes: Object.keys(customFieldTypes).length ? customFieldTypes : undefined };
}

export function postDocumentHandler(ctx: AppContext) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const b = ctx.archive();
    if (!(b instanceof LocalBackend)) throw notSupported('post_document');
    const results = await receiveUploads(
      ctx,
      req,
      'api',
      {},
      async (fields) => {
        // Ids of tags, correspondents and types are those of the lists the client got (all readable
        // libraries); they are taken over by name into the library the document goes to.
        const scopes = (await ctx.backend(req.access!).metadataScopes()).filter((l): l is number | null => l !== undefined);
        const snaps = await Promise.all(scopes.map((l) => ctx.metadata(l).snapshot()));
        const fieldDef = (id: number) => snaps.flatMap((s) => s.customFields).find((f) => f.id === id) as FieldDef | undefined;
        const customFieldHints = async () => {
          const values = customFieldsOf(fields.custom_fields, (id) => Boolean(fieldDef(id)));
          if (!values) return {};
          // The library the document goes to (post_document names none): the caller's default one.
          const target = ctx.metadata(b.targetLibrary(req.access!));
          await target.snapshot();
          return fieldsForLibrary(values, (id) => fieldDef(id)!, (name) => target.customFieldByName(name) as FieldDef | undefined);
        };
        const name = (kind: 'tag' | 'correspondent' | 'documentType', v: string) => {
          const n = Number(v);
          if (!Number.isInteger(n)) return v;
          for (const s of snaps) {
            const found = (kind === 'tag' ? s.tags : kind === 'correspondent' ? s.correspondents : s.documentTypes).find((x) => x.id === n);
            if (found) return found.name;
          }
          return undefined;
        };
        return {
          title: fields.title?.[0],
          created: documentDateOf(fields.created?.[0]) ?? undefined,
          correspondent: fields.correspondent?.[0] ? name('correspondent', fields.correspondent[0]) : undefined,
          documentType: fields.document_type?.[0] ? name('documentType', fields.document_type[0]) : undefined,
          tags: (fields.tags ?? []).map((t) => name('tag', t)).filter((t): t is string => Boolean(t)),
          archiveSerialNumber: fields.archive_serial_number?.[0] ? Number(fields.archive_serial_number[0]) : undefined,
          ...(await customFieldHints()),
        };
      },
      'document',
    );
    const r = results[0];
    if (r.status === 'rejected') throw badRequest(r.reason ?? 'The document was not accepted');
    if (r.status === 'failed') throw new HttpProblem(503, r.reason ?? 'The document could not be stored – send it again');
    // Paperless-ngx answers with the id of the consumption task (a UUID) as a JSON string.
    return reply.type('application/json').send(JSON.stringify(taskIdOf(r.intakeId ?? 0)));
  };
}
