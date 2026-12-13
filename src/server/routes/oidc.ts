import { audit } from '../access/context.js';
import { discardSetupCode, setupCodeAccepted, setupCodeRequired } from '../setupCode.js';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Services } from '../http/app.js';
import { HttpProblem } from '../http/helpers.js';
import { isSecureRequest, issueSession, setSessionCookie } from '../auth.js';
import { SECRET_MASK } from '../config/schema.js';
import { logger } from '../logger.js';
import { describeOidcError, discover, OIDC_ID_TOKEN_COOKIE, OidcLoginError, oidcService, oidcUsable, passwordLoginAllowed, safeNext } from '../oidc.js';
import { APP_SIGN_IN_COOKIE, appRedirect, appSignInAllowed, appSignIns, PKCE_CHALLENGE, type AppRequest } from '../appSignIn.js';
import type { AppSignInInfo } from '../../shared/api.js';

const log = logger.child({ module: 'auth' });
const LIMIT = { max: 30, timeWindow: '1 minute' };

export const oidcRoutes =
  ({ ctx }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    const oidc = oidcService(ctx);
    const users = ctx.repos.users;

    /** Errors are shown where the flow started: the login page, the setup wizard (no account yet) or the account settings when linking. */
    const fail = (reply: FastifyReply, message: string, linking = false) =>
      reply.redirect(`${linking ? '/settings?tab=account&' : users.count() === 0 ? '/setup?' : '/login?'}sso_error=${encodeURIComponent(message)}`);

    app.get(
      '/api/auth/oidc/login',
      {
        config: { auth: 'public', rateLimit: LIMIT },
        schema: {
          hide: true,
          querystring: z.object({
            next: z.string().max(2000).optional(),
            link: z.enum(['1']).optional(),
            setupCode: z.string().max(100).optional(),
            // An app signs in (#1117), see appSignIn.ts.
            app: z.enum(['1']).optional(),
            redirect_uri: z.string().max(500).optional(),
            code_challenge: z.string().max(200).optional(),
            code_challenge_method: z.string().max(20).optional(),
            state: z.string().max(500).optional(),
            device_name: z.string().max(200).optional(),
          }),
        },
      },
      async (req, reply) => {
        const linking = req.query.link === '1';
        if (!oidcUsable(ctx.cfg)) return fail(reply, 'Single sign-on is not set up', linking);
        if (req.query.app === '1') {
          const q = req.query;
          const redirectUri = q.redirect_uri ?? '';
          // Only to an address an administrator allowed: the code goes to whatever waits there.
          if (!appSignInAllowed(ctx.cfg, redirectUri)) {
            log.warn(`App sign-in with single sign-on refused: the address "${redirectUri.slice(0, 100)}" is not allowed`);
            return fail(reply, 'This app may not sign in with single sign-on here: an administrator adds its address under Settings → Sign-in');
          }
          if (!q.code_challenge || !PKCE_CHALLENGE.test(q.code_challenge) || (q.code_challenge_method ?? 'S256') !== 'S256' || !q.state) {
            return reply.redirect(appRedirect(redirectUri, { error: 'invalid_request', error_description: 'code_challenge (S256) and state are needed', ...(q.state ? { state: q.state } : {}) }));
          }
          if (users.count() === 0) return fail(reply, 'Set up Paperless-AI in the browser first');
          // eslint-disable-next-line no-control-regex
          const deviceName = (q.device_name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) || 'App';
          try {
            return reply.redirect(
              await oidc.start(req, reply, { next: '/', app: { redirectUri, challenge: q.code_challenge, state: q.state, deviceName } }),
            );
          } catch (err) {
            log.error(`Single sign-on: the provider could not be reached - ${describeOidcError(err)}`);
            return reply.redirect(appRedirect(redirectUri, { error: 'temporarily_unavailable', error_description: 'The sign-in provider could not be reached', state: q.state }));
          }
        }
        let linkUserId: number | undefined;
        if (linking) {
          // Only from the signed-in browser: an API key must never be turned into a sign-in of its user.
          if (req.principal?.kind !== 'user' || req.principal.via !== 'session') return reply.redirect('/login');
          linkUserId = req.principal.userId;
        }
        // The first account of an instance that already holds credentials needs the setup code.
        const firstWithCode = !linking && setupCodeRequired(ctx);
        if (firstWithCode && !setupCodeAccepted(ctx, req.query.setupCode)) {
          return fail(reply, 'Enter the setup code first: it is in the log of Paperless-AI (docker logs) and in data/setup-code', false);
        }
        try {
          const url = await oidc.start(req, reply, { next: safeNext(req.query.next), linkUserId, setupCode: firstWithCode });
          return reply.redirect(url);
        } catch (err) {
          log.error(`Single sign-on: the provider could not be reached – ${describeOidcError(err)}`);
          return fail(reply, 'The sign-in provider could not be reached – see the logs of Paperless-AI', linking);
        }
      },
    );

    app.get('/api/auth/oidc/callback', { config: { auth: 'public', rateLimit: LIMIT }, schema: { hide: true } }, async (req, reply) => {
      let linking = false;
      let appFlow: AppRequest | undefined;
      try {
        if (!oidcUsable(ctx.cfg)) throw new OidcLoginError('Single sign-on is not set up');
        const { identity, flow } = await oidc.finish(req, reply);
        linking = flow.linkUserId !== undefined;
        appFlow = flow.app;
        // Allowed when it started, and still now.
        if (appFlow && !appSignInAllowed(ctx.cfg, appFlow.redirectUri)) throw new OidcLoginError('This app may no longer sign in with single sign-on here');
        if (!oidc.allowed(identity)) {
          log.warn(`Single sign-on refused for "${String(identity.claims.preferred_username ?? identity.subject)}": not in an allowed group`);
          throw new OidcLoginError('Your account is not in a group that may use Paperless-AI');
        }
        const owner = users.byOidc(identity.issuer, identity.subject);

        if (flow.linkUserId !== undefined) {
          // The same signed-in browser has to come back (not a link started elsewhere).
          if (req.principal?.kind !== 'user' || req.principal.via !== 'session' || req.principal.userId !== flow.linkUserId) {
            throw new OidcLoginError('Sign in to Paperless-AI in this browser first, then link single sign-on in Settings → Account');
          }
          const user = users.byId(flow.linkUserId);
          if (!user) throw new OidcLoginError('The account to link no longer exists');
          if (owner && owner.id !== user.id) throw new OidcLoginError(`This sign-in is already linked to the account "${owner.username}"`);
          if (user.oidc_subject && !owner) throw new OidcLoginError('This account is linked with another sign-in – remove that link first');
          users.setOidc(user.id, identity);
          log.info(`Account "${user.username}" linked with single sign-on`);
          return reply.redirect('/settings?tab=account&sso=linked');
        }

        let user = owner;
        const adminByGroups = oidc.adminByGroups(identity);
        if (!user) {
          // The very first account may always be created this way (setup without a password).
          const first = users.count() === 0;
          if (!ctx.cfg.auth.oidc.autoCreate && !first) {
            throw new OidcLoginError('There is no Paperless-AI account for this sign-in – sign in with your password once and link it in Settings → Account');
          }
          if (first && setupCodeRequired(ctx) && !flow.setupCode) throw new OidcLoginError('Enter the setup code first: it is in the log of Paperless-AI and in data/setup-code');
          const name = oidc.username(identity);
          user = users.byId(users.createOidc(name, identity.issuer, identity.subject, first || adminByGroups ? 'admin' : 'member'))!;
          log.info(`Created account "${name}" from single sign-on`);
          if (first) discardSetupCode(ctx);
          audit(ctx, null, 'user.created', `user:${user.id}`, { username: name, via: 'sso', role: user.role });
        } else if (adminByGroups !== null && (user.role === 'admin') !== adminByGroups) {
          // Admin groups decide the role – but the last admin is never demoted.
          if (adminByGroups || users.countAdmins() > 1) {
            users.setRole(user.id, adminByGroups ? 'admin' : 'member');
            audit(ctx, null, 'user.role_changed', `user:${user.id}`, { role: adminByGroups ? 'admin' : 'member', via: 'sso groups' });
            user = users.byId(user.id)!;
          }
        }
        if (user.disabled_at) throw new OidcLoginError('This account is disabled');
        if (ctx.cfg.auth.oidc.syncGroups) {
          ctx.repos.groups.syncOidc(user.id, oidc.groups(identity));
          ctx.repos.libraries.invalidate();
        }
        if (appFlow) {
          // No session in this browser: the user confirms the app first (see appSignIn.ts).
          const id = appSignIns(ctx).awaitConsent(user.id, appFlow);
          reply.setCookie(APP_SIGN_IN_COOKIE, id, { httpOnly: true, sameSite: 'lax', secure: isSecureRequest(req), path: '/api/auth/oidc/app', maxAge: 5 * 60 });
          log.info(`User "${user.username}" signed in with single sign-on for the app "${appFlow.deviceName}" - waiting for the confirmation`);
          return reply.redirect('/app-sign-in');
        }
        setSessionCookie(reply, req, await issueSession(ctx, user), ctx.cfg.security.sessionHours);
        if (identity.idToken) {
          reply.setCookie(OIDC_ID_TOKEN_COOKIE, identity.idToken, {
            httpOnly: true,
            sameSite: 'lax',
            secure: isSecureRequest(req),
            path: '/api/auth',
            maxAge: ctx.cfg.security.sessionHours * 3600,
          });
        }
        log.info(`User "${user.username}" logged in (single sign-on)`);
        return reply.redirect(flow.next);
      } catch (err) {
        if (!(err instanceof OidcLoginError)) log.error(`Single sign-on failed: ${describeOidcError(err)}`);
        const message = err instanceof OidcLoginError ? err.message : 'The sign-in failed - see the logs of Paperless-AI';
        // The app waits for an answer: it gets the reason.
        if (appFlow) return reply.redirect(appRedirect(appFlow.redirectUri, { error: 'access_denied', error_description: message, state: appFlow.state }));
        return fail(reply, message, linking);
      }
    });

    // ---------------------------------------------------------------- confirming the sign-in of an app (#1117)

    /** What the confirmation page shows: the device, the account, where the browser goes back to. */
    app.get('/api/auth/oidc/app', { config: { auth: 'public', rateLimit: LIMIT }, schema: { hide: true } }, async (req): Promise<AppSignInInfo> => {
      const pending = appSignIns(ctx).consent(req.cookies?.[APP_SIGN_IN_COOKIE]);
      const user = pending && users.byId(pending.userId);
      if (!pending || !user) throw new HttpProblem(404, 'This sign-in has expired or was already used - start it again in the app');
      const target = new URL(pending.app.redirectUri);
      return {
        deviceName: pending.app.deviceName,
        username: user.username,
        displayName: user.display_name ?? null,
        target: target.protocol === 'http:' || target.protocol === 'https:' ? target.origin : `${target.protocol}//${target.host}${target.pathname}`,
      };
    });

    app.post(
      '/api/auth/oidc/app',
      { config: { auth: 'public', rateLimit: LIMIT }, schema: { hide: true, body: z.object({ approve: z.boolean() }) } },
      async (req, reply) => {
        const decision = appSignIns(ctx).decide(req.cookies?.[APP_SIGN_IN_COOKIE], req.body.approve);
        reply.clearCookie(APP_SIGN_IN_COOKIE, { path: '/api/auth/oidc/app' });
        if (!decision) throw new HttpProblem(404, 'This sign-in has expired or was already used - start it again in the app');
        const { pending, code } = decision;
        const user = users.byId(pending.userId);
        if (code) {
          log.info(`User "${user?.username ?? pending.userId}" confirmed the sign-in of the app "${pending.app.deviceName}"`);
          return { redirect: appRedirect(pending.app.redirectUri, { code, state: pending.app.state }) };
        }
        log.info(`User "${user?.username ?? pending.userId}" cancelled the sign-in of the app "${pending.app.deviceName}"`);
        return { redirect: appRedirect(pending.app.redirectUri, { error: 'access_denied', error_description: 'The sign-in was cancelled', state: pending.app.state }) };
      },
    );

    app.post('/api/account/sso/unlink', { config: { auth: 'session' } }, async (req) => {
      const p = req.principal!;
      const user = p.kind === 'user' ? users.byId(p.userId) : undefined;
      if (!user) throw new HttpProblem(403, 'This action requires a logged-in user');
      // Without a password (or with the password login switched off) the account could not be used any more.
      if (!user.password_hash || !passwordLoginAllowed(ctx.cfg)) {
        throw new HttpProblem(409, 'This account signs in only with single sign-on – it cannot be unlinked');
      }
      users.setOidc(user.id, null);
      log.info(`Single sign-on unlinked from "${user.username}"`);
      return { ok: true };
    });

    // The redirect URIs exactly as the sign-in will use them (the settings page shows them).
    app.get('/api/settings/oidc-urls', { config: { auth: 'session' } }, async (req) => ({
      callbackUrl: oidc.redirectUri(req),
      postLogoutUrl: new URL('/login', `${oidc.baseUrl(req)}/`).href,
    }));

    app.post(
      '/api/settings/test-oidc',
      {
        config: { auth: 'session', rateLimit: LIMIT },
        schema: {
          description: 'Check the issuer URL: discovery of the OpenID Connect provider.',
          body: z.object({ issuer: z.string().trim().min(1).max(500), clientId: z.string().trim().max(500).default(''), clientSecret: z.string().max(2000).default('') }),
        },
      },
      async (req) => {
        const secret = req.body.clientSecret === SECRET_MASK ? ctx.cfg.auth.oidc.clientSecret : req.body.clientSecret;
        try {
          const config = await discover(req.body.issuer, req.body.clientId || 'paperless-ai', secret);
          const m = config.serverMetadata();
          return {
            ok: true,
            message: `Found ${m.issuer}`,
            issuer: m.issuer,
            endSession: Boolean(m.end_session_endpoint),
            callbackUrl: oidc.redirectUri(req),
          };
        } catch (err) {
          return { ok: false, message: `No OpenID Connect provider found at this address: ${describeOidcError(err)}`, callbackUrl: oidc.redirectUri(req) };
        }
      },
    );
  };
