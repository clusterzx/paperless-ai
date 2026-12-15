import { canEdit, readableLibraries, type AccessScope } from '../access/scope.js';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { OCR_RESULTS, OCR_SORTS } from '../../shared/api.js';
import type { OcrDocumentItem, OcrDocumentText, OcrFilter, OcrListResponse, OcrStatus } from '../../shared/api.js';
import type { Services } from '../http/app.js';
import { HttpProblem } from '../http/helpers.js';
import { hasOcrFilters, resultInfo } from '../db/ocrRepo.js';
import { assessText } from '../ocr/quality.js';
import { logger } from '../logger.js';

const log = logger.child({ module: 'ocr' });

const FILTERS = ['all', 'needs', 'missing', 'poor', 'fair', 'good', 'done', 'failed'] as const satisfies readonly OcrFilter[];
/** Upper limit of documents queued by one request. */
const MAX_BATCH = 5000;

/** Ids, comma-separated. */
const idsParam = z
  .string()
  .max(2000)
  .regex(/^\d+(,\d+)*$/, 'Comma-separated ids')
  .optional();
/** The filters of the list (#1124), also for "OCR all N that match". */
const listFilters = z.object({
  filter: z.enum(FILTERS).default('all'),
  search: z.string().max(200).optional(),
  result: z.enum(OCR_RESULTS).optional(),
  confidenceBelow: z.coerce.number().min(0).max(100).optional(),
  scoreMin: z.coerce.number().int().min(0).max(100).optional(),
  scoreMax: z.coerce.number().int().min(0).max(100).optional(),
  provider: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  pdf: z.enum(['yes', 'no']).optional(),
  correspondent: idsParam,
  documentType: idsParam,
  tag: idsParam,
});

export const ocrRoutes =
  ({ ctx, engine, ocr }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    /** The caller may read and change the document (built-in archive: editor of its library). */
    const editable = async (scope: AccessScope, id: number) => {
      const doc = await ctx.backend(scope).getDocument(id);
      if (!canEdit(scope, doc.library_id)) throw new HttpProblem(403, 'Not allowed to change this document');
      return doc;
    };

    /** Requested OCR runs that are not finished – including the one being read right now. */
    const pendingJobs = () => {
      const jobs = engine.ocrJobs();
      return jobs.queued.size + jobs.running.size;
    };
    const status = (): OcrStatus => {
      const s = ocr.status(0);
      // The document being read is shown as `active`; everything else waits or is being analysed.
      const pending = pendingJobs() - (s.active?.documentId != null && engine.ocrJobs().running.has(s.active.documentId) ? 1 : 0);
      return { ...s, queue: Math.max(0, pending) };
    };

    const requireOcr = async () => {
      if (!ctx.cfg.ocr.enabled) throw new HttpProblem(409, 'OCR is disabled – enable it in Settings → OCR');
      if (!(await ocr.canRead())) {
        throw new HttpProblem(409, 'OCR is not available in this installation (onnxruntime-node, sharp or @hyzyla/pdfium missing)');
      }
    };

    app.get('/api/ocr/status', async (req): Promise<OcrStatus> => {
      await ocr.isAvailable();
      const s = status();
      // The document being read: its title only for those who may read it.
      const scope = req.access!;
      if (s.active?.documentId != null && scope.libraries) {
        const readable = await ctx
          .backend(scope)
          .getDocument(s.active.documentId)
          .then(() => true)
          .catch(() => false);
        if (!readable) s.active = { ...s.active, documentId: null, title: null };
      }
      return s;
    });

    app.get(
      '/api/ocr/documents',
      {
        schema: {
          querystring: listFilters.extend({
            page: z.coerce.number().int().min(1).default(1),
            pageSize: z.coerce.number().int().min(1).max(200).default(50),
            sort: z.enum(OCR_SORTS).default('score'),
            order: z.enum(['asc', 'desc']).optional(),
          }),
        },
      },
      async (req): Promise<OcrListResponse> => {
        ocr.assessIfStale();
        const libs = readableLibraries(req.access!);
        const list = ctx.repos.ocr.list({ ...req.query, libraryIds: libs });
        const jobs = engine.ocrJobs();
        const active = ocr.status(0).active;
        const items: OcrDocumentItem[] = list.items.map((a) => ({
          id: a.id,
          title: a.title,
          url: ctx.documentLink(a.id),
          created: a.created,
          pages: a.pages,
          correspondent: a.correspondent ?? null,
          documentType: a.documentType ?? null,
          tags: a.tags ?? [],
          quality: a.quality,
          ocr: resultInfo(a.result),
          job:
            active?.documentId === a.id
              ? { state: 'running', reading: true, page: active.page, pages: active.pages }
              : jobs.running.has(a.id)
                ? { state: 'running' }
                : jobs.queued.has(a.id)
                  ? { state: 'queued' }
                  : null,
        }));
        const filtered = hasOcrFilters(req.query);
        return {
          items,
          total: list.total,
          page: list.page,
          pageSize: list.pageSize,
          counts: ctx.repos.ocr.counts(libs),
          filteredCounts: filtered ? ctx.repos.ocr.counts(libs, req.query) : null,
          facets: ctx.repos.ocr.facets(libs),
        };
      },
    );

    app.post(
      '/api/ocr/assess',
      { schema: { body: z.object({ full: z.boolean().optional() }).nullish() } },
      async (req, reply) => {
        if (!ctx.isConfigured()) throw new HttpProblem(409, 'Paperless-AI is not configured yet');
        void ocr.assessArchive({ full: req.body?.full });
        return reply.code(202).send(status());
      },
    );

    app.post(
      '/api/ocr/run',
      {
        schema: {
          description:
            'Read documents with OCR. Afterwards they run through the AI analysis (title, tags, correspondent, …); with `analyze: false` only the OCR runs and the metadata stay as they are.',
          body: z.object({
            ids: z.array(z.number().int().positive()).max(MAX_BATCH).optional(),
            filter: z.enum(FILTERS).optional(),
            /** All documents of the list with these filters (tab, search and filters as in GET /api/ocr/documents). */
            query: listFilters.partial({ filter: true }).optional(),
            analyze: z.boolean().optional(),
          }),
        },
      },
      async (req) => {
        await requireOcr();
        const ids =
          req.body.ids ??
          (req.body.query
            ? ctx.repos.ocr.ids(req.body.query, MAX_BATCH, readableLibraries(req.access!))
            : req.body.filter
              ? ctx.repos.ocr.ids(req.body.filter, MAX_BATCH, readableLibraries(req.access!))
              : []);
        let queued = 0;
        for (const id of ids) {
          engine.enqueue(id, { source: 'ocr', force: true, ocr: true, ...(req.body.analyze === false && { analyze: false }) });
          const jobs = engine.ocrJobs();
          if (jobs.queued.has(id) || jobs.running.has(id)) queued++;
        }
        if (queued) log.info(`OCR requested for ${queued} document(s)`);
        return { queued, ...status() };
      },
    );

    app.get(
      '/api/ocr/documents/:id',
      { schema: { params: z.object({ id: z.coerce.number().int().positive() }) } },
      async (req): Promise<OcrDocumentText> => {
        const doc = await ctx.backend(req.access!).getDocument(req.params.id);
        const result = ctx.repos.ocr.result(doc.id);
        const ocrText = result?.status === 'done' ? result.text : null;
        // Saved in Paperless: the text before the OCR is the one kept for undo.
        const inPaperless = Boolean(result?.status === 'done' && result.written_back && !result.reverted_at);
        const originalText = inPaperless ? (result?.previous_text ?? '') : (doc.content ?? '');
        const pages = doc.page_count ?? result?.total_pages ?? null;
        return {
          id: doc.id,
          title: doc.title,
          originalText,
          originalQuality: assessText(originalText, pages, ctx.cfg.ocr.poorBelow),
          ocrText,
          ocrQuality: ocrText !== null ? assessText(ocrText, pages, ctx.cfg.ocr.poorBelow) : null,
          inPaperless,
          ocr: resultInfo(result),
        };
      },
    );

    app.post(
      '/api/ocr/documents/:id/apply',
      {
        schema: {
          description: 'Save the OCR text in Paperless although it did not score better than the existing text; the document is analysed again.',
          params: z.object({ id: z.coerce.number().int().positive() }),
        },
      },
      async (req) => {
        await editable(req.access!, req.params.id);
        await ocr.apply(req.params.id);
        engine.enqueue(req.params.id, { source: 'ocr', force: true });
        return { ok: true };
      },
    );

    app.post(
      '/api/ocr/documents/:id/revert',
      { schema: { params: z.object({ id: z.coerce.number().int().positive() }) } },
      async (req) => {
        await editable(req.access!, req.params.id);
        await ocr.revert(req.params.id);
        return { ok: true };
      },
    );
  };
