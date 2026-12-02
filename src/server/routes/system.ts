import path from 'node:path';
import { discardSetupCode, setupCodeRequired } from '../setupCode.js';
import { networkFsWarning } from '../archive/fsinfo.js';
import { watchFolderProblemFor } from '../archive/folder.js';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { AccountInfo, ArchiveInfo, SessionInfo } from '../../shared/api.js';
import type { AppContext } from '../context.js';
import type { Services } from '../http/app.js';
import { badRequest, sendEventStream } from '../http/helpers.js';
import {
  clearSessionCookie,
  hashPassword,
  issueSession,
  issueTwoFactorTicket,
  setSessionCookie,
  validatePassword,
  verifyPassword,
} from '../auth.js';
import { OIDC_ID_TOKEN_COOKIE, oidcService, oidcUsable, passwordLoginAllowed } from '../oidc.js';
import { twoFactorStatus } from '../twoFactor.js';
import { configSchema, type AppConfig, type DeepPartial } from '../config/schema.js';
import { deepMerge } from '../config/store.js';
import { DEFAULT_SYSTEM_PROMPT } from '../config/defaults.js';
import { localEmbeddingsAvailable } from '../rag/localEmbedder.js';
import { request } from '../util/http.js';
import { logBuffer, logger, type LogEntry } from '../logger.js';
import { storedPaperlessToken, testAiConnection, testPaperlessConnection, withoutMaskedSecrets } from './connectionTests.js';
import { avatarUrl } from '../avatars.js';
import { trimEnd } from '../util/trim.js';
import { editableLibraries, type AccessScope } from '../access/scope.js';

const log = logger.child({ module: 'auth' });
let dummy: Promise<string> | null = null;
const dummyHash = () => (dummy ??= hashPassword(`dummy-${Math.random()}`));

export const systemRoutes =
  ({ ctx, rag }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    // ---------------------------------------------------------------- health & session

    app.get('/health', { config: { auth: 'public' }, schema: { hide: true } }, async (_req, reply) => {
      try {
        ctx.db.prepare('SELECT 1').get();
      } catch (err) {
        return reply.code(503).send({ status: 'error', message: err instanceof Error ? err.message : String(err) });
      }
      return { status: ctx.isConfigured() ? 'healthy' : 'not_configured', version: ctx.version };
    });

    app.get('/api/session', { config: { auth: 'public' } }, async (req): Promise<SessionInfo> => {
      const p = req.principal;
      const me = p?.kind === 'user' ? ctx.repos.users.byId(p.userId) : undefined;
      return {
        authenticated: Boolean(p),
        setupRequired: ctx.needsSetup(),
        needsUser: ctx.repos.users.count() === 0,
        setupCode: setupCodeRequired(ctx),
        user:
          p?.kind === 'user'
            ? {
                id: p.userId,
                username: p.username,
                role: p.role,
                displayName: me?.display_name ?? null,
                avatarUrl: avatarUrl(p.userId, ctx.repos.users.avatarSha256(p.userId)),
              }
            : undefined,
        version: ctx.version,
        features: { rag: ctx.cfg.rag.enabled, calendar: ctx.cfg.processing.functions.events },
        archive: archiveInfo(ctx, req.access ?? undefined),
        login: {
          password: passwordLoginAllowed(ctx.cfg),
          sso: oidcUsable(ctx.cfg) ? ctx.cfg.auth.oidc.buttonLabel || 'Sign in with SSO' : null,
        },
      };
    });

    app.post(
      '/api/auth/login',
      {
        config: { auth: 'public', rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: { body: z.object({ username: z.string().min(1).max(200), password: z.string().min(1).max(200) }) },
      },
      async (req, reply) => {
        if (!passwordLoginAllowed(ctx.cfg)) {
          return reply
            .code(403)
            .send({ error: 'Signing in with a password is switched off – use single sign-on', code: 'password_login_disabled' });
        }
        const user = ctx.repos.users.byUsername(req.body.username.trim());
        // Compare against a dummy hash for unknown users (and accounts without a password, which only
        // sign in with single sign-on) so response times do not reveal valid usernames.
        const ok = await verifyPassword(req.body.password, user?.password_hash || (await dummyHash()));
        if (!user || !user.password_hash || !ok) {
          log.warn(`Failed login attempt for "${req.body.username.slice(0, 50)}" from ${req.ip}`);
          return reply.code(401).send({ error: 'Invalid username or password' });
        }
        if (user.disabled_at) {
          log.warn(`Login attempt for the disabled account "${user.username}" from ${req.ip}`);
          return reply.code(403).send({ error: 'This account is disabled', code: 'account_disabled' });
        }
        // Transparently upgrade legacy hashes (cost 15 was very slow) on login.
        if (/^\$2[aby]\$1[5-9]\$/.test(user.password_hash)) {
          ctx.repos.users.updatePassword(user.id, await hashPassword(req.body.password));
          Object.assign(user, ctx.repos.users.byId(user.id));
        }
        // With 2FA the password alone gives no session – only a ticket for the second step.
        if (user.totp_enabled_at) {
          log.info(`Password of "${user.username}" accepted – waiting for the second factor`);
          return { ok: false, twoFactor: true, ticket: await issueTwoFactorTicket(ctx, user) };
        }
        const token = await issueSession(ctx, user);
        setSessionCookie(reply, req, token, ctx.cfg.security.sessionHours);
        log.info(`User "${user.username}" logged in`);
        return { ok: true, user: { id: user.id, username: user.username } };
      },
    );

    app.post('/api/auth/logout', { config: { auth: 'public' } }, async (req, reply) => {
      clearSessionCookie(reply);
      // A single sign-on session also ends at the provider – the browser is sent there next.
      const idToken = req.cookies?.[OIDC_ID_TOKEN_COOKIE];
      reply.clearCookie(OIDC_ID_TOKEN_COOKIE, { path: '/api/auth' });
      const redirect = idToken ? await oidcService(ctx).logoutUrl(req, idToken) : null;
      return { ok: true, redirect };
    });

    // ---------------------------------------------------------------- setup wizard

    const setupBody = z.object({
      username: z.string().trim().min(1).max(100).optional(),
      password: z.string().max(200).optional(),
      config: z.record(z.string(), z.unknown()),
      /** Save even if the AI connection test fails. */
      force: z.boolean().optional(),
    });

    const isUser = (req: FastifyRequest) => req.principal?.kind === 'user';

    app.get('/api/setup/defaults', { config: { auth: 'setup' } }, async () => ({
      config: ctx.config.redacted(),
      locked: ctx.config.lockedPaths,
      defaults: { systemPrompt: DEFAULT_SYSTEM_PROMPT },
      localEmbeddings: await localEmbeddingsAvailable(),
      needsUser: ctx.repos.users.count() === 0,
      archive: {
        defaultStorageDir: path.join(ctx.dataDir, 'library'),
        networkWarning: networkFsWarning(ctx.dataDir),
      },
    }));

    app.post(
      '/api/setup/test-paperless',
      { config: { auth: 'setup' }, schema: { body: z.object({ url: z.string(), token: z.string() }) } },
      async (req) => testPaperlessConnection(req.body.url, storedPaperlessToken(ctx, req.body.url, req.body.token, isUser(req))),
    );

    app.post(
      '/api/setup/test-ai',
      { config: { auth: 'setup' }, schema: { body: z.object({ ai: z.record(z.string(), z.unknown()) }) } },
      async (req) => testAiConnection(ctx, req.body.ai as DeepPartial<AppConfig['ai']>, { trusted: isUser(req) }),
    );

    app.post(
      '/api/setup/models',
      { config: { auth: 'setup' }, schema: { body: z.object({ ai: z.record(z.string(), z.unknown()) }) } },
      async (req) => {
        const res = await testAiConnection(ctx, req.body.ai as DeepPartial<AppConfig['ai']>, {
          modelsOnly: true,
          trusted: isUser(req),
        });
        return { models: (res.details?.models as string[] | undefined) ?? [], error: res.ok ? undefined : res.message };
      },
    );

    app.post('/api/setup', { config: { auth: 'setup' }, schema: { body: setupBody } }, async (req, reply) => {
      if (!ctx.needsSetup()) return reply.code(409).send({ error: 'Setup has already been completed' });
      const needsUser = ctx.repos.users.count() === 0;
      if (needsUser) {
        if (!passwordLoginAllowed(ctx.cfg)) throw badRequest('Sign in with single sign-on first – it creates the first account');
        if (!req.body.username) throw badRequest('A username is required');
        const problem = validatePassword(req.body.password ?? '');
        if (problem) throw badRequest(problem);
      }
      const patch = req.body.config as DeepPartial<AppConfig>;
      // Validate the merged configuration before testing anything.
      const merged = configSchema.parse(deepMerge(structuredClone(ctx.cfg), withoutMaskedSecrets(patch)));
      if (merged.archive.mode === 'builtin' && merged.archive.builtin.consumeDir.trim()) {
        const problem = watchFolderProblemFor(merged.archive.builtin.consumeDir.trim(), ctx.dataDir, merged);
        if (problem) return reply.code(400).send({ error: `Watch folder: ${problem}`, step: 'archive' });
      }

      // The built-in archive needs no connection; companion mode needs a working Paperless-ngx.
      if (merged.archive.mode !== 'builtin') {
        const pl = await testPaperlessConnection(
          merged.paperless.url,
          storedPaperlessToken(ctx, merged.paperless.url, patch.paperless?.token, isUser(req)),
        );
        if (!pl.ok) return reply.code(400).send({ error: pl.message, step: 'paperless' });
      }
      if (!req.body.force) {
        const ai = await testAiConnection(ctx, patch.ai ?? {}, { trusted: isUser(req) });
        if (!ai.ok) return reply.code(400).send({ error: ai.message, step: 'ai', canForce: true });
      }

      // The connection tests and the hashing take a while, and another request may have completed
      // the setup in the meantime. Nothing awaits between this check and the account creation.
      const passwordHash = needsUser ? await hashPassword(req.body.password!) : '';
      if (!ctx.needsSetup() || (needsUser && ctx.repos.users.count() > 0)) {
        return reply.code(409).send({ error: 'Setup has already been completed' });
      }
      ctx.config.update({ ...patch, setupCompleted: true });
      let user = req.principal?.kind === 'user' ? ctx.repos.users.byId(req.principal.userId) : undefined;
      if (needsUser) {
        // The account created by the setup administrates Paperless-AI.
        const id = ctx.repos.users.create(req.body.username!, passwordHash, 'admin');
        user = ctx.repos.users.byId(id);
        log.info(`Created user "${req.body.username}"`);
        discardSetupCode(ctx);
      }
      if (user) setSessionCookie(reply, req, await issueSession(ctx, user), ctx.cfg.security.sessionHours);
      if (ctx.archiveMode() === 'builtin' && user) {
        // The setup account owns the first library (it may have been created before the account existed).
        ctx.archive();
        for (const lib of ctx.repos.libraries.list())
          if (!ctx.repos.libraries.owners(lib.id).length) ctx.repos.libraries.setMember(lib.id, 'user', user.id, 'owner');
        if (typeof req.body.config?.libraryName === 'string' && req.body.config.libraryName.trim()) {
          const first = ctx.repos.libraries.list()[0];
          if (first) ctx.repos.libraries.update(first.id, { name: String(req.body.config.libraryName).trim().slice(0, 100) });
        }
      }
      log.info(`Setup completed (${ctx.archiveMode() === 'builtin' ? 'built-in archive' : 'with Paperless-ngx'})`);
      if (ctx.cfg.rag.enabled) rag.requestSync();
      return { ok: true };
    });

    // ---------------------------------------------------------------- account

    app.get('/api/account', { config: { auth: 'session' } }, async (req): Promise<AccountInfo> => {
      const p = req.principal!;
      const users = ctx.repos.users.list().map((u) => ({ id: u.id, username: u.username, createdAt: u.created_at }));
      const me = p.kind === 'user' ? ctx.repos.users.byId(p.userId) : undefined;
      return {
        user:
          p.kind === 'user' && me
            ? {
                id: me.id,
                username: me.username,
                role: me.role,
                displayName: me.display_name,
                email: me.email,
                avatarUrl: avatarUrl(me.id, ctx.repos.users.avatarSha256(me.id)),
              }
            : null,
        groups: p.kind === 'user' ? ctx.repos.groups.groupsOf(p.userId).map((g) => ({ id: g.id, name: g.name })) : [],
        users,
        twoFactor: p.kind === 'user' ? twoFactorStatus(ctx, p.userId) : null,
        /** Accounts created by single sign-on have no password (and no local two-factor authentication). */
        hasPassword: Boolean(me?.password_hash),
        sso: { available: oidcUsable(ctx.cfg), linked: Boolean(me?.oidc_subject), passwordLogin: passwordLoginAllowed(ctx.cfg) },
        defaultLibraryId: me?.default_library_id ?? null,
      };
    });

    app.post(
      '/api/account/password',
      {
        config: { auth: 'session', rateLimit: { max: 10, timeWindow: '1 minute' } },
        schema: {
          body: z.object({
            currentPassword: z.string(),
            newPassword: z.string(),
            username: z.string().trim().min(1).max(100).optional(),
          }),
        },
      },
      async (req, reply) => {
        const p = req.principal!;
        if (p.kind !== 'user') return reply.code(403).send({ error: 'Not allowed' });
        const user = ctx.repos.users.byId(p.userId);
        if (!user || !(await verifyPassword(req.body.currentPassword, user.password_hash))) {
          return reply.code(400).send({ error: 'The current password is wrong' });
        }
        if (req.body.username && req.body.username !== user.username) {
          if (ctx.repos.users.byUsername(req.body.username)) throw badRequest('This username is already taken');
          ctx.repos.users.rename(user.id, req.body.username);
        }
        if (req.body.newPassword) {
          const problem = validatePassword(req.body.newPassword);
          if (problem) throw badRequest(problem);
          ctx.repos.users.updatePassword(user.id, await hashPassword(req.body.newPassword));
        }
        const fresh = ctx.repos.users.byId(user.id)!;
        setSessionCookie(reply, req, await issueSession(ctx, fresh), ctx.cfg.security.sessionHours);
        log.info(`Account "${fresh.username}" updated`);
        return { ok: true };
      },
    );

    // ---------------------------------------------------------------- logs, usage & diagnostics

    const levels = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
    app.get(
      '/api/logs',
      {
        config: { auth: 'session' },
        schema: {
          querystring: z.object({
            after: z.coerce.number().int().optional(),
            level: z.enum(levels).optional(),
            limit: z.coerce.number().int().min(1).max(2000).default(500),
            search: z.string().max(200).optional(),
          }),
        },
      },
      async (req) => ({ entries: logBuffer.list(req.query) }),
    );

    app.get('/api/logs/stream', { config: { auth: 'session' }, schema: { hide: true } }, async (req, reply) => {
      await sendEventStream<LogEntry>(req, reply, (signal) => {
        const queue: LogEntry[] = [];
        let wake: (() => void) | null = null;
        const onEntry = (e: LogEntry) => {
          queue.push(e);
          wake?.();
        };
        logBuffer.on('entry', onEntry);
        signal.addEventListener('abort', () => {
          logBuffer.off('entry', onEntry);
          wake?.();
        });
        return (async function* () {
          while (!signal.aborted) {
            if (!queue.length) await new Promise<void>((r) => (wake = r));
            wake = null;
            while (queue.length) yield queue.shift()!;
          }
        })();
      });
    });

    app.get('/api/usage', { config: { auth: 'session' } }, async () => ctx.repos.usage.stats());

    // Update check against the GitHub releases (cached, failures are silent).
    let latest: { at: number; version: string | null; url: string | null } | null = null;
    app.get('/api/update-check', { schema: { hide: true } }, async () => {
      if (!latest || Date.now() - latest.at > 6 * 3600_000) {
        try {
          const res = await request<{ tag_name?: string; html_url?: string }>(
            'https://api.github.com/repos/clusterzx/paperless-ai/releases/latest',
            {
              headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'paperless-ai' },
              timeoutMs: 8000,
            },
          );
          latest = { at: Date.now(), version: res?.tag_name?.replace(/^v/, '') ?? null, url: res?.html_url ?? null };
        } catch {
          latest = { at: Date.now(), version: null, url: null };
        }
      }
      return {
        current: ctx.version,
        latest: latest.version,
        url: latest.url,
        updateAvailable: Boolean(latest.version && compareVersions(latest.version, ctx.version) > 0),
      };
    });

    const debugResources = [
      'documents',
      'tags',
      'correspondents',
      'document_types',
      'custom_fields',
      'ui_settings',
      'statistics',
    ] as const;
    app.get(
      '/api/debug/paperless/:resource',
      { config: { auth: 'session' }, schema: { params: z.object({ resource: z.enum(debugResources) }) } },
      async (req) => {
        const r = req.params.resource;
        const query =
          r === 'ui_settings' || r === 'statistics'
            ? undefined
            : { page_size: 25, ...(r === 'documents' ? { truncate_content: true } : {}) };
        // Companion mode only: raw Paperless-ngx API answers for troubleshooting.
        return ctx.paperless().req(`/${r}/`, { query });
      },
    );
  };

/** Compare dotted version strings numerically (1.10.0 > 1.9.3). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/**
 * Archive mode and capabilities for the UI; null while the archive is not configured. With the
 * caller's scope, the list of share links only for those who may change a library.
 */
export function archiveInfo(ctx: AppContext, scope?: AccessScope): ArchiveInfo | null {
  if (!ctx.archiveConfigured()) return null;
  try {
    const backend = ctx.archive();
    // Paperless-ngx (2.10+) keeps deleted documents in its trash: the menu links there.
    const base = trimEnd(ctx.cfg.paperless.publicUrl || ctx.cfg.paperless.url);
    const trashUrl = backend.capabilities.trash === 'external' && base ? `${base}/trash` : null;
    const officeDocuments = backend.kind === 'builtin' ? ctx.cfg.archive.builtin.office.enabled : true;
    const shareLinks = backend.kind === 'builtin' && ctx.cfg.archive.builtin.shareLinks;
    return {
      mode: backend.kind,
      label: backend.label,
      capabilities: backend.capabilities,
      trashUrl,
      officeDocuments,
      shareLinks,
      shareLinkList: backend.kind === 'builtin' && (!scope || editableLibraries(scope)?.length !== 0),
    };
  } catch {
    return null;
  }
}
