import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type {
  ActivityItem,
  BulkEditInput,
  BulkEditResult,
  ChatStreamEvent,
  ChatTurn,
  DocumentDetail,
  DocumentFacetsResponse,
  DocumentListResponse,
  DocumentSummary,
  DocumentUpdateInput,
  UploadResult,
} from '../../shared/api.js';
import { documentFilterParams, documentSort, facetsOf, parseDocumentFilter, sha256Hex, toRow, typedDocumentIds, type FileChecksums } from '../http/documentQuery.js';
import { LocalBackend } from '../archive/backend.js';
import { safeZipName, ZipWriter } from '../util/zip.js';
import { describeError } from '../util/http.js';
import { applySearchSyntax } from '../http/searchSyntax.js';
import { canEdit, hasScope, roleIn, userIdOf, type AccessScope } from '../access/scope.js';
import { badRequest, HttpProblem } from '../http/helpers.js';
import { assertMayEdit, bulkEdit, documentActivity, receiveUploads, sendFile, sendThumbnail } from './documentOps.js';
import type { Principal } from '../auth.js';
import type { Services } from '../http/app.js';
import { sendEventStream } from '../http/helpers.js';
import { analyzeContent } from '../processing/analyzer.js';
import { STACK_REASON } from '../processing/engine.js';
import { describePlan, planAnalysis } from '../workflows/analysis.js';
import { configSchema, type AppConfig, type DeepPartial } from '../config/schema.js';
import { deepMerge } from '../config/store.js';
import { applyPlannedUpdate, planManualUpdate } from '../processing/applier.js';
import { datePart } from '../processing/dates.js';
import type { ArchiveDocument } from '../backend/types.js';
import { documentChat } from '../rag/documentChat.js';

const chatTurn = z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(50_000) });

function summary(d: ArchiveDocument): DocumentSummary {
  return {
    id: d.id,
    title: d.title,
    created: datePart(d.created_date ?? d.created),
    correspondent: d.correspondent ?? null,
    document_type: d.document_type ?? null,
    tags: d.tags ?? [],
  };
}

/** Most documents in one ZIP download. */
export const MAX_ZIP_DOCUMENTS = 1000;

/** If-None-Match: one of the listed ETags (weak or strong) or `*`. */
export function etagMatches(header: string | string[] | undefined, sha256: string): boolean {
  if (!header) return false;
  const tags = (Array.isArray(header) ? header.join(',') : header).split(',').map((t) => t.trim().replace(/^W\//, ''));
  return tags.includes('*') || tags.includes(`"${sha256}"`);
}

export const documentRoutes =
  ({ ctx, rag, ocr, engine }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    const detail = (d: ArchiveDocument, scope: AccessScope, sums?: FileChecksums): DocumentDetail => ({
      ...toRow(d, ctx.repos.documents, undefined, sums),
      content: d.content ?? '',
      user_can_change: d.user_can_change,
      modified: d.modified,
      added: d.added,
      url: ctx.documentLink(d.id),
      current_version: d.current_version,
      has_archive: Boolean(d.archived_file_name),
      stack: ctx.repos.documents.get(d.id)?.reason === STACK_REASON,
      ...(d.library_id != null ? { note_count: Array.isArray(d.notes) ? d.notes.length : 0 } : {}),
      role: scope.libraries && d.library_id != null ? roleIn(scope, d.library_id) : null,
    });

    app.get('/api/metadata', async (req) => {
      const scopes = await ctx.backend(req.access!).metadataScopes();
      const metas = await Promise.all(
        scopes.map(async (lib) => ({ lib, meta: await ctx.metadata(lib).snapshot(), extras: await ctx.metadata(lib).extras() })),
      );
      const lib = (l: number | null) => (l == null ? {} : { library_id: l });
      return {
        tags: metas.flatMap(({ lib: l, meta }) => meta.tags.map((t) => ({ id: t.id, name: t.name, color: t.color, document_count: t.document_count, ...lib(l) }))),
        correspondents: metas.flatMap(({ lib: l, meta }) => meta.correspondents.map((c) => ({ id: c.id, name: c.name, document_count: c.document_count, ...lib(l) }))),
        documentTypes: metas.flatMap(({ lib: l, meta }) => meta.documentTypes.map((d) => ({ id: d.id, name: d.name, document_count: d.document_count, ...lib(l) }))),
        // Names for the large tiles (#1128); empty where the API user cannot read them.
        storagePaths: metas.flatMap(({ lib: l, extras }) => extras.storagePaths.map((p) => ({ id: p.id, name: p.name, ...lib(l) }))),
        // With the currency and the options, so the document page can offer the right input.
        customFields: metas.flatMap(({ lib: l, meta }) =>
          meta.customFields.map((f) => ({
            id: f.id,
            name: f.name,
            data_type: f.data_type,
            extra_data: { default_currency: f.extra_data?.default_currency ?? null, select_options: f.extra_data?.select_options ?? [] },
            ...lib(l),
          })),
        ),
      };
    });

    app.get(
      '/api/documents',
      {
        schema: {
          description: 'The document list: filters, sort and keyset pagination (cursor). `query`/`page`/`pageSize` are kept for simple pickers.',
          querystring: documentFilterParams.extend({
            query: z.string().max(500).optional(),
            page: z.coerce.number().int().min(1).optional(),
            pageSize: z.coerce.number().int().min(1).max(250).optional(),
            limit: z.coerce.number().int().min(1).max(250).optional(),
            cursor: z.string().max(500).optional(),
            sort: documentSort.optional(),
            count: z.stringbool().optional(),
          }),
        },
      },
      async (req): Promise<DocumentListResponse> => {
        const q = req.query;
        // tag:, title:, created: … → structured filter (names of what the caller can see).
        // A picker narrows its list down while someone types: "(" or a quote alone is not a search yet.
        const picked = q.q === undefined && /[\p{L}\p{N}]/u.test(q.query ?? '') ? q.query : undefined;
        const { filter, terms } = await applySearchSyntax(ctx, req.access!, parseDocumentFilter({ ...q, q: q.q ?? picked }));
        // The search syntax of Paperless-ngx finds whole words only: a document would disappear while
        // its title is typed (#1189).
        if (picked && filter.query && ctx.archiveMode() === 'paperless') {
          filter.partQuery = filter.query;
          delete filter.query;
        }
        // Without cursor and limit: page-based (the pickers of ≤ 4.4 use page/pageSize).
        const page = q.cursor === undefined && q.limit === undefined ? (q.page ?? 1) : undefined;
        const res = await ctx.backend(req.access!).queryDocuments({
          filter,
          sort: q.sort,
          limit: q.limit ?? q.pageSize ?? 25,
          cursor: q.cursor ?? null,
          page,
          withCount: q.count ?? true,
        });
        const states = ctx.repos.documents;
        const sums = await ctx.backend(req.access!).fileChecksums(res.results);
        return {
          count: res.count,
          ...(page ? { page } : {}),
          results: res.results.map((d) => toRow(d, states, res.snippets?.[d.id], sums.get(d.id))),
          nextCursor: res.nextCursor,
          ...(terms.length ? { search: terms } : {}),
        };
      },
    );

    app.get(
      '/api/documents/ids',
      {
        schema: {
          description:
            'The ids of all documents of the filter the caller can read, ascending – for sync clients: a document they have that is not in the list was deleted (or can no longer be read). With `modifiedFrom`: only the ones changed since then.',
          querystring: documentFilterParams,
        },
      },
      async (req): Promise<{ ids: number[] }> => {
        const { filter } = await applySearchSyntax(ctx, req.access!, parseDocumentFilter(req.query));
        return { ids: await ctx.backend(req.access!).documentIds(filter) };
      },
    );

    app.post(
      '/api/documents/lookup',
      {
        schema: {
          description:
            'Which files are already in the archive (sync clients, before uploading): the SHA-256 of original files → the id of a document the caller can read ' +
            'that has it, or null. The keys are the checksums in lowercase. With Paperless-ngx: 3.0 or newer (409 before, where checksums are MD5).',
          body: z.object({ sha256: z.array(sha256Hex).min(1).max(1000) }),
        },
      },
      async (req): Promise<Record<string, number | null>> => {
        const wanted = [...new Set(req.body.sha256.map((h) => h.toLowerCase()))];
        const found = await ctx.backend(req.access!).documentsBySha256(wanted);
        return Object.fromEntries(wanted.map((h) => [h, found.get(h) ?? null]));
      },
    );

    app.get(
      '/api/documents/download',
      {
        schema: {
          description:
            `Several documents as one ZIP file, streamed: \`ids\` (comma-separated) or the filters of the list (all matching documents), at most ${MAX_ZIP_DOCUMENTS}. ` +
            'Default: the archived PDF where there is one (as `/file`), `original=true` for the uploaded files. Documents that cannot be read are listed in `_errors.txt`.',
          querystring: documentFilterParams.extend({
            ids: z.string().regex(/^\d+(,\d+)*$/).max(20_000).optional(),
            original: z.stringbool().default(false),
          }),
        },
      },
      async (req, reply) => {
        const { ids: idList, original, ...rest } = req.query;
        const filter = (await applySearchSyntax(ctx, req.access!, parseDocumentFilter(rest))).filter;
        const hasFilter = Object.keys(filter).length > 0;
        if (!idList && !hasFilter) throw badRequest('Choose the documents: ids, or the filters of the list');
        const backend = ctx.backend(req.access!);
        const ids = idList ? [...new Set(idList.split(',').map(Number))] : await backend.documentIds(filter);
        if (!ids.length) throw badRequest('No documents match');
        if (ids.length > MAX_ZIP_DOCUMENTS) throw badRequest(`At most ${MAX_ZIP_DOCUMENTS} documents can be downloaded at once – ${ids.length} were chosen`);

        const zip = new ZipWriter();
        const used = new Set<string>();
        const errors: string[] = [];
        async function* files() {
          for (const id of ids) {
            if (req.raw.destroyed) return;
            try {
              const doc = await backend.getDocument(id);
              const file = await backend.download(doc.id, { original });
              let name = safeZipName(file.filename ?? doc.original_file_name ?? '', `document-${doc.id}`);
              if (/^application\/pdf/i.test(file.contentType) && !/\.pdf$/i.test(name)) name += '.pdf';
              if (used.has(name.toLowerCase())) name = `${doc.id}-${name}`;
              if (!zip.fits(name, file.data.byteLength)) {
                errors.push(`${id}: left out – the ZIP file would exceed 4 GB`);
                continue;
              }
              used.add(name.toLowerCase());
              const modified = new Date(doc.created_date ?? doc.created ?? doc.added ?? Date.now());
              for (const part of zip.entry({ name, data: file.data, modified })) yield part;
            } catch (err) {
              errors.push(`${id}: ${describeError(err)}`);
            }
          }
          if (errors.length) for (const part of zip.entry({ name: '_errors.txt', data: Buffer.from(`${errors.join('\n')}\n`) })) yield part;
          yield zip.finish();
        }
        const day = new Date().toISOString().slice(0, 10);
        return reply
          .header('Content-Type', 'application/zip')
          .header('Content-Disposition', `attachment; filename="documents-${day}.zip"`)
          .header('Cache-Control', 'no-store')
          .send(Readable.from(files()));
      },
    );

    app.get(
      '/api/documents/facets',
      {
        schema: {
          description:
            'Number of documents per tag, correspondent, type and library within the filter. A group chosen as "any of these" (tags, correspondents, types, libraries) is counted without its own choice, so that more can be added; tags chosen as "all of these" (tagsAll) are counted within the choice.',
          querystring: documentFilterParams,
        },
      },
      async (req): Promise<DocumentFacetsResponse> => {
        const backend = ctx.backend(req.access!);
        const { filter } = await applySearchSyntax(ctx, req.access!, parseDocumentFilter(req.query));
        return facetsOf((f) => backend.facets(f), filter);
      },
    );

    app.get('/api/documents/:id', { schema: { params: z.object({ id: z.coerce.number().int().positive() }) } }, async (req): Promise<DocumentDetail> => {
      const backend = ctx.backend(req.access!);
      const d = await backend.getDocument(req.params.id);
      return detail(d, req.access!, (await backend.fileChecksums([d], { detail: true })).get(d.id));
    });

    app.get('/api/documents/:id/thumb', { schema: { params: z.object({ id: z.coerce.number().int().positive() }), hide: true } }, async (req, reply) => {
      const { data, contentType } = await ctx.backend(req.access!).thumbnail(req.params.id);
      return sendThumbnail(reply, data, contentType);
    });

    app.patch(
      '/api/documents/:id',
      {
        schema: {
          description: 'Change the metadata of a document. Names of tags, correspondents and types are created when missing.',
          params: z.object({ id: z.coerce.number().int().positive() }),
          body: z.object({
            title: z.string().max(512).optional(),
            created: z.string().max(40).nullable().optional(),
            correspondent: z.string().max(256).nullable().optional(),
            documentType: z.string().max(256).nullable().optional(),
            tags: z.array(z.string().max(128)).max(200).optional(),
            customFields: z.array(z.object({ field_name: z.string().max(128), value: z.string().max(10_000) })).max(100).optional(),
            archiveSerialNumber: z.number().int().min(0).nullable().optional(),
            libraryId: z.number().int().positive().optional(),
            /** Built-in archive: id of a storage path of the document's library (folder view), null = none. */
            storagePath: z.number().int().positive().nullable().optional(),
          }),
        },
      },
      async (req): Promise<{ document: DocumentDetail; notes: string[]; changed: string[] }> => {
        const backend = ctx.backend(req.access!);
        const doc = await backend.getDocument(req.params.id);
        await assertMayEdit(ctx, req.access!, doc, req.body);
        const plan = await planManualUpdate(ctx, doc, req.body as DocumentUpdateInput);
        if (req.body.archiveSerialNumber !== undefined && req.body.archiveSerialNumber !== (doc.archive_serial_number ?? null)) {
          plan.patch.archive_serial_number = req.body.archiveSerialNumber;
        }
        if (req.body.libraryId !== undefined && req.body.libraryId !== doc.library_id) {
          if (!backend.capabilities.libraries) throw badRequest('This archive has no libraries');
          plan.patch.library_id = req.body.libraryId;
        }
        // With a move, also the same id: it must then belong to the new library.
        if (req.body.storagePath !== undefined && (req.body.storagePath !== (doc.storage_path ?? null) || plan.patch.library_id !== undefined)) {
          if (!backend.capabilities.libraries) throw badRequest('Storage paths are set in Paperless-ngx');
          plan.patch.storage_path = req.body.storagePath;
        }
        const userId = userIdOf(req.access!);
        const updated = await applyPlannedUpdate(ctx, doc, plan, { source: 'edit', origin: { actor: 'user', actorId: userId }, scope: req.access! });
        // Without the extra request a detail may need (Paperless-ngx: metadata) – GET /api/documents/:id has it.
        const sums = (await backend.fileChecksums([updated])).get(updated.id);
        return { document: detail(updated, req.access!, sums), notes: plan.notes, changed: Object.keys(plan.patch) };
      },
    );

    app.delete('/api/documents/:id', { schema: { params: z.object({ id: z.coerce.number().int().positive() }) } }, async (req) => {
      const backend = ctx.backend(req.access!);
      const doc = await backend.getDocument(req.params.id);
      const origin = { actor: 'user' as const, actorId: userIdOf(req.access!) };
      await backend.deleteDocument(doc.id, origin);
      ctx.events.emit({ type: 'document.deleted', id: doc.id, origin, libraryId: doc.library_id ?? null });
      return { ok: true, trash: backend.capabilities.trash };
    });

    app.post(
      '/api/documents/bulk',
      {
        schema: {
          description: 'Change, delete, analyse or OCR many documents – by id or by filter.',
          body: z.object({
            ids: z.array(z.number().int().positive()).max(10_000).optional(),
            filter: documentFilterParams.optional(),
            action: z.enum(['edit', 'delete', 'analyze', 'ocr', 'restore']),
            edit: z
              .object({
                addTags: z.array(z.string().max(128)).max(100).optional(),
                removeTags: z.array(z.string().max(128)).max(100).optional(),
                correspondent: z.string().max(256).nullable().optional(),
                documentType: z.string().max(256).nullable().optional(),
                customField: z.object({ name: z.string().max(128), value: z.string().max(10_000) }).optional(),
                libraryId: z.number().int().positive().optional(),
                /** Built-in archive: id of a storage path of the documents' library, null = none. */
                storagePath: z.number().int().positive().nullable().optional(),
              })
              .optional(),
          }),
        },
      },
      async (req): Promise<BulkEditResult> => bulkEdit(ctx, engine, req.access!, req.body as BulkEditInput),
    );

    app.get(
      '/api/documents/:id/file',
      {
        schema: {
          description: 'The document file. Default: the archived PDF if there is one, else the original. `original=true` for the uploaded file.',
          params: z.object({ id: z.coerce.number().int().positive() }),
          querystring: z.object({ original: z.stringbool().default(false), version: z.coerce.number().int().positive().optional(), inline: z.stringbool().default(true) }),
        },
      },
      async (req, reply) => {
        const backend = ctx.backend(req.access!);
        const doc = await backend.getDocument(req.params.id);
        const opts = { original: req.query.original, version: req.query.version };
        // Built-in archive: the checksum is known without reading the file – an unchanged one is not sent again.
        const archive = ctx.archive();
        const known = archive instanceof LocalBackend ? archive.fileSha256(req.access!, doc.id, opts) : null;
        if (known && etagMatches(req.headers['if-none-match'], known)) return reply.code(304).header('ETag', `"${known}"`).header('Cache-Control', 'private, no-cache').send();
        const file = await backend.download(doc.id, opts);
        const sha256 = file.sha256 ?? createHash('sha256').update(file.data).digest('hex');
        reply
          .header('ETag', `"${sha256}"`)
          .header('Repr-Digest', `sha-256=:${Buffer.from(sha256, 'hex').toString('base64')}:`);
        if (etagMatches(req.headers['if-none-match'], sha256)) return reply.code(304).header('Cache-Control', 'private, no-cache').send();
        // Revalidated with the ETag instead of kept for a fixed time.
        return sendFile(req, reply, file.data, file.contentType, file.filename ?? doc.original_file_name ?? `document-${doc.id}`, req.query.inline, 'private, no-cache');
      },
    );

    app.get(
      '/api/documents/:id/activity',
      { schema: { description: 'What happened to a document: AI analyses, OCR, changes.', params: z.object({ id: z.coerce.number().int().positive() }) } },
      async (req): Promise<ActivityItem[]> => {
        const doc = await ctx.backend(req.access!).getDocument(req.params.id);
        return documentActivity(ctx, doc.id, doc.library_id ?? null);
      },
    );

    app.post(
      '/api/documents/upload',
      {
        schema: {
          description:
            'Upload one or more files (multipart/form-data, field `file`). Other fields: libraryId or library (name), title, created, tags (comma-separated), correspondent, documentType, skipAnalysis, stack (several documents in one PDF: not analysed, it waits to be split), prompt (for the analysis; whether a new document gets one is decided by the settings of the automatic processing). Header Idempotency-Key (per user). Without a library: the default library of the user. ' +
            '`background=true` (built-in archive): answer `queued` as soon as the files are kept and store them in the background – for many files at once; the outcome follows as intake events (/api/events) and in /api/intake.',
          consumes: ['multipart/form-data'],
          querystring: z.object({ background: z.stringbool().default(false) }),
        },
      },
      async (req): Promise<{ results: UploadResult[] }> => ({ results: await receiveUploads(ctx, req, 'upload', {}, undefined, undefined, { background: req.query.background }) }),
    );

    // Share target of the installed app (PWA): files shared from other apps land here.
    app.post('/share-target', { config: { auth: 'public' }, schema: { hide: true, consumes: ['multipart/form-data'] } }, async (req, reply) => {
      // A browser navigation: without a session go to the sign-in page instead of an error.
      if (!req.access || !hasScope(req.access, 'upload')) return reply.redirect('/login', 303);
      try {
        const results = await receiveUploads(ctx, req, 'share');
        const ok = results.filter((r) => r.status === 'stored' || r.status === 'forwarded' || r.status === 'duplicate').length;
        return reply.redirect(`/inbox?shared=${ok}&of=${results.length}`, 303);
      } catch (err) {
        return reply.redirect(`/inbox?shareError=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`, 303);
      }
    });

    app.post(
      '/api/documents/:id/analyze',
      {
        schema: {
          params: z.object({ id: z.coerce.number().int().positive() }),
          // Fastify validates a missing body as null.
          body: z
            .object({
              prompt: z.string().max(50_000).optional(),
              /** Processing settings for this analysis only (prompt wizard test). */
              processing: z.record(z.string(), z.unknown()).optional(),
              /**
               * With `prompt`: the settings of the prompt rule that applies to the document (fields, custom
               * fields, allowed tags and document types, model), with the prompt of the request instead of the
               * rule's (prompt playground, #1105). Without it a prompt is tested with the general settings.
               */
              ruleSettings: z.boolean().optional(),
            })
            .nullish(),
        },
      },
      async (req) => {
        const doc = await ctx.backend(req.access!).getDocument(req.params.id);
        // An analysis is an editor's action (it uses the AI of the instance); readers cannot start one.
        if (!canEdit(req.access!, doc.library_id)) throw new HttpProblem(403, 'Not allowed to change this document');
        const processing = req.body?.processing
          ? configSchema.parse(deepMerge(structuredClone(ctx.cfg), { processing: req.body.processing } as DeepPartial<AppConfig>)).processing
          : undefined;
        // The manual review analyses like the automatic processing: with the prompt rule that applies.
        // The playground tests its own prompt with the settings of that rule (#1105).
        const explicit = Boolean(req.body?.prompt) || Boolean(processing);
        const withRule = !explicit || (Boolean(req.body?.ruleSettings) && !processing);
        const plan = withRule ? await planAnalysis(ctx, doc, { record: false }) : null;
        const result = await analyzeContent(ctx, ocr.storedText(doc) ?? doc.content ?? '', {
          feature: explicit ? 'playground' : 'manual',
          documentId: doc.id,
          customPrompt: req.body?.prompt ?? plan?.prompt?.prompt,
          filename: doc.original_file_name,
          processing: processing ?? plan?.processing,
          model: plan?.model ?? undefined,
          libraryId: doc.library_id ?? null,
        });
        return { ...result, rule: describePlan(plan) };
      },
    );

    app.post(
      '/api/documents/:id/apply',
      {
        schema: {
          params: z.object({ id: z.coerce.number().int().positive() }),
          body: z.object({
            title: z.string().max(512).optional(),
            correspondent: z.string().max(256).nullable().optional(),
            documentType: z.string().max(256).nullable().optional(),
            tags: z.array(z.string().max(128)).max(200).optional(),
            created: z.string().max(40).nullable().optional(),
            customFields: z.array(z.object({ field_name: z.string(), value: z.string() })).optional(),
            /** Library prompt of the prompt rule the suggestion came from (recorded in the history). */
            promptId: z.number().int().positive().optional(),
          }),
        },
      },
      async (req) => {
        const doc = await ctx.backend(req.access!).getDocument(req.params.id);
        await assertMayEdit(ctx, req.access!, doc, req.body);
        const plan = await planManualUpdate(ctx, doc, req.body);
        const prompt = req.body.promptId ? ctx.repos.prompts.get(req.body.promptId) : undefined;
        const updated = await applyPlannedUpdate(ctx, doc, plan, {
          source: 'manual',
          prompt: prompt ? { id: prompt.id, name: prompt.name } : null,
          origin: { actor: 'user', actorId: userIdOf(req.access!), ref: 'review' },
          scope: req.access!,
        });
        rag.requestSync();
        return { document: summary(updated), notes: plan.notes, changed: Object.keys(plan.patch) };
      },
    );

    // Playground: recent documents with thumbnails, analysed with a custom prompt (nothing is saved).
    app.get(
      '/api/playground/documents',
      { schema: { querystring: z.object({ limit: z.coerce.number().int().min(1).max(48).default(16), query: z.string().max(200).optional() }) } },
      async (req) => {
        const { limit, query } = req.query;
        const backend = ctx.backend(req.access!);
        // Document ids (#1169): one id comes first, then what the text search finds; several, or one
        // written as "#12", are the documents to test with, in the order typed.
        const ids = typedDocumentIds(query ?? '')?.slice(0, limit);
        const byId = ids ? (await backend.queryDocuments({ filter: { ids }, limit: ids.length })).results : [];
        const found = (ids ?? []).flatMap((id) => byId.find((d) => d.id === id) ?? []);
        if (ids && (ids.length > 1 || (found.length && query!.includes('#')))) return found.map(summary);
        const res = await backend.searchDocuments({ pageSize: limit, query });
        return [...found, ...res.results.filter((d) => !found.some((f) => f.id === d.id))].slice(0, limit).map(summary);
      },
    );

    // ---------------------------------------------------------------- document chat

    app.post(
      '/api/chat/document/:id',
      {
        schema: {
          params: z.object({ id: z.coerce.number().int().positive() }),
          body: z.object({ message: z.string().min(1).max(20_000), history: z.array(chatTurn).max(50).default([]) }),
        },
      },
      async (req, reply) => {
        ctx.chatLlm(); // fail fast (before streaming) if the chat AI provider is not configured
        await sendEventStream<ChatStreamEvent>(req, reply, (signal) => documentChat(ctx, req.params.id, req.body.message, req.body.history, signal, req.access!));
      },
    );

    // ---------------------------------------------------------------- legacy chat (browser extension of Paperless-AI ≤ 3.x)

    const legacyHistory = new Map<string, { turns: ChatTurn[]; at: number }>();
    const historyKey = (id: number, who: string) => `${who}:${id}`;
    // Conversations expire after an hour; at most 500 are kept (oldest dropped first).
    const remember = (key: string, entry: { turns: ChatTurn[]; at: number }) => {
      const cutoff = Date.now() - 3600_000;
      for (const [k, v] of legacyHistory) if (v.at < cutoff) legacyHistory.delete(k);
      legacyHistory.delete(key);
      legacyHistory.set(key, entry);
      while (legacyHistory.size > 500) legacyHistory.delete(legacyHistory.keys().next().value!);
    };
    const who = (p: Principal | null) => (p?.kind === 'user' ? `u${p.userId}` : 'key');

    app.get('/chat/init/:id', { schema: { hide: true, params: z.object({ id: z.coerce.number().int().positive() }) } }, async (req) => {
      const doc = await ctx.backend(req.access!).getDocument(req.params.id);
      remember(historyKey(doc.id, who(req.principal)), { turns: [], at: Date.now() });
      return { documentTitle: doc.title, initialized: true };
    });
    app.get('/chat/init', { schema: { hide: true, querystring: z.object({ documentId: z.coerce.number().int().positive() }) } }, async (req) => {
      const doc = await ctx.backend(req.access!).getDocument(req.query.documentId);
      remember(historyKey(doc.id, who(req.principal)), { turns: [], at: Date.now() });
      return { documentTitle: doc.title, initialized: true };
    });

    app.post(
      '/chat/message',
      { schema: { hide: true, body: z.object({ documentId: z.coerce.number().int().positive(), message: z.string().min(1).max(20_000) }) } },
      async (req, reply) => {
        ctx.chatLlm(); // fail fast (before streaming) if the chat AI provider is not configured
        const key = historyKey(req.body.documentId, who(req.principal));
        const entry = legacyHistory.get(key) ?? { turns: [], at: Date.now() };
        let answer = '';
        await sendEventStream<ChatStreamEvent>(
          req,
          reply,
          (signal) => documentChat(ctx, req.body.documentId, req.body.message, entry.turns, signal, req.access!),
          (e) => {
            if (e.type === 'delta') {
              answer += e.text;
              return `data: ${JSON.stringify({ content: e.text })}\n\n`;
            }
            if (e.type === 'done') {
              entry.turns.push({ role: 'user', content: req.body.message }, { role: 'assistant', content: answer });
              entry.turns.splice(0, Math.max(0, entry.turns.length - 20));
              entry.at = Date.now();
              remember(key, entry);
              // This format has no field for it: the browser extension shows the text only.
              const cut = e.truncated ? `data: ${JSON.stringify({ content: '\n\n*(The answer was cut off at the output limit.)*' })}\n\n` : '';
              return `${cut}data: [DONE]\n\n`;
            }
            return '';
          },
          (message) => `data: ${JSON.stringify({ error: message })}\n\n`,
        );
      },
    );
  };
