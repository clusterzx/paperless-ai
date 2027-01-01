/**
 * Editing PDFs of the built-in archive (pdfEdit.ts):
 *
 *   POST /api/documents/:id/pages   { pages: [{ page, rotate? }] }  → a new version: these pages, in this order, turned
 *   POST /api/documents/:id/split   { parts: "1-2, 3-5" | [[1,2],[3,4,5]], titles?, inherit?, deleteOriginal? }  → new documents
 *   POST /api/documents/:id/split/suggest  → where the AI would split (changes nothing)
 *   GET  /api/documents/stacks  → uploaded stacks that wait to be split
 *   POST /api/documents/:id/split/done  → the stack is dealt with (it may stay, as a document)
 *   POST /api/documents/merge       { ids, title?, deleteOriginals? }  → one new document
 *
 * A PDF original is edited – or the archived PDF of an Office document or e-mail. An edit is a new
 * version (the version before stays and can be made current again); split and merge make new
 * documents with the metadata of the source (merge: of the first, tags of all).
 */
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Services } from '../http/app.js';
import { badRequest, HttpProblem } from '../http/helpers.js';
import { LocalBackend } from '../archive/backend.js';
import { editPages, mergePdfs, pageCount, parseParts, splitPdf, type PageEdit } from '../archive/pdfEdit.js';
import { blankPages, pdfPageTexts, renderPdfPage } from '../archive/files.js';
import { suggestSplit } from '../archive/splitSuggest.js';
import { readableChars } from '../ocr/render.js';
import type { SplitSuggestion, StackInfo } from '../../shared/api.js';
import { canEdit, hasScope, userIdOf, type AccessScope } from '../access/scope.js';
import { audit } from '../access/context.js';
import { ANALYSIS_SKIPPED_REASON, STACK_REASON } from '../processing/engine.js';
import { assessText } from '../ocr/quality.js';
import { notSupported, type ChangeOrigin, type DocumentPatch } from '../backend/types.js';

const id = z.object({ id: z.coerce.number().int().positive() });

export const pdfEditRoutes =
  ({ ctx, engine, ocr }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    const local = (): LocalBackend => {
      const b = ctx.archive();
      if (!(b instanceof LocalBackend)) throw notSupported('Editing PDFs');
      return b;
    };
    const originOf = (scope: AccessScope, ref: string): ChangeOrigin => ({ actor: 'user', actorId: userIdOf(scope), ref });

    const isStack = (docId: number) => ctx.repos.documents.get(docId)?.reason === STACK_REASON;

    /** The PDF of the current version to edit: the original, or the archived PDF made of it. */
    const pdfOf = async (b: LocalBackend, scope: AccessScope, docId: number) => {
      const row = b.editableRow(scope, docId);
      const original = b.fileRow(docId, row.current_version, 'original');
      const file = original?.mime_type === 'application/pdf' ? original : b.fileRow(docId, row.current_version, 'archive');
      if (!file) throw badRequest('Only PDFs can be edited (and Office documents or e-mails with an archived PDF)');
      const name = (row.original_filename ?? `document-${docId}`).replace(/\.[^./\\]{1,10}$/, '');
      return { row, bytes: new Uint8Array(await b.blobs.read(file.blob_sha256)), filename: `${name}.pdf` };
    };

    /** The text of a version, and where it comes from. */
    const textOf = (docId: number, version: number) =>
      ctx.db.prepare('SELECT text, source, quality FROM lib_document_text WHERE document_id = ? AND version = ?').get(docId, version) as
        { text: string; source: 'text_layer' | 'ocr' | 'manual' | 'import'; quality: number | null } | undefined;
    const chars = (text: string) => text.replace(/\s+/g, '').length;
    /**
     * About how much text `pages` of the `total` pages have, when the text of the document does not
     * come from its PDF (OCR, Paperless-ngx, typed). The pages alone may have none then (#1216).
     */
    const expectedChars = (docId: number, version: number, pages: number, total: number): number | undefined => {
      const text = textOf(docId, version);
      if (!text || text.source === 'text_layer') return undefined;
      return Math.round((chars(text.text) * Math.min(pages, total)) / Math.max(1, total));
    };
    /** What becomes of the text of edited pages: it is there, OCR reads it now, or it is missing. */
    const textState = async (unread: number[]): Promise<'kept' | 'reading' | 'missing'> => {
      for (const docId of unread) if (!(await engine.readsUnread(docId))) return 'missing';
      return unread.length ? 'reading' : 'kept';
    };

    /**
     * Store a PDF as a new document in the library of `from` (title given), with its metadata unless `inherit` is false
     * (of an uploaded stack the tags stay: nothing analysed it, they were chosen for what is in it).
     */
    const addLike = async (
      b: LocalBackend,
      scope: AccessScope,
      from: number,
      data: Uint8Array,
      filename: string,
      title: string,
      tags: number[] | null,
      ref: string,
      inherit = true,
      text: { expectedChars?: number; known?: { text: string; source: 'ocr' | 'manual' | 'import'; pages: number } } = {},
    ) => {
      const src = await b.getDocument(scope, from);
      const res = await b.ingest(scope, { data, filename }, 'api', {
        libraryId: src.library_id ?? undefined,
        title,
        created: inherit ? (src.created_date ?? src.created ?? undefined) : undefined,
        skipAnalysis: true,
        noBarcodes: true,
        expectedChars: text.expectedChars,
        context: { comment: ref },
      });
      if (res.status !== 'stored' || !res.documentId)
        throw new HttpProblem(res.status === 'rejected' ? 400 : 500, res.reason ?? 'The new document could not be stored');
      if (text.known) {
        const quality = assessText(text.known.text, text.known.pages, ctx.cfg.ocr.poorBelow).score;
        b.setText(res.documentId, 1, text.known.text, text.known.source, quality);
        b.refreshFts(res.documentId);
      }
      if (!inherit && !(isStack(from) && src.tags?.length)) return { id: res.documentId, unread: res.unread ?? false };
      const patch: DocumentPatch = inherit
        ? {
            correspondent: src.correspondent ?? null,
            document_type: src.document_type ?? null,
            storage_path: src.storage_path ?? null,
            tags: tags ?? src.tags ?? [],
            custom_fields: (src.custom_fields ?? []).map((f) => ({ field: f.field, value: f.value })),
          }
        : { tags: src.tags ?? [] };
      const o = originOf(scope, ref);
      await b.updateDocument(scope, res.documentId, patch, o);
      ctx.events.emit({
        type: 'document.updated',
        id: res.documentId,
        fields: Object.keys(patch),
        origin: o,
        libraryId: src.library_id ?? null,
      });
      return { id: res.documentId, unread: res.unread ?? false };
    };

    const trash = async (b: LocalBackend, scope: AccessScope, ids: number[], ref: string) => {
      if (!hasScope(scope, 'delete')) throw new HttpProblem(403, 'The API key does not have the "delete" scope');
      for (const docId of ids) {
        const o = originOf(scope, ref);
        const lib = b.row(docId)?.library_id ?? null;
        await b.deleteDocument(scope, docId, o);
        ctx.events.emit({ type: 'document.deleted', id: docId, origin: o, libraryId: lib });
      }
    };

    // ---------------------------------------------------------------- page images for the editor

    /** Page images recently made (sha256 of the PDF + page) – the editor asks for every page. */
    const pageImages = new Map<string, Buffer>();
    app.get(
      '/api/documents/:id/pages/:page/image',
      {
        schema: {
          hide: true,
          params: z.object({ id: z.coerce.number().int().positive(), page: z.coerce.number().int().min(1).max(5000) }),
          // The editor's small pages, a thumbnail for the large tiles (#1128), or a page to read before splitting.
          querystring: z.object({ width: z.coerce.number().int().min(120).max(1000).default(240) }),
        },
      },
      async (req, reply) => {
        const b = local();
        const row = b.readableRow(req.access!, req.params.id);
        const original = b.fileRow(row.id, row.current_version, 'original');
        const file = original?.mime_type === 'application/pdf' ? original : b.fileRow(row.id, row.current_version, 'archive');
        if (!file) throw badRequest('Not a PDF');
        const key = `${file.blob_sha256}:${req.params.page}:${req.query.width}`;
        let image = pageImages.get(key);
        if (!image) {
          image =
            (await renderPdfPage(new Uint8Array(await b.blobs.read(file.blob_sha256)), req.params.page - 1, req.query.width)) ?? undefined;
          if (!image) throw new HttpProblem(404, 'No such page');
          pageImages.set(key, image);
          if (pageImages.size > 300) pageImages.delete(pageImages.keys().next().value!);
        }
        return reply
          .header('Cache-Control', 'private, max-age=3600')
          .header('ETag', `"${key.slice(0, 16)}-${req.params.page}-${req.query.width}"`)
          .header('Content-Security-Policy', "default-src 'none'; sandbox")
          .type('image/webp')
          .send(image);
      },
    );

    app.post(
      '/api/documents/:id/pages',
      {
        schema: {
          tags: ['Documents'],
          summary: 'Turn, remove or reorder pages (a new version)',
          description:
            '`pages`: the pages of the result in their order - the page number in the current PDF (1 = first) and how far to turn it (90, 180, 270). Pages left out are removed. The version before stays. `text` in the answer: `kept`, `reading` (the text is not in the PDF, OCR reads the pages now) or `missing` (OCR cannot read them).',
          params: id,
          body: z.object({
            pages: z
              .array(z.object({ page: z.number().int().min(1), rotate: z.number().int().optional() }))
              .min(1)
              .max(5000),
          }),
        },
      },
      async (req) => {
        const b = local();
        const scope = req.access!;
        const { row, bytes, filename } = await pdfOf(b, scope, req.params.id);
        const before = await pageCount(bytes);
        const pages = req.body.pages as PageEdit[];
        const turned = pages.filter((p) => (p.rotate ?? 0) % 360 !== 0).length;
        const sameOrder = pages.length === before && pages.every((p, i) => p.page === i + 1);
        if (sameOrder && !turned) throw badRequest('Nothing to change');
        const comment = [
          turned ? `${turned} page(s) turned` : '',
          pages.length < before ? `${before - pages.length} page(s) removed` : '',
          !sameOrder && pages.length >= before ? 'pages reordered' : '',
        ]
          .filter(Boolean)
          .join(', ')
          .replace(/^./, (c) => c.toUpperCase());
        const edited = await editPages(bytes, pages);
        const prevVersion = row.current_version;
        const prevText = textOf(row.id, prevVersion);
        const res = await b.ingest(scope, { data: edited, filename }, 'api', {
          replaces: row.id,
          skipAnalysis: true,
          // Turned pages keep the text (below); pages removed or in another order are read again.
          expectedChars: sameOrder ? undefined : expectedChars(row.id, prevVersion, pages.length, before),
          context: { comment },
        });
        if (res.status !== 'stored')
          throw new HttpProblem(res.status === 'rejected' ? 400 : 500, res.reason ?? 'The edited PDF could not be stored');
        const version = b.row(row.id)!.current_version;
        // The text is not in the PDF (read by the OCR, from Paperless-ngx): turned pages keep it.
        if (sameOrder && prevText?.text && chars(textOf(row.id, version)?.text ?? '') < chars(prevText.text) * 0.5) {
          b.setText(row.id, version, prevText.text, prevText.source, prevText.quality);
          b.refreshFts(row.id);
        }
        audit(ctx, scope, 'document.pages_edited', `document:${row.id}`, { comment, version }, row.library_id);
        return { ok: true, version, pages: pages.length, comment, text: await textState(res.unread ? [row.id] : []) };
      },
    );

    app.get(
      '/api/documents/stacks',
      { schema: { tags: ['Documents'], summary: 'Uploaded stacks that wait to be split' } },
      async (req): Promise<StackInfo[]> => {
        local();
        const rows = ctx.db
          .prepare(
            `SELECT d.id, d.title, d.page_count, d.added, d.library_id FROM lib_documents d JOIN documents s ON s.id = d.id
             WHERE s.status = 'skipped' AND s.reason = ? AND d.deleted_at IS NULL ORDER BY d.id DESC`,
          )
          .all(STACK_REASON) as { id: number; title: string; page_count: number | null; added: string; library_id: number }[];
        const pending = engine.pendingDocuments();
        return rows
          .filter((r) => canEdit(req.access!, r.library_id))
          .map((r) => ({ id: r.id, title: r.title, pages: r.page_count ?? 0, added: r.added, reading: pending.has(r.id) }));
      },
    );

    app.post(
      '/api/documents/:id/split/done',
      {
        schema: {
          tags: ['Documents'],
          summary: 'Take a stack off the list of those to split',
          description: 'The document stays as it is, without an AI analysis. Changes nothing for a document that is no stack.',
          params: id,
        },
      },
      async (req) => {
        const row = local().editableRow(req.access!, req.params.id);
        if (isStack(row.id)) ctx.repos.documents.markSkipped(row.id, null, ANALYSIS_SKIPPED_REASON, row.modified);
        return { ok: true };
      },
    );

    app.post(
      '/api/documents/:id/split/suggest',
      {
        schema: {
          tags: ['Documents'],
          summary: 'Suggest where to split a scanned stack (AI)',
          description:
            'Sends the first and last lines of every page to the AI provider of the settings. Pages without text that the OCR has not read yet are read first, which can take minutes; their text is kept for the next time. Changes nothing in the document.',
          params: id,
        },
      },
      async (req): Promise<SplitSuggestion> => {
        const b = local();
        const { row, bytes } = await pdfOf(b, req.access!, req.params.id);
        const pages = await pdfPageTexts(bytes);
        if (pages.length < 2) throw badRequest('The PDF has only one page');
        /** Put texts where a page has none; returns the last page that got one (0 = none). */
        const fill = (texts: (string | null)[]) => {
          let last = 0;
          pages.forEach((page, i) => {
            if (readableChars(page) || !readableChars(texts[i] ?? '')) return;
            pages[i] = texts[i]!;
            last = i + 1;
          });
          return last;
        };
        const before = ocr.pageTexts(row.id, bytes);
        fill(before);
        // What the OCR has read and found nothing on is blank: it is not read again.
        let unread = pages.flatMap((p, i) => (readableChars(p) || typeof before[i] === 'string' ? [] : [i + 1]));
        const archived = unread.length ? b.fileRow(row.id, row.current_version, 'archive') : undefined;
        if (archived) {
          // Read elsewhere, or before the texts of the pages were kept: the archived PDF has the text, as far as it was read.
          const last = fill(await pdfPageTexts(new Uint8Array(await b.blobs.read(archived.blob_sha256))));
          unread = unread.filter((page) => page > last);
        }
        if (unread.length) {
          await ocr.readPages(row.id, bytes, unread);
          fill(ocr.pageTexts(row.id, bytes));
        }
        const suggestion = await suggestSplit(ctx, pages, row.id);
        // The OCR reads a punch hole as "0": one character is no text. What counts is the look of the page.
        const candidates = pages.flatMap((p, i) => (readableChars(p) <= 1 ? [i + 1] : []));
        return { ...suggestion, pages: pages.length, blank: await blankPages(bytes, candidates), ocr: unread.length > 0 };
      },
    );

    app.post(
      '/api/documents/:id/split',
      {
        schema: {
          tags: ['Documents'],
          summary: 'Split a PDF into new documents',
          description:
            '`parts`: "1-2, 3-5" (each comma starts a document) or [[1,2],[3,4,5]]. The new documents get the metadata of this one, and `titles` (one per part) if given. `inherit: false` leaves the metadata and the date empty, for a stack of unrelated documents (one uploaded with `stack` passes on its tags). One part alone is allowed when it leaves pages out; `deleteOriginal` moves it to the trash. `text` in the answer: as for `/pages`.',
          params: id,
          body: z.object({
            parts: z.union([
              z.string().max(2000),
              z
                .array(z.array(z.number().int().min(1)).min(1))
                .min(1)
                .max(500),
            ]),
            titles: z.array(z.string().trim().max(512)).max(500).optional(),
            inherit: z.boolean().default(true),
            deleteOriginal: z.boolean().default(false),
          }),
        },
      },
      async (req) => {
        const b = local();
        const scope = req.access!;
        const { row, bytes, filename } = await pdfOf(b, scope, req.params.id);
        if (req.body.deleteOriginal && !hasScope(scope, 'delete'))
          throw new HttpProblem(403, 'The API key does not have the "delete" scope');
        const total = await pageCount(bytes);
        const parts = typeof req.body.parts === 'string' ? parseParts(req.body.parts, total) : req.body.parts;
        if (typeof req.body.parts !== 'string') parseParts(parts.map((p) => p.join(',')).join(','), total); // the same checks
        // One part alone takes a document out of the stack; all pages in one part would only be a copy.
        if (!parts.length || (parts.length === 1 && parts[0].length === total)) throw badRequest('Split into at least two parts');
        const titles = req.body.titles;
        if (titles && titles.length !== parts.length) throw badRequest('One title per part');
        const files = await splitPdf(bytes, parts);
        const doc = await b.getDocument(scope, row.id);
        const ref = `split:${row.id}`;
        const ids: number[] = [];
        const unread: number[] = [];
        for (const [i, data] of files.entries()) {
          const title = titles?.[i] || `${doc.title} (${i + 1}/${files.length})`;
          const part = await addLike(b, scope, row.id, data, filename.replace(/\.pdf$/, ` (${i + 1}).pdf`), title, null, ref, req.body.inherit, {
            expectedChars: expectedChars(row.id, row.current_version, parts[i].length, total),
          });
          ids.push(part.id);
          if (part.unread) unread.push(part.id);
        }
        if (req.body.deleteOriginal) await trash(b, scope, [row.id], ref);
        audit(ctx, scope, 'document.split', `document:${row.id}`, { into: ids }, row.library_id);
        return { documents: ids, text: await textState(unread) };
      },
    );

    app.post(
      '/api/documents/merge',
      {
        schema: {
          tags: ['Documents'],
          summary: 'Merge documents into a new one',
          description:
            'The PDFs in the given order, as one new document with the metadata of the first (tags of all). All documents must be in the same library. `deleteOriginals` moves them to the trash.',
          body: z.object({
            ids: z.array(z.number().int().positive()).min(2).max(200),
            title: z.string().trim().max(512).optional(),
            deleteOriginals: z.boolean().default(false),
          }),
        },
      },
      async (req) => {
        const b = local();
        const scope = req.access!;
        const ids = [...new Set(req.body.ids)];
        if (ids.length < 2) throw badRequest('Merge at least two documents');
        if (req.body.deleteOriginals && !hasScope(scope, 'delete'))
          throw new HttpProblem(403, 'The API key does not have the "delete" scope');
        const sources = [];
        for (const docId of ids) sources.push(await pdfOf(b, scope, docId));
        const lib = sources[0].row.library_id;
        if (sources.some((s) => s.row.library_id !== lib)) throw badRequest('All documents must be in the same library');
        if (!canEdit(scope, lib)) throw new HttpProblem(403, 'Not allowed to change documents of this library');
        const merged = await mergePdfs(sources.map((s) => s.bytes));
        const first = await b.getDocument(scope, ids[0]);
        const tags = new Set<number>();
        for (const docId of ids) for (const t of (await b.getDocument(scope, docId)).tags ?? []) tags.add(t);
        const ref = `merge:${ids.join(',')}`;
        // Text that is not in the PDFs is known already (#1216): joined, unless OCR reads the new document
        // anyway to lay the text into its PDF.
        const texts = sources.map((s) => textOf(s.row.id, s.row.current_version));
        const own = texts.map((x) => x?.source).find((s) => s && s !== 'text_layer') as 'ocr' | 'manual' | 'import' | undefined;
        const { enabled, mode, searchablePdf } = ctx.cfg.ocr;
        const known =
          own && !(enabled && mode !== 'manual' && searchablePdf)
            ? {
                text: texts
                  .map((x) => x?.text.trim())
                  .filter(Boolean)
                  .join('\n\n'),
                source: own,
                pages: await pageCount(merged),
              }
            : undefined;
        const { id: newId } = await addLike(
          b,
          scope,
          ids[0],
          merged,
          sources[0].filename,
          req.body.title || first.title,
          [...tags],
          ref,
          true,
          { known },
        );
        if (req.body.deleteOriginals) await trash(b, scope, ids, ref);
        audit(ctx, scope, 'document.merged', `document:${newId}`, { from: ids }, lib);
        return { documentId: newId };
      },
    );
  };
