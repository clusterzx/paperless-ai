import fs from 'node:fs';
import path from 'node:path';
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import multipart from '@fastify/multipart';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { ZodError } from 'zod';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { AppContext } from '../context.js';
import type { WorkflowEngine } from '../workflows/engine.js';
import { NotConfiguredError } from '../context.js';
import type { ProcessingEngine } from '../processing/engine.js';
import type { RagService } from '../rag/service.js';
import type { OcrService } from '../ocr/service.js';
import { resolveAccess } from '../auth.js';
import { PaperlessError } from '../paperless/client.js';
import { ArchiveError } from '../backend/types.js';
import { hasScope, isAdmin } from '../access/scope.js';
import { policyFor } from './policy.js';
import { setupCodeAccepted } from '../setupCode.js';
import { AiError } from '../ai/types.js';
import { logger } from '../logger.js';
import { endEventStreams, HttpProblem } from './helpers.js';
import { systemRoutes } from '../routes/system.js';
import { settingsRoutes } from '../routes/settings.js';
import { processingRoutes } from '../routes/processing.js';
import { documentRoutes } from '../routes/documents.js';
import { ragRoutes } from '../routes/rag.js';
import { ocrRoutes } from '../routes/ocr.js';
import { ocrApiRoutes } from '../routes/ocrApi.js';
import { oidcRoutes } from '../routes/oidc.js';
import { promptRoutes } from '../routes/prompts.js';
import { promptRuleRoutes } from '../routes/promptRules.js';
import { twoFactorRoutes } from '../routes/twoFactor.js';
import { appTokenRoutes } from '../routes/appToken.js';
import { avatarRoutes } from '../routes/avatars.js';
import { pdfEditRoutes } from '../routes/pdfEdit.js';
import { shareLinkRoutes } from '../routes/shareLinks.js';
import { archiveRoutes } from '../routes/archive.js';
import { workflowRoutes } from '../routes/workflows.js';
import { DAV_METHODS, davRoutes } from '../routes/dav.js';
import { ngxRoutes } from '../ngx/routes.js';
import { mcpRoutes } from '../mcp/routes.js';
import { backupRoutes } from '../routes/backup.js';
import { KeyRateLimiter } from './keyRateLimit.js';
import {
  MAX_API_VERSION as NGX_MAX_API_VERSION,
  MIN_API_VERSION as NGX_MIN_API_VERSION,
  NGX_VERSION,
  requestedVersion as ngxRequestedVersion,
} from '../ngx/format.js';
import { migrationRoutes } from '../routes/migration.js';
import { metadataRoutes } from '../routes/metadata.js';
import { accessRoutes } from '../routes/access.js';
import { calendarRoutes } from '../routes/calendar.js';

export interface Services {
  ctx: AppContext;
  engine: ProcessingEngine;
  rag: RagService;
  ocr: OcrService;
  /** The workflow engine (optional for tools that build the app without it). */
  workflows?: WorkflowEngine;
}

/** Who may call a route. */
export type AuthLevel = 'public' | 'user' | 'session' | 'setup';

declare module 'fastify' {
  interface FastifyContextConfig {
    auth?: AuthLevel;
  }
  interface FastifyInstance {
    /** All routes with their auth level (permission matrix test, route listing). */
    registeredRoutes: { method: string; url: string; auth: AuthLevel | undefined }[];
  }
}

export interface AppOptions {
  /** Directory with the built web UI (index.html). */
  staticDir?: string;
}

/**
 * TRUST_PROXY: unset/false = use the socket address (default; X-Forwarded-For could be forged to
 * dodge the login rate limit), a number = trusted proxy hops (recommended behind one reverse proxy:
 * 1), true = trust every hop, otherwise a comma-separated list of proxy addresses/CIDRs.
 */
export function parseTrustProxy(value: string | undefined): FastifyServerOptions['trustProxy'] {
  const v = value?.trim() ?? '';
  if (!v || /^(false|no|0|off)$/i.test(v)) return false;
  if (/^(true|yes|on)$/i.test(v)) return true;
  if (/^\d+$/.test(v)) {
    const hops = Number(v);
    return (_address: string, hop: number) => hop < hops;
  }
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Whether the request is for the setup wizard. A preflight has no route of its own and is matched by its path. */
function isSetupRequest(req: FastifyRequest): boolean {
  if (req.routeOptions.config?.auth === 'setup') return true;
  if (req.method !== 'OPTIONS') return false;
  let pathname = req.url.split('?')[0];
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    // not valid percent-encoding: no route matches it either
  }
  return /^\/api\/setup(\/|$)/.test(pathname);
}

/**
 * A change made with the session cookie, sent by another page than one of this app. The pages of
 * the app send X-Requested-With with every change; a form of another page cannot set a header, and
 * a script of another origin cannot send one with the cookie (CORS never allows credentials here).
 * Browsers that name the sender (Sec-Fetch-Site, on https and localhost) are held to it as well.
 * Requests with a key or a token in a header cannot be forged by another page and are not concerned.
 */
function sentByOtherPage(req: FastifyRequest, url: string): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return false;
  const p = req.principal;
  const withCookie = p?.kind === 'user' && p.via === 'session' && !req.headers.authorization && !req.headers['x-api-key'];
  if (!withCookie) return false;
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return true;
  // The share target of the installed app is a form the system sends (it can only add a document).
  if (url === '/share-target') return false;
  return !req.headers['x-requested-with'];
}

/** Browsers tell with Sec-Fetch-Site who sent a request (only to https:// and localhost addresses). */
/**
 * Signing in (password, second factor, single sign-on, logout) is only for the own page: other
 * sites get no CORS headers here – a page on the internet could otherwise try passwords against an
 * instance in the visitor's home network and read the answers.
 */
function isSignInRequest(req: FastifyRequest): boolean {
  return req.url.split('?')[0].toLowerCase().startsWith('/api/auth/');
}

function isFromOtherSite(req: FastifyRequest): boolean {
  const site = req.headers['sec-fetch-site'];
  return typeof site === 'string' && site !== 'same-origin' && site !== 'none';
}

export async function buildApp(services: Services, opts: AppOptions = {}): Promise<FastifyInstance> {
  const { ctx } = services;
  const app = Fastify({
    loggerInstance: logger.child({ module: 'http' }) as unknown as FastifyBaseLogger,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    bodyLimit: 10 * 1024 * 1024,
    routerOptions: { ignoreTrailingSlash: true },
  });
  // Methods of the WebDAV inbox (routes/dav.ts).
  for (const m of DAV_METHODS) app.addHttpMethod(m, { hasBody: true });
  app.decorate('registeredRoutes', [] as FastifyInstance['registeredRoutes']);
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat())
      app.registeredRoutes.push({ method: String(method), url: r.url, auth: r.config?.auth });
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cookie);
  // Uploads: the size limit of the archive settings is enforced while the file is written.
  await app.register(multipart, { limits: { fileSize: 4096 * 1024 * 1024, files: 100, fields: 50 } });
  await app.register(rateLimit, { global: false });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Paperless-AI API',
        description:
          'REST API of Paperless-AI. Authenticate with the `x-api-key` header (Settings → API key) or a session cookie.',
        version: ctx.version,
      },
      components: { securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' } } },
      security: [{ apiKey: [] }],
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/api-docs' });

  // CORS: any origin may call the API with an API key (browser extension), but
  // credentials (cookies) are never shared cross-origin. The setup wizard takes no API key and is
  // open until the first account exists, so it is only served to its own page: no CORS headers, no
  // preflight, and no request that a browser marks as coming from another site.
  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    if (isSetupRequest(req)) {
      if (req.method === 'OPTIONS' || isFromOtherSite(req)) {
        return reply.code(403).send({ error: 'The setup wizard can only be used from its own page' });
      }
      return;
    }
    if (isSignInRequest(req)) {
      // The provider sends the browser back to the single sign-on callback (a GET from its site).
      if (req.method === 'OPTIONS' || (!['GET', 'HEAD'].includes(req.method) && isFromOtherSite(req))) {
        return reply.code(403).send({ error: 'Signing in is only possible on the page of Paperless-AI' });
      }
      return;
    }
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key, Access-Control-Allow-Private-Network');
    reply.header('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') {
      // WebDAV clients ask what the inbox can do.
      if (req.url.startsWith('/dav/'))
        reply
          .header('DAV', '1, 2')
          .header('MS-Author-Via', 'DAV')
          .header('Allow', `OPTIONS, GET, HEAD, PUT, DELETE, ${DAV_METHODS.join(', ')}`);
      return reply.code(204).send();
    }
  });

  app.decorateRequest('principal', null);
  app.decorateRequest('access', null);
  const keyLimiter = new KeyRateLimiter();
  // Before the body is parsed and validated: unauthenticated or unauthorised callers learn nothing
  // about the input a route expects.
  app.addHook('onRequest', async (req, reply) => {
    if (reply.sent) return;
    // API routes require authentication unless they opt out; static assets and docs are public.
    const url = req.routeOptions.url ?? '';
    let level: AuthLevel =
      req.routeOptions.config?.auth ?? (url.startsWith('/api/') || url.startsWith('/chat/') ? 'user' : 'public');
    const resolved = await resolveAccess(ctx, req);
    req.principal = resolved.principal;
    req.access = resolved.access;
    // The Paperless-ngx compatible API (/ngx/api/): its version headers on every answer (apps read
    // them even from errors) and its error format.
    const ngx = url.startsWith('/ngx');
    if (ngx) {
      reply.header('X-Api-Version', String(NGX_MAX_API_VERSION)).header('X-Version', NGX_VERSION);
      // An API version this server does not speak: 406 before anything else, as Paperless-ngx (apps
      // step down from the newest version they know).
      const v = ngxRequestedVersion(req);
      if (v !== null && (v < NGX_MIN_API_VERSION || v > NGX_MAX_API_VERSION))
        return reply.code(406).send({ detail: 'Invalid version in "Accept" header.' });
    }
    // The OCR API server speaks the error format of Azure Document Intelligence there (its SDK shows the message).
    const azure = url.startsWith('/documentintelligence/');
    const deny = (code: number, error: string, extra: Record<string, unknown> = {}) =>
      reply
        .code(code)
        .send(
          ngx ? { detail: error } : azure ? { error: { code: String(extra.code ?? code), message: error } } : { error, ...extra },
        );
    if (level === 'public') return;
    if (level === 'setup') {
      // Open only on a fresh installation (nobody could log in yet); afterwards a logged-in user is
      // required – never an API key, the setup endpoints contact arbitrary URLs.
      if (ctx.needsSetup() && ctx.repos.users.count() === 0) {
        // Credentials configured before the first account (environment, data/.env): only the one who
        // runs the server – who can read the log – may create the administrator who gets them.
        if (!setupCodeAccepted(ctx, req.headers['x-setup-code'])) {
          return deny(403, 'Enter the setup code: it is in the log of Paperless-AI (docker logs) and in data/setup-code', {
            code: 'setup_code_required',
          });
        }
        return;
      }
      level = 'session';
    }
    if (!req.principal || !req.access) {
      // WebDAV clients (scanners, file managers) ask for the credentials on this header.
      if (url.startsWith('/dav/')) reply.header('WWW-Authenticate', 'Basic realm="Paperless-AI inbox", charset="UTF-8"');
      // MCP clients: a Bearer token (the API key).
      if (url === '/mcp') reply.header('WWW-Authenticate', 'Bearer realm="Paperless-AI MCP"');
      if (ngx) {
        // As Paperless-ngx: no credentials and wrong ones are told apart.
        const detail = req.headers.authorization ? 'Invalid token.' : 'Authentication credentials were not provided.';
        return reply.code(401).header('WWW-Authenticate', 'Token').send({ detail });
      }
      if (azure)
        return deny(401, 'Access denied – the API key of Paperless-AI (with the permission "OCR API") is missing or wrong');
      return deny(401, 'Authentication required');
    }
    // The requests per minute of the API key (when it has a limit).
    if (resolved.key?.rate_limit) {
      const r = keyLimiter.take(resolved.key.id, resolved.key.rate_limit);
      if (!r.ok) {
        reply.header('Retry-After', String(r.retryAfter));
        return deny(
          429,
          `Too many requests for this API key (${resolved.key.rate_limit} per minute) – try again in ${r.retryAfter} s`,
          { code: 'rate_limited' },
        );
      }
    }
    if (level === 'session' && !(req.principal.kind === 'user' && req.principal.via === 'session')) {
      return deny(403, 'This action requires a logged-in user (API keys are not allowed)');
    }
    // Cross-site request forgery: the session cookie also comes along with a form or request that
    // another page sends – SameSite=Lax keeps only other sites out, not other apps on the same host
    // (another port) or another subdomain. Changes with the cookie must come from this app's pages.
    if (sentByOtherPage(req, url)) {
      return deny(403, 'This request came from another page – open Paperless-AI itself to do this', { code: 'cross_site' });
    }
    const policy = policyFor(req.method, url);
    if (policy.admin && !isAdmin(req.access)) return deny(403, 'Only administrators can do this', { code: 'admin_required' });
    if (policy.scope && !hasScope(req.access, policy.scope)) {
      return deny(403, `The API key does not have the "${policy.scope}" scope`, { code: 'scope_missing' });
    }
  });

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof HttpProblem) return reply.code(err.statusCode).send({ error: err.message, details: err.details });
    // Never echo thousands of issues (a large invalid array): the first ones say enough.
    if (err instanceof ZodError) {
      return reply
        .code(400)
        .send({
          error: 'Invalid input',
          details: err.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message.slice(0, 300) })),
        });
    }
    if (err.validation)
      return reply
        .code(400)
        .send({ error: `Invalid request: ${err.message.length > 1000 ? `${err.message.slice(0, 1000)} …` : err.message}` });
    if (err instanceof NotConfiguredError) return reply.code(409).send({ error: err.message, code: 'not_configured' });
    if (err instanceof PaperlessError) {
      // Paperless "not found" is a 404 for our client too; everything else is an upstream problem.
      return reply.code(err.status === 404 ? 404 : 502).send({ error: err.message, code: 'paperless_error' });
    }
    if (err instanceof ArchiveError) return reply.code(err.status).send({ error: err.message, code: err.code });
    if (err instanceof AiError) return reply.code(502).send({ error: err.message, code: 'ai_error' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    logger.error({ err, module: 'http', url: req.url }, 'Unhandled error');
    return reply.code(500).send({ error: 'Internal server error – see the logs for details' });
  });

  // Long-lived event streams (logs, chat) would otherwise keep app.close() waiting forever.
  app.addHook('preClose', async () => endEventStreams(app.server));

  await app.register(systemRoutes(services));
  await app.register(settingsRoutes(services));
  await app.register(processingRoutes(services));
  await app.register(documentRoutes(services));
  await app.register(ragRoutes(services));
  await app.register(ocrRoutes(services));
  await app.register(ocrApiRoutes(services));
  await app.register(oidcRoutes(services));
  await app.register(promptRoutes(services));
  await app.register(promptRuleRoutes(services));
  await app.register(twoFactorRoutes(services));
  await app.register(appTokenRoutes(services));
  await app.register(avatarRoutes(services));
  await app.register(pdfEditRoutes(services));
  await app.register(shareLinkRoutes(services));
  await app.register(calendarRoutes(services));
  await app.register(accessRoutes(services));
  await app.register(metadataRoutes(services));
  await app.register(archiveRoutes(services));
  await app.register(workflowRoutes(services));
  await app.register(davRoutes(services));
  await app.register(migrationRoutes(services));
  await app.register(ngxRoutes(services));
  await app.register(mcpRoutes(services));
  await app.register(backupRoutes(services));

  // Web UI (single page app)
  const UI_CSP =
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'self'; base-uri 'self'; form-action 'self'";
  const staticDir = opts.staticDir;
  const indexFile = staticDir ? path.join(staticDir, 'index.html') : null;
  const hasUi = Boolean(indexFile && fs.existsSync(indexFile));
  if (hasUi && staticDir) {
    await app.register(fastifyStatic, {
      root: staticDir,
      prefix: '/',
      index: false,
      wildcard: false,
      maxAge: '7d',
      immutable: true,
      setHeaders: (res, file) => {
        // Also /index.html itself: the same policy as the pages (no framing by other sites).
        if (file.endsWith('.html')) res.header('Cache-Control', 'no-cache').header('Content-Security-Policy', UI_CSP);
      },
    });
  }
  const indexHtml = hasUi ? fs.readFileSync(indexFile!, 'utf8') : null;
  app.setNotFoundHandler((req, reply) => {
    // Missing build files (e.g. an old tab after an upgrade) must fail as 404, not load index.html.
    const isApi = req.url.startsWith('/api/') || req.url.startsWith('/chat/') || req.url.startsWith('/assets/');
    if (req.method === 'GET' && !isApi && indexHtml) {
      return reply
        .type('text/html; charset=utf-8')
        .header('Cache-Control', 'no-cache')
        .header('Content-Security-Policy', UI_CSP)
        .send(indexHtml);
    }
    if (req.method === 'GET' && !isApi && !indexHtml) {
      return reply.type('text/plain').send('Paperless-AI API is running. The web UI has not been built (run "npm run build").');
    }
    return reply.code(404).send({ error: `Route ${req.method} ${req.url.split('?')[0]} not found` });
  });

  return app;
}
