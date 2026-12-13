/**
 * Single sign-on for native apps (#1117). The app opens the sign-in in the system browser:
 *
 *   GET /api/auth/oidc/login?app=1&redirect_uri=…&code_challenge=…&code_challenge_method=S256&state=…&device_name=…
 *
 * After the provider, the user confirms on a page of Paperless-AI that this app may sign in (so a
 * link sent by someone else cannot sign an app in silently while the provider still knows the
 * browser). The browser then goes back to the app with a one-time code and the app's state, never
 * with the key itself. The app exchanges the code with the verifier of its PKCE challenge at
 * POST /api/auth/token and gets a personal API key, as with the password sign-in.
 *
 * Only addresses an administrator allowed (Settings → Sign-in) take part: the code goes to the app
 * that waits at that address. Both steps live in memory for minutes; a restart in between only
 * means signing in again.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AppConfig } from './config/schema.js';
import type { AppContext } from './context.js';
import { isAppRedirectUri } from './util/appRedirectUri.js';

export { isAppRedirectUri };

/** What the app asked for when it started the sign-in. */
export interface AppRequest {
  /** Where the app waits, one of the allowed addresses. */
  redirectUri: string;
  /** base64url(SHA-256(verifier)). */
  challenge: string;
  /** Given back unchanged, for the app to match the answer to its request. */
  state: string;
  deviceName: string;
}

interface Pending {
  userId: number;
  app: AppRequest;
  expires: number;
}

/** Binds the confirmation page to the browser that signed in. */
export const APP_SIGN_IN_COOKIE = 'paperless_ai_app_sign_in';

/** To confirm on the page after the provider. */
const CONSENT_MS = 5 * 60_000;
/** To exchange the code once the browser went back to the app. */
const CODE_MS = 2 * 60_000;

/** A PKCE code challenge for S256: 43 characters of base64url. */
export const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** A PKCE code verifier (RFC 7636): 43 to 128 unreserved characters. */
export const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

/** Single sign-on for apps is switched on: at least one allowed address. */
export function appSignInAllowed(cfg: AppConfig, redirectUri?: string): boolean {
  const allowed = cfg.auth.oidc.appRedirectUris;
  if (redirectUri === undefined) return allowed.length > 0;
  return allowed.includes(redirectUri) && isAppRedirectUri(redirectUri);
}

/** The address the app waits at, with the answer added to its query. */
export function appRedirect(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.href;
}

const secret = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest();

export class AppSignIns {
  private readonly consents = new Map<string, Pending>();
  /** By the SHA-256 of the code: the code itself is not kept. */
  private readonly codes = new Map<string, Pending>();

  constructor(private readonly now: () => number = Date.now) {}

  private sweep(): void {
    const t = this.now();
    for (const map of [this.consents, this.codes]) for (const [k, p] of map) if (p.expires <= t) map.delete(k);
  }

  /** After the provider: the sign-in waits for the user to confirm it. Returns the id for the browser's cookie. */
  awaitConsent(userId: number, app: AppRequest): string {
    this.sweep();
    const id = secret();
    this.consents.set(id, { userId, app, expires: this.now() + CONSENT_MS });
    return id;
  }

  /** The sign-in the page asks about, while it may still be confirmed. */
  consent(id: string | undefined): Pending | null {
    this.sweep();
    return (id && this.consents.get(id)) || null;
  }

  /** Confirmed or cancelled: used up either way. A confirmation gives the one-time code for the app. */
  decide(id: string | undefined, approve: boolean): { pending: Pending; code: string | null } | null {
    const pending = this.consent(id);
    if (!pending) return null;
    this.consents.delete(id!);
    if (!approve) return { pending, code: null };
    const code = secret();
    this.codes.set(digest(code).toString('hex'), { ...pending, expires: this.now() + CODE_MS });
    return { pending, code };
  }

  /** The app exchanges the code with its verifier: once, also when the verifier is wrong. */
  redeem(code: string, verifier: string): Pending | null {
    this.sweep();
    const key = digest(code).toString('hex');
    const pending = this.codes.get(key);
    if (!pending) return null;
    this.codes.delete(key);
    const expected = Buffer.from(pending.app.challenge);
    const actual = Buffer.from(digest(verifier).toString('base64url'));
    return expected.length === actual.length && timingSafeEqual(expected, actual) ? pending : null;
  }
}

const instances = new WeakMap<AppContext, AppSignIns>();

/** The sign-ins of apps of this instance (shared by the sign-in routes and the token route). */
export function appSignIns(ctx: AppContext): AppSignIns {
  let s = instances.get(ctx);
  if (!s) instances.set(ctx, (s = new AppSignIns()));
  return s;
}
