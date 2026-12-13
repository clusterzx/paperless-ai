import { VERSION } from '../../src/server/context.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE, hashPassword, issueSession } from '../../src/server/auth.js';
import { parseTrustProxy } from '../../src/server/http/app.js';
import { createHarness, TEST_PASSWORD, TEST_USER, type Harness } from '../helpers/appHarness.js';

let h: Harness;
let cookie: string;
beforeAll(async () => {
  h = await createHarness();
  h.paperless.addDocument({ id: 1, title: 'Doc' });
  cookie = await h.login();
});
afterAll(() => h.close());

describe('authentication', () => {
  it('rejects API requests without credentials', async () => {
    for (const url of ['/api/dashboard', '/api/processing/status', '/api/history', '/api/rag/status', '/api/usage']) {
      const res = await h.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
      expect(res.json()).toEqual({ error: 'Authentication required' });
    }
    expect((await h.inject({ method: 'POST', url: '/api/webhook/document', payload: { document_id: 1 } })).statusCode).toBe(401);
    expect((await h.inject({ method: 'GET', url: '/chat/init/1' })).statusCode).toBe(401);
  });

  it('accepts the API key in the x-api-key header and as Bearer token', async () => {
    const viaHeader = await h.inject({ method: 'GET', url: '/api/dashboard', headers: h.apiKeyHeaders() });
    expect(viaHeader.statusCode).toBe(200);
    expect(viaHeader.json()).toMatchObject({
      version: VERSION,
      paperless: { connected: true, documents: 1 },
      ai: { provider: 'custom', model: 'test-model' },
    });
    const viaBearer = await h.inject({
      method: 'GET',
      url: '/api/dashboard',
      headers: { authorization: `Bearer ${h.ctx.cfg.security.apiKey}` },
    });
    expect(viaBearer.statusCode).toBe(200);
    const wrong = await h.inject({ method: 'GET', url: '/api/dashboard', headers: { 'x-api-key': 'wrong' } });
    expect(wrong.statusCode).toBe(401);
  });

  it('accepts the session cookie and a session token as Bearer', async () => {
    expect((await h.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie } })).statusCode).toBe(200);
    const token = cookie.split('=')[1];
    expect(
      (await h.inject({ method: 'GET', url: '/api/dashboard', headers: { authorization: `Bearer ${token}` } })).statusCode,
    ).toBe(200);
    const forged = `${SESSION_COOKIE}=${token.slice(0, -4)}abcd`;
    expect((await h.inject({ method: 'GET', url: '/api/dashboard', headers: { cookie: forged } })).statusCode).toBe(401);
  });

  it('session-only endpoints reject the API key', async () => {
    for (const [method, url] of [
      ['GET', '/api/settings'],
      ['GET', '/api/settings/api-key'],
      ['POST', '/api/settings/api-key/regenerate'],
      ['POST', '/api/key-regenerate'],
      ['GET', '/api/account'],
      // diagnostics contain document titles, URLs and failed logins
      ['GET', '/api/logs'],
      ['GET', '/api/logs/stream'],
      ['GET', '/api/usage'],
    ] as const) {
      const res = await h.inject({ method, url, headers: h.apiKeyHeaders() });
      expect(res.statusCode, url).toBe(403);
      expect(res.json().error).toMatch(/logged-in user/);
    }
    const ok = await h.inject({ method: 'GET', url: '/api/settings/api-key', headers: { cookie } });
    expect(ok.json()).toEqual({ apiKey: h.ctx.cfg.security.apiKey });
  });

  it('reports the session state', async () => {
    const anon = await h.inject({ method: 'GET', url: '/api/session' });
    expect(anon.json()).toMatchObject({ authenticated: false, setupRequired: false });
    const user = await h.inject({ method: 'GET', url: '/api/session', headers: { cookie } });
    expect(user.json()).toMatchObject({
      authenticated: true,
      user: { username: TEST_USER, displayName: null },
      features: { rag: true },
    });
    const me = h.ctx.repos.users.byUsername(TEST_USER)!;
    h.ctx.repos.users.setProfile(me.id, { displayName: 'Jane Doe' });
    const named = await h.inject({ method: 'GET', url: '/api/session', headers: { cookie } });
    expect(named.json().user).toMatchObject({ username: TEST_USER, displayName: 'Jane Doe' });
    h.ctx.repos.users.setProfile(me.id, { displayName: null });
    const key = await h.inject({ method: 'GET', url: '/api/session', headers: h.apiKeyHeaders() });
    expect(key.json()).toMatchObject({ authenticated: true });
    expect(key.json().user).toBeUndefined();
  });

  it('lets every user set their own display name and e-mail (session only)', async () => {
    const memberId = h.ctx.repos.users.create('mia', await hashPassword('mia password 1'), 'member');
    const member = await h.login('mia', 'mia password 1');
    const set = await h.inject({
      method: 'PATCH',
      url: '/api/account/profile',
      headers: { cookie: member },
      payload: { displayName: '  Mia Muster ', email: 'mia@example.com' },
    });
    expect(set.statusCode, set.body).toBe(200);
    expect((await h.inject({ method: 'GET', url: '/api/session', headers: { cookie: member } })).json().user).toMatchObject({
      username: 'mia',
      displayName: 'Mia Muster',
    });
    expect((await h.inject({ method: 'GET', url: '/api/account', headers: { cookie: member } })).json().user).toMatchObject({
      displayName: 'Mia Muster',
      email: 'mia@example.com',
    });
    // Only the fields sent change; an empty one means none.
    await h.inject({ method: 'PATCH', url: '/api/account/profile', headers: { cookie: member }, payload: { displayName: '' } });
    expect(h.ctx.repos.users.byId(memberId)).toMatchObject({ display_name: null, email: 'mia@example.com' });
    // Not with an API key.
    expect(
      (
        await h.inject({
          method: 'PATCH',
          url: '/api/account/profile',
          headers: h.apiKeyHeaders(),
          payload: { displayName: 'x' },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('keeps the style of the interface with the account (#1116)', async () => {
    const mia = await h.login('mia', 'mia password 1');
    const admin = await h.login();
    const session = async (cookie: string) => (await h.inject({ method: 'GET', url: '/api/session', headers: { cookie } })).json().user;
    expect((await session(mia)).contrast).toBeNull(); // as the system asks
    const set = await h.inject({ method: 'PATCH', url: '/api/account/profile', headers: { cookie: mia }, payload: { contrast: 'high' } });
    expect(set.statusCode, set.body).toBe(200);
    expect((await session(mia)).contrast).toBe('high');
    // Only for this account, and other fields stay.
    expect((await session(admin)).contrast).toBeNull();
    expect((await session(mia)).displayName).toBeNull();
    expect((await h.inject({ method: 'PATCH', url: '/api/account/profile', headers: { cookie: mia }, payload: { contrast: 'neon' } })).statusCode).toBe(400);
    await h.inject({ method: 'PATCH', url: '/api/account/profile', headers: { cookie: mia }, payload: { contrast: null } });
    expect((await session(mia)).contrast).toBeNull();
  });

  it('rejects wrong credentials', async () => {
    const wrongPw = await h.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: TEST_USER, password: 'nope nope nope' },
    });
    expect(wrongPw.statusCode).toBe(401);
    expect(wrongPw.cookies).toHaveLength(0);
    const unknown = await h.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'ghost', password: 'whatever123' },
    });
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual(wrongPw.json());
    const caseInsensitive = await h.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: TEST_USER.toUpperCase(), password: TEST_PASSWORD },
    });
    expect(caseInsensitive.statusCode).toBe(200);
  });

  it('marks the cookie Secure behind a reverse proxy that ends TLS (also without TRUST_PROXY)', async () => {
    const login = (headers: Record<string, string> = {}) =>
      h.inject({ method: 'POST', url: '/api/auth/login', headers, payload: { username: TEST_USER, password: TEST_PASSWORD } });
    const plain = (await login()).cookies.find((c) => c.name === SESSION_COOKIE);
    expect(plain?.secure).toBeFalsy();
    const proxied = (await login({ 'x-forwarded-proto': 'https' })).cookies.find((c) => c.name === SESSION_COOKIE);
    expect(proxied?.secure).toBe(true);
  });

  it('logout clears the cookie', async () => {
    const res = await h.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    const cleared = res.cookies.find((c) => c.name === SESSION_COOKIE);
    expect(cleared?.value).toBe('');
  });

  it('changing the password invalidates existing sessions', async () => {
    const second = await h.login('other', 'password-one');
    expect((await h.inject({ method: 'GET', url: '/api/account', headers: { cookie: second } })).statusCode).toBe(200);
    const change = await h.inject({
      method: 'POST',
      url: '/api/account/password',
      headers: { cookie: second },
      payload: { currentPassword: 'password-one', newPassword: 'password-two' },
    });
    expect(change.statusCode).toBe(200);
    const fresh = change.cookies.find((c) => c.name === SESSION_COOKIE)!;
    expect((await h.inject({ method: 'GET', url: '/api/account', headers: { cookie: second } })).statusCode).toBe(401);
    expect(
      (await h.inject({ method: 'GET', url: '/api/account', headers: { cookie: `${SESSION_COOKIE}=${fresh.value}` } }))
        .statusCode,
    ).toBe(200);
    const wrongCurrent = await h.inject({
      method: 'POST',
      url: '/api/account/password',
      headers: { cookie: `${SESSION_COOKIE}=${fresh.value}` },
      payload: { currentPassword: 'password-one', newPassword: 'password-three' },
    });
    expect(wrongCurrent.statusCode).toBe(400);
  });

  it('sessions of deleted users are rejected', async () => {
    const id = h.ctx.repos.users.create('temp', 'x', 'admin');
    const token = await issueSession(h.ctx, h.ctx.repos.users.byId(id)!);
    expect(
      (await h.inject({ method: 'GET', url: '/api/usage', headers: { cookie: `${SESSION_COOKIE}=${token}` } })).statusCode,
    ).toBe(200);
    h.ctx.repos.users.delete(id);
    expect(
      (await h.inject({ method: 'GET', url: '/api/usage', headers: { cookie: `${SESSION_COOKIE}=${token}` } })).statusCode,
    ).toBe(401);
  });
});

describe('public routes and HTTP basics', () => {
  it('health check', async () => {
    const res = await h.inject({ method: 'GET', url: '/health' });
    expect(res.json()).toEqual({ status: 'healthy', version: VERSION });
  });

  it('sets CORS headers and answers preflight requests', async () => {
    const res = await h.inject({ method: 'OPTIONS', url: '/api/dashboard', headers: { origin: 'chrome-extension://abc' } });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(String(res.headers['access-control-allow-headers'])).toContain('x-api-key');
    const get = await h.inject({ method: 'GET', url: '/health' });
    expect(get.headers['x-content-type-options']).toBe('nosniff');
  });

  it('returns JSON 404 for unknown API routes', async () => {
    const res = await h.inject({ method: 'GET', url: '/api/does-not-exist', headers: h.apiKeyHeaders() });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toContain('/api/does-not-exist');
  });

  it('answers missing build files with 404 instead of the web UI', async () => {
    const res = await h.inject({ method: 'GET', url: '/assets/index-old.js' });
    expect(res.statusCode).toBe(404);
  });

  it('does not leak internal error messages', async () => {
    const spy = vi.spyOn(h.ctx.repos.usage, 'stats').mockImplementation(() => {
      throw new Error('SQLITE_CORRUPT: /app/data/paperless-ai.db');
    });
    try {
      const res = await h.inject({ method: 'GET', url: '/api/usage', headers: { cookie } });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('SQLITE');
      expect(res.json().error).toMatch(/Internal server error/);
    } finally {
      spy.mockRestore();
    }
  });

  it('ends open event streams when the server shuts down', async () => {
    const other = await createHarness();
    const otherCookie = await other.login();
    const address = await other.app.listen({ port: 0, host: '127.0.0.1' });
    const res = await fetch(`${address}/api/logs/stream`, { headers: { cookie: otherCookie } });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const started = Date.now();
    await other.close();
    expect(Date.now() - started).toBeLessThan(3000);
    // the client sees the end of the stream
    await res.body?.cancel().catch(() => undefined);
  });

  it('cannot dodge the login rate limit with a forged X-Forwarded-For header', async () => {
    const other = await createHarness();
    try {
      const codes: number[] = [];
      for (let i = 0; i < 12; i++) {
        const res = await other.inject({
          method: 'POST',
          url: '/api/auth/login',
          headers: { 'x-forwarded-for': `10.0.0.${i}` },
          payload: { username: 'nobody', password: 'wrong password' },
        });
        codes.push(res.statusCode);
      }
      expect(codes.at(-1)).toBe(429);
    } finally {
      await other.close();
    }
  });

  it('only trusts proxy headers when configured', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    const oneHop = parseTrustProxy('1') as (address: string, hop: number) => boolean;
    expect([oneHop('10.0.0.1', 0), oneHop('10.0.0.2', 1)]).toEqual([true, false]);
    expect(parseTrustProxy('10.0.0.1, 172.16.0.0/12')).toEqual(['10.0.0.1', '172.16.0.0/12']);
  });

  it('validates request bodies', async () => {
    const res = await h.inject({
      method: 'POST',
      url: '/api/processing/documents',
      headers: h.apiKeyHeaders(),
      payload: { ids: [] },
    });
    expect(res.statusCode).toBe(400);
  });
});
