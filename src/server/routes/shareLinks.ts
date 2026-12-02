/**
 * Share links (built-in archive): create, list and revoke them (editors of the library), and the
 * public address /share/<slug> that serves the document to anyone who has it – also under /ngx, where
 * apps for Paperless-ngx build it from their server address.
 */
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ShareLinkInfo, ShareLinkListResponse } from '../../shared/api.js';
import type { Services } from '../http/app.js';
import { badRequest } from '../http/helpers.js';
import { LocalBackend } from '../archive/backend.js';
import type { ShareLinkRow } from '../archive/shareLinks.js';
import { audit } from '../access/context.js';
import { SYSTEM_SCOPE } from '../access/scope.js';
import { notSupported } from '../backend/types.js';
import { oidcService } from '../oidc.js';
import { sendFile } from './documentOps.js';

const id = z.object({ id: z.coerce.number().int().positive() });
const DAY = 86_400_000;

/** The page shown for an address that does not (or no longer) lead to a document. */
const GONE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Link not valid</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f7f9;color:#1f2430}main{max-width:28rem;padding:2rem;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}p{color:#5b6372;margin:0}@media (prefers-color-scheme:dark){body{background:#14161b;color:#e6e8ec}p{color:#9aa2b1}}</style></head>
<body><main><h1>This link is not valid</h1><p>It has ended or was revoked, or the document is no longer shared. Ask the person who sent it for a new one.</p></main></body></html>`;

export const shareLinkRoutes =
  ({ ctx }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    const local = (): LocalBackend => {
      const b = ctx.archive();
      if (!(b instanceof LocalBackend)) throw notSupported('Share links');
      return b;
    };
    /** The public address of a link, as the browser reaches Paperless-AI. */
    const urlOf = (req: FastifyRequest, slug: string) => new URL(`/share/${slug}`, `${oidcService(ctx).baseUrl(req)}/`).href;
    const info = (req: FastifyRequest, r: ShareLinkRow): ShareLinkInfo => ({
      id: r.id,
      documentId: r.document_id,
      url: urlOf(req, r.slug),
      createdAt: r.created_at,
      createdBy: r.creator,
      expiresAt: r.expires_at,
      expired: r.expires_at !== null && r.expires_at <= Date.now(),
      fileVersion: r.file_version,
      downloads: r.downloads,
      lastAccessAt: r.last_access_at,
    });

    app.get(
      '/api/documents/:id/share-links',
      { schema: { description: 'The share links of a document (editors of its library).', params: id } },
      async (req): Promise<ShareLinkInfo[]> =>
        local()
          .shares.list(req.access!, req.params.id)
          .map((r) => info(req, r)),
    );

    app.get(
      '/api/share-links',
      {
        schema: {
          description:
            'The share links of all documents the caller may change (editors of their libraries), newest first. `expired` filters ended or working links; `cursor` is the `nextCursor` of the previous page.',
          querystring: z.object({
            expired: z.stringbool().optional(),
            libraryId: z.coerce.number().int().positive().optional(),
            limit: z.coerce.number().int().min(1).max(250).default(25),
            cursor: z.string().max(20).optional(),
          }),
        },
      },
      async (req): Promise<ShareLinkListResponse> => {
        const page = local().shares.page(req.access!, req.query);
        return {
          count: page.count,
          results: page.results.map((r) => ({ ...info(req, r), documentTitle: r.document_title, libraryId: r.library_id })),
          nextCursor: page.nextCursor,
        };
      },
    );

    app.post(
      '/api/documents/:id/share-links',
      {
        schema: {
          description:
            'A new share link: a public, secret address of the document. Valid until `expiresAt` (ms), for `expiresInDays`, or until revoked.',
          params: id,
          body: z
            .object({
              expiresAt: z.number().int().positive().nullable().optional(),
              expiresInDays: z.number().int().min(1).max(3650).optional(),
              fileVersion: z.enum(['archive', 'original']).default('archive'),
            })
            .prefault({}),
        },
      },
      async (req): Promise<ShareLinkInfo> => {
        const b = local();
        if (req.body.expiresAt != null && req.body.expiresInDays !== undefined)
          throw badRequest('Either expiresAt or expiresInDays');
        const expiresAt =
          req.body.expiresInDays !== undefined ? Date.now() + req.body.expiresInDays * DAY : (req.body.expiresAt ?? null);
        const row = b.shares.create(req.access!, req.params.id, { expiresAt, fileVersion: req.body.fileVersion });
        audit(
          ctx,
          req.access,
          'document.shared',
          `document:${row.document_id}`,
          { link: row.id, expiresAt },
          b.row(row.document_id)?.library_id,
        );
        return info(req, row);
      },
    );

    app.delete(
      '/api/share-links/:id',
      { schema: { description: 'Revoke a share link: its address stops working at once.', params: id } },
      async (req) => {
        const b = local();
        const row = b.shares.remove(req.access!, req.params.id);
        audit(
          ctx,
          req.access,
          'document.share_revoked',
          `document:${row.document_id}`,
          { link: row.id },
          b.row(row.document_id)?.library_id,
        );
        return { ok: true };
      },
    );

    // ---------------------------------------------------------------- the public address

    const serve = async (req: FastifyRequest<{ Params: { slug: string } }>, reply: FastifyReply) => {
      reply.header('Referrer-Policy', 'no-referrer').header('X-Robots-Tag', 'noindex, nofollow');
      const b = ctx.archive();
      const found = b instanceof LocalBackend ? b.shares.resolve(req.params.slug) : null;
      if (!b || !(b instanceof LocalBackend) || !found) {
        return reply
          .code(404)
          .header('Cache-Control', 'no-store')
          .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
          .type('text/html; charset=utf-8')
          .send(GONE);
      }
      const file = await b.download(SYSTEM_SCOPE, found.link.document_id, { original: found.link.file_version === 'original' });
      if (req.method === 'GET' && !req.headers.range) b.shares.opened(found.link.id);
      // The title as the file name, with the extension of the file.
      const doc = b.row(found.link.document_id)!;
      const ext = /\.[A-Za-z0-9]{1,8}$/.exec(file.filename ?? '')?.[0] ?? '';
      const title = [...(doc.title ?? '')]
        .map((c) => (c < ' ' || '\\/:*?"<>|'.includes(c) ? ' ' : c))
        .join('')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 150);
      const name = title ? `${title}${ext}` : (file.filename ?? `document-${doc.id}`);
      return sendFile(req, reply, file.data, file.contentType, name, true, 'private, no-store');
    };
    const publicRoute = {
      config: { auth: 'public' as const, rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: { hide: true, params: z.object({ slug: z.string().max(200) }) },
    };
    app.get('/share/:slug', publicRoute, serve);
    app.get('/ngx/share/:slug', publicRoute, serve);
  };
