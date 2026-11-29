/**
 * E-mail accounts that sign in with Microsoft or Google (OAuth, XOAUTH2): the sign-in in the browser
 * (PKCE, state bound to a cookie and to the administrator who started it), the tokens kept encrypted,
 * renewed before they end, and a revoked sign-in reported on the account.
 */
import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import type { MailClient } from '../../src/server/archive/mail.js';
import { PROVIDERS } from '../../src/server/archive/mailOAuth.js';
import type { MailAccountInfo, MailOAuthInfo } from '../../src/shared/api.js';

/** The token endpoint of a provider. */
class FakeProvider {
  url = '';
  requests: URLSearchParams[] = [];
  /** code → the PKCE challenge it was issued for */
  codes = new Map<string, string>();
  email = 'scans@example.com';
  private issued = 0;
  private server: http.Server | null = null;

  async start() {
    this.server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const p = new URLSearchParams(body);
        this.requests.push(p);
        const send = (status: number, json: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(json));
        };
        if (p.get('client_id') !== 'app-id' || p.get('client_secret') !== 'app-secret')
          return send(401, { error: 'invalid_client' });
        if (p.get('grant_type') === 'authorization_code') {
          const challenge = this.codes.get(p.get('code') ?? '');
          const verifier = p.get('code_verifier') ?? '';
          if (!challenge || createHash('sha256').update(verifier).digest('base64url') !== challenge)
            return send(400, { error: 'invalid_grant', error_description: 'bad code or verifier' });
          this.codes.delete(p.get('code')!);
          const idToken = ['e30', Buffer.from(JSON.stringify({ email: this.email })).toString('base64url'), 'sig'].join('.');
          return send(200, { access_token: `at-${++this.issued}`, refresh_token: 'rt-1', expires_in: 3600, id_token: idToken });
        }
        if (p.get('grant_type') === 'refresh_token') {
          if (p.get('refresh_token') !== 'rt-1')
            return send(400, { error: 'invalid_grant', error_description: 'AADSTS70008: the refresh token has expired' });
          return send(200, { access_token: `at-${++this.issued}`, expires_in: 3600 });
        }
        send(400, { error: 'unsupported_grant_type' });
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  close() {
    return new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}

let h: Harness;
let cookie: string;
let provider: FakeProvider;
const logins: string[] = [];
const tokens = new Set<string>();
const original = { ...PROVIDERS.microsoft };

const fakeImap = (login: { password?: string; accessToken?: string }): MailClient => ({
  connect: async () => {
    if (!login.accessToken || !tokens.has(login.accessToken)) throw new Error('AUTHENTICATE failed');
    logins.push(login.accessToken);
  },
  mailboxOpen: async () => ({ uidValidity: 1, exists: 0 }),
  search: async () => [],
  fetchOne: async () => false,
  messageFlagsAdd: async () => true,
  messageMove: async () => true,
  messageDelete: async () => true,
  list: async () => [{ path: 'INBOX' }, { path: 'Scans' }],
  logout: async () => undefined,
});

beforeEach(async () => {
  provider = new FakeProvider();
  await provider.start();
  PROVIDERS.microsoft.tokenUrl = () => `${provider.url}/token`;
  PROVIDERS.microsoft.authorizeUrl = () => `${provider.url}/authorize`;
  h = await createHarness({ archive: 'builtin' });
  cookie = await h.login();
  logins.length = 0;
  tokens.clear();
  (h.ctx.archive() as LocalBackend).mail.clientFactory = fakeImap;
});
afterEach(async () => {
  Object.assign(PROVIDERS.microsoft, original);
  await h.close();
  await provider.close();
});

const local = () => h.ctx.archive() as LocalBackend;
const account = async (id: number) =>
  (
    (
      await h.inject({ method: 'GET', url: `/api/libraries/${local().ensureDefaultLibrary()}/intake/mail`, headers: { cookie } })
    ).json() as MailAccountInfo[]
  ).find((a) => a.id === id)!;

/** Start the sign-in as the browser does: the provider's address and the flow cookie. */
async function start(id: number, session = cookie) {
  const res = await h.inject({ method: 'POST', url: `/api/intake/mail/${id}/oauth/start`, headers: { cookie: session } });
  expect(res.statusCode, res.body).toBe(200);
  const url = new URL(res.json().url as string);
  const flow = res.cookies.find((c) => c.name === 'pai_mail_oauth')!;
  expect(flow).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/api/intake/mail' });
  return { url, flowCookie: `pai_mail_oauth=${flow.value}` };
}

describe('e-mail accounts with OAuth', () => {
  it('connects an account at the provider and signs in to IMAP with the access token', async () => {
    const before = (
      await h.inject({ method: 'GET', url: '/api/intake/mail/oauth', headers: { cookie } })
    ).json() as MailOAuthInfo;
    expect(before).toMatchObject({ microsoft: false, google: false });
    expect(before.redirectUri).toMatch(/\/api\/intake\/mail\/oauth\/callback$/);
    h.ctx.config.update({
      archive: { builtin: { mailOAuth: { microsoft: { clientId: 'app-id', clientSecret: 'app-secret' } } } },
    });
    expect(
      ((await h.inject({ method: 'GET', url: '/api/intake/mail/oauth', headers: { cookie } })).json() as MailOAuthInfo).microsoft,
    ).toBe(true);

    // Saved without user name or password: not connected yet.
    const lib = local().ensureDefaultLibrary();
    const created = await h.inject({
      method: 'POST',
      url: `/api/libraries/${lib}/intake/mail`,
      headers: { cookie },
      payload: { name: 'Scans', host: 'outlook.office365.com', auth: 'microsoft' },
    });
    expect(created.statusCode, created.body).toBe(200);
    const a = created.json() as MailAccountInfo;
    expect(a).toMatchObject({ auth: 'microsoft', connected: false, username: '' });
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${a.id}/check`, headers: { cookie } })).json().errors[0],
    ).toMatch(/Not connected/);

    const { url, flowCookie } = await start(a.id);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'app-id',
      response_type: 'code',
      code_challenge_method: 'S256',
      scope: expect.stringContaining('IMAP.AccessAsUser.All'),
      redirect_uri: before.redirectUri,
    });
    // The provider signs the user in and sends the browser back with a code.
    provider.codes.set('code-1', url.searchParams.get('code_challenge')!);
    const back = await h.inject({
      method: 'GET',
      url: `/api/intake/mail/oauth/callback?code=code-1&state=${url.searchParams.get('state')}`,
      headers: { cookie: `${cookie}; ${flowCookie}` },
    });
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe(`/libraries?library=${lib}&tab=mail&mailConnected=1`);

    const connected = await account(a.id);
    expect(connected).toMatchObject({ connected: true, username: 'scans@example.com', lastError: null });
    // Kept encrypted.
    const row = h.ctx.db.prepare('SELECT oauth_enc, password_enc FROM intake_mail_accounts WHERE id = ?').get(a.id) as {
      oauth_enc: string;
      password_enc: string;
    };
    expect(row.oauth_enc).not.toContain('rt-1');
    expect(row.password_enc).toBe('');

    tokens.add('at-1');
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${a.id}/check`, headers: { cookie } })).json().errors,
    ).toEqual([]);
    expect(logins).toEqual(['at-1']);
    // The folders, with the stored sign-in.
    const test = await h.inject({
      method: 'POST',
      url: '/api/intake/mail/test',
      headers: { cookie },
      payload: { host: 'outlook.office365.com', auth: 'microsoft', accountId: a.id },
    });
    expect(test.json()).toEqual({ folders: ['INBOX', 'Scans'] });

    // Shortly before the access token ends, a new one is fetched (the refresh token stays).
    const mail = local().mail;
    const stored = mail.tokens(
      h.ctx.db.prepare('SELECT oauth_enc FROM intake_mail_accounts WHERE id = ?').get(a.id) as { oauth_enc: string },
    )!;
    mail.storeTokens(a.id, { ...stored, expiresAt: Date.now() + 30_000 });
    tokens.add('at-2');
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${a.id}/check`, headers: { cookie } })).json().errors,
    ).toEqual([]);
    expect(logins.at(-1)).toBe('at-2');
    expect(provider.requests.at(-1)!.get('grant_type')).toBe('refresh_token');
    expect(
      mail.tokens(h.ctx.db.prepare('SELECT oauth_enc FROM intake_mail_accounts WHERE id = ?').get(a.id) as { oauth_enc: string }),
    ).toMatchObject({ refreshToken: 'rt-1', accessToken: 'at-2', email: 'scans@example.com' });

    // A revoked sign-in is shown on the account.
    mail.storeTokens(a.id, { ...stored, refreshToken: 'revoked', expiresAt: Date.now() - 1000 });
    await h.inject({ method: 'POST', url: `/api/intake/mail/${a.id}/check`, headers: { cookie } });
    expect((await account(a.id)).lastError).toMatch(/connect the account again.*AADSTS70008/);

    // Another way to sign in drops the tokens; a password account needs its password.
    expect(
      (
        await h.inject({
          method: 'PUT',
          url: `/api/intake/mail/${a.id}`,
          headers: { cookie },
          payload: { name: 'Scans', host: 'imap.example.com', auth: 'password', username: 'u' },
        })
      ).statusCode,
    ).toBe(400);
    const google = await h.inject({
      method: 'PUT',
      url: `/api/intake/mail/${a.id}`,
      headers: { cookie },
      payload: { name: 'Scans', host: 'imap.gmail.com', auth: 'google' },
    });
    expect(google.json()).toMatchObject({ auth: 'google', connected: false });
  });

  it('refuses answers that do not belong to the sign-in', async () => {
    h.ctx.config.update({
      archive: { builtin: { mailOAuth: { microsoft: { clientId: 'app-id', clientSecret: 'app-secret' } } } },
    });
    const lib = local().ensureDefaultLibrary();
    const a = (
      await h.inject({
        method: 'POST',
        url: `/api/libraries/${lib}/intake/mail`,
        headers: { cookie },
        payload: { name: 'Scans', host: 'outlook.office365.com', auth: 'microsoft' },
      })
    ).json() as MailAccountInfo;
    const { url, flowCookie } = await start(a.id);
    const state = url.searchParams.get('state')!;
    provider.codes.set('code-1', url.searchParams.get('code_challenge')!);
    const callback = async (query: string, headers: Record<string, string>) => {
      const res = await h.inject({ method: 'GET', url: `/api/intake/mail/oauth/callback?${query}`, headers });
      expect(res.statusCode).toBe(302);
      return new URL(res.headers.location as string, 'http://x').searchParams.get('mailError');
    };
    // Without the flow cookie (another browser), with a wrong state, cancelled at the provider.
    expect(await callback(`code=code-1&state=${state}`, { cookie })).toMatch(/another browser/);
    expect(await callback(`code=code-1&state=${state.slice(0, -2)}xx`, { cookie: `${cookie}; ${flowCookie}` })).toMatch(
      /does not belong/,
    );
    expect(await callback('error=access_denied', { cookie: `${cookie}; ${flowCookie}` })).toMatch(/cancelled/);
    // Another administrator's session cannot finish it.
    const otherId = h.ctx.repos.users.create('root2', await hashPassword('root2 password 1'), 'admin');
    const other = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(otherId)!)}`;
    expect(await callback(`code=code-1&state=${state}`, { cookie: `${other}; ${flowCookie}` })).toMatch(
      /Sign in to Paperless-AI/,
    );
    // A mailbox another account reads already.
    await h.inject({
      method: 'POST',
      url: `/api/libraries/${lib}/intake/mail`,
      headers: { cookie },
      payload: { name: 'Old', host: 'outlook.office365.com', username: 'scans@example.com', password: 'x' },
    });
    expect(await callback(`code=code-1&state=${state}`, { cookie: `${cookie}; ${flowCookie}` })).toMatch(/connected already/);
    expect((await account(a.id)).connected).toBe(false);
    // Members cannot start a sign-in; nor can API keys.
    const memberId = h.ctx.repos.users.create('mia', await hashPassword('mia password 1'), 'member');
    const member = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(memberId)!)}`;
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${a.id}/oauth/start`, headers: { cookie: member } })).statusCode,
    ).toBe(403);
    const key = h.ctx.repos.apiKeys.create(h.ctx.repos.users.byUsername('admin')!.id, {
      name: 'k',
      scopes: ['admin', 'read', 'write'],
    }).key;
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${a.id}/oauth/start`, headers: { 'x-api-key': key } })).statusCode,
    ).toBe(403);
    // Not set up: no sign-in.
    h.ctx.config.update({ archive: { builtin: { mailOAuth: { microsoft: { clientId: '' } } } } });
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${a.id}/oauth/start`, headers: { cookie } })).json().error,
    ).toMatch(/not set up/);
  });
});
