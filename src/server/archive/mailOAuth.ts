/**
 * OAuth for mailboxes (IMAP with XOAUTH2): Microsoft 365 / Outlook.com and Google. Outlook.com and
 * Exchange Online no longer take passwords over IMAP; Gmail takes them only as app passwords.
 *
 * The instance has an app registration per provider (Settings → Archive & connection → E-mail sign-in). An
 * account is connected in the browser (authorization code flow with PKCE); the refresh token is kept
 * encrypted and gives a fresh access token whenever the old one is about to expire.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AppConfig } from '../config/schema.js';
import { HttpError, request } from '../util/http.js';

export type OAuthProvider = 'microsoft' | 'google';
export const OAUTH_PROVIDERS = ['microsoft', 'google'] as const;

interface ProviderInfo {
  label: string;
  authorizeUrl: (tenant: string) => string;
  tokenUrl: (tenant: string) => string;
  scope: string;
  /** IMAP server of the mailboxes. */
  host: string;
  extra?: Record<string, string>;
}

/** The endpoints (exported so tests can point them at a fake provider). */
export const PROVIDERS: Record<OAuthProvider, ProviderInfo> = {
  microsoft: {
    label: 'Microsoft',
    authorizeUrl: (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant || 'common')}/oauth2/v2.0/authorize`,
    tokenUrl: (tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant || 'common')}/oauth2/v2.0/token`,
    scope: 'https://outlook.office.com/IMAP.AccessAsUser.All offline_access openid email',
    host: 'outlook.office365.com',
  },
  google: {
    label: 'Google',
    authorizeUrl: () => 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: () => 'https://oauth2.googleapis.com/token',
    scope: 'https://mail.google.com/ openid email',
    host: 'imap.gmail.com',
    // A refresh token every time (Google gives one only with consent).
    extra: { access_type: 'offline', prompt: 'consent' },
  },
};

export interface OAuthTokens {
  refreshToken: string;
  accessToken: string;
  /** ms since 1970 */
  expiresAt: number;
  /** The mailbox (e-mail address of the account that signed in). */
  email: string | null;
}

function app(cfg: AppConfig, provider: OAuthProvider): { clientId: string; clientSecret: string; tenant: string } {
  const c = cfg.archive.builtin.mailOAuth[provider];
  return {
    clientId: c.clientId.trim(),
    clientSecret: c.clientSecret.trim(),
    tenant: 'tenant' in c ? c.tenant.trim() || 'common' : '',
  };
}

export function oauthConfigured(cfg: AppConfig, provider: OAuthProvider): boolean {
  return Boolean(app(cfg, provider).clientId);
}

/** PKCE: the verifier (kept in the flow cookie) and its challenge (sent to the provider). */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function authorizeUrl(
  cfg: AppConfig,
  provider: OAuthProvider,
  p: { redirectUri: string; state: string; challenge: string; loginHint?: string },
): string {
  const a = app(cfg, provider);
  const info = PROVIDERS[provider];
  const url = new URL(info.authorizeUrl(a.tenant));
  const params: Record<string, string> = {
    client_id: a.clientId,
    response_type: 'code',
    redirect_uri: p.redirectUri,
    scope: info.scope,
    state: p.state,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    ...(info.extra ?? {}),
    ...(p.loginHint ? { login_hint: p.loginHint } : {}),
  };
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}

/** The claims of an ID token – read, not verified: it comes straight from the token endpoint over TLS. */
function emailOf(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try {
    const claims = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
      email?: unknown;
      preferred_username?: unknown;
      upn?: unknown;
    };
    for (const v of [claims.email, claims.preferred_username, claims.upn]) if (typeof v === 'string' && v.includes('@')) return v;
  } catch {
    // no claims
  }
  return null;
}

export class OAuthError extends Error {
  constructor(
    message: string,
    /** The refresh token is no longer valid: the account must sign in again. */
    readonly signInAgain = false,
  ) {
    super(message);
  }
}

async function tokenRequest(
  cfg: AppConfig,
  provider: OAuthProvider,
  body: Record<string, string>,
  previousRefresh?: string,
): Promise<OAuthTokens> {
  const a = app(cfg, provider);
  if (!a.clientId)
    throw new OAuthError(`Sign-in with ${PROVIDERS[provider].label} is not set up (Settings → Archive & connection → E-mail sign-in)`);
  const form = new URLSearchParams({
    client_id: a.clientId,
    ...(a.clientSecret ? { client_secret: a.clientSecret } : {}),
    ...body,
  });
  type TokenResponse = {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    id_token?: string;
    error?: string;
    error_description?: string;
  };
  let json: TokenResponse;
  try {
    json =
      (await request<TokenResponse>(PROVIDERS[provider].tokenUrl(a.tenant), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: form.toString(),
        timeoutMs: 20_000,
      })) ?? {};
  } catch (err) {
    if (!(err instanceof HttpError)) throw err;
    const body = (err.body && typeof err.body === 'object' ? err.body : {}) as TokenResponse;
    const reason = body.error_description || body.error || (err.status ? `HTTP ${err.status}` : err.message);
    throw new OAuthError(`${PROVIDERS[provider].label}: ${String(reason).slice(0, 300)}`, body.error === 'invalid_grant');
  }
  if (!json.access_token) throw new OAuthError(`${PROVIDERS[provider].label}: no access token in the answer`);
  const refreshToken = json.refresh_token || previousRefresh;
  if (!refreshToken)
    throw new OAuthError(
      `${PROVIDERS[provider].label} gave no refresh token – remove the app's access in your account and connect again`,
    );
  return {
    refreshToken,
    accessToken: json.access_token,
    expiresAt: Date.now() + Math.max(0, Number(json.expires_in ?? 3600)) * 1000,
    email: emailOf(json.id_token),
  };
}

export function exchangeCode(
  cfg: AppConfig,
  provider: OAuthProvider,
  p: { code: string; verifier: string; redirectUri: string },
): Promise<OAuthTokens> {
  return tokenRequest(cfg, provider, {
    grant_type: 'authorization_code',
    code: p.code,
    code_verifier: p.verifier,
    redirect_uri: p.redirectUri,
  });
}

export function refreshTokens(cfg: AppConfig, provider: OAuthProvider, refreshToken: string): Promise<OAuthTokens> {
  return tokenRequest(
    cfg,
    provider,
    {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      ...(provider === 'microsoft' ? { scope: PROVIDERS.microsoft.scope } : {}),
    },
    refreshToken,
  );
}
