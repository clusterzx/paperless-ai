import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/server/auth.js';
import { createAdminFromEnv, warnOnFailedConnections } from '../../src/server/firstAccount.js';
import { setupCode, setupCodeRequired } from '../../src/server/setupCode.js';
import { createHarness, makeTempDir, type Harness } from '../helpers/appHarness.js';

const PASSWORD = 'long enough password';
const ADMIN = { PAPERLESS_AI_ADMIN_USERNAME: 'admin', PAPERLESS_AI_ADMIN_PASSWORD: PASSWORD };

/** Archive and AI provider set by environment variables (createAdminFromEnv does not connect to them). */
const COMPANION = {
  PAPERLESS_AI_ARCHIVE: 'paperless',
  PAPERLESS_API_URL: 'http://paperless.invalid:8000',
  PAPERLESS_API_TOKEN: 'token-from-env',
  AI_PROVIDER: 'custom',
  CUSTOM_BASE_URL: 'http://llm.invalid/v1',
  CUSTOM_MODEL: 'test-model',
  CUSTOM_API_KEY: 'sk-env',
};

let h: Harness | null = null;
afterEach(async () => {
  await h?.close();
  h = null;
});

async function start(env: Record<string, string>, opts: { archive?: 'builtin' } = {}): Promise<Harness> {
  h = await createHarness({ configured: false, env, archive: opts.archive });
  return h;
}

async function login(hh: Harness, username: string, password: string) {
  return hh.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } });
}

describe('first account from environment variables', () => {
  it('creates the administrator and completes the setup when archive and AI come from the environment', async () => {
    const hh = await start({ ...COMPANION, ...ADMIN, PAPERLESS_AI_ADMIN_USERNAME: ' admin ' });
    expect(setupCodeRequired(hh.ctx)).toBe(true); // credentials in the env and no account yet
    setupCode(hh.ctx); // written as at the start

    expect(await createAdminFromEnv(hh.ctx, { ...COMPANION, ...ADMIN, PAPERLESS_AI_ADMIN_USERNAME: ' admin ' })).toEqual({
      created: true,
      setupCompleted: true,
    });
    expect(hh.ctx.repos.users.list().map((u) => [u.username, u.role])).toEqual([['admin', 'admin']]);
    expect(hh.ctx.cfg.setupCompleted).toBe(true);
    expect(hh.ctx.isConfigured()).toBe(true);
    expect(hh.ctx.needsSetup()).toBe(false);
    expect(fs.existsSync(path.join(hh.dataDir, 'setup-code'))).toBe(false);

    // The wizard is closed: to strangers entirely, to the administrator as completed.
    const anonymous = await hh.inject({
      method: 'POST',
      url: '/api/setup',
      payload: { username: 'x', password: PASSWORD, config: {} },
    });
    expect(anonymous.statusCode).toBe(401);
    const res = await login(hh, 'admin', PASSWORD);
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const again = await hh.inject({ method: 'POST', url: '/api/setup', headers: { cookie }, payload: { config: {} } });
    expect(again.statusCode).toBe(409);
  });

  it('creates only the account when the archive is not set by the environment; the admin finishes the wizard', async () => {
    const hh = await start({ ...ADMIN });
    expect(await createAdminFromEnv(hh.ctx, { ...ADMIN })).toEqual({ created: true, setupCompleted: false });
    expect(hh.ctx.repos.users.count()).toBe(1);
    expect(hh.ctx.cfg.setupCompleted).toBe(false);
    expect(hh.ctx.needsSetup()).toBe(true);

    const res = await login(hh, 'admin', PASSWORD);
    expect(res.statusCode).toBe(200);
    const cookie = res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    // The wizard with an existing account: no username or password, just the configuration.
    const setup = await hh.inject({
      method: 'POST',
      url: '/api/setup',
      headers: { cookie },
      payload: {
        config: {
          paperless: { url: hh.paperless.url, token: hh.paperless.token },
          ai: { provider: 'custom', custom: { baseUrl: hh.llm.openaiUrl, model: 'test-model', apiKey: 'sk-setup' } },
        },
      },
    });
    expect(setup.statusCode).toBe(200);
    expect(hh.ctx.cfg.setupCompleted).toBe(true);
    expect(hh.ctx.repos.users.count()).toBe(1);
  });

  it('does not complete the setup when the AI provider misses its model', async () => {
    const { CUSTOM_MODEL: _model, ...withoutModel } = COMPANION;
    const hh = await start({ ...withoutModel, ...ADMIN });
    expect(await createAdminFromEnv(hh.ctx, { ...withoutModel, ...ADMIN })).toEqual({ created: true, setupCompleted: false });
    expect(hh.ctx.needsSetup()).toBe(true);
  });

  it('does not complete the setup in companion mode when the Paperless-ngx token is not from the environment', async () => {
    const { PAPERLESS_API_TOKEN: _token, ...withoutToken } = COMPANION;
    const hh = await start({ ...withoutToken, ...ADMIN });
    hh.ctx.config.update({ paperless: { token: 'stored-token' } }); // in config.json, not in the env
    expect(await createAdminFromEnv(hh.ctx, { ...withoutToken, ...ADMIN })).toEqual({ created: true, setupCompleted: false });
  });

  it('gives the administrator the first library of the built-in archive', async () => {
    const env = {
      PAPERLESS_AI_ARCHIVE: 'builtin',
      AI_PROVIDER: 'custom',
      CUSTOM_BASE_URL: 'http://llm.invalid/v1',
      CUSTOM_MODEL: 'm',
      ...ADMIN,
    };
    const hh = await start(env, { archive: 'builtin' });
    expect(await createAdminFromEnv(hh.ctx, env)).toEqual({ created: true, setupCompleted: true });
    const admin = hh.ctx.repos.users.byUsername('admin')!;
    const libs = hh.ctx.repos.libraries.list();
    expect(libs.length).toBeGreaterThan(0);
    for (const lib of libs) expect(hh.ctx.repos.libraries.owners(lib.id)).toEqual([admin.id]);
  });

  it('never changes an existing account', async () => {
    const hh = await start({ ...COMPANION, ...ADMIN });
    hh.ctx.repos.users.create('admin', await hashPassword('the old password'), 'member');
    const before = hh.ctx.repos.users.byUsername('admin')!;
    expect(await createAdminFromEnv(hh.ctx, { ...COMPANION, ...ADMIN })).toEqual({ created: false, setupCompleted: false });
    expect(hh.ctx.repos.users.byUsername('admin')).toEqual(before);
    expect(hh.ctx.repos.users.count()).toBe(1);
    expect(hh.ctx.cfg.setupCompleted).toBe(false);
    expect((await login(hh, 'admin', PASSWORD)).statusCode).toBe(401);
  });

  it('reads the password from a file, without the trailing line break', async () => {
    const dir = makeTempDir();
    const file = path.join(dir, 'pw');
    fs.writeFileSync(file, `${PASSWORD}\n`);
    try {
      const env = { PAPERLESS_AI_ADMIN_USERNAME: 'admin', PAPERLESS_AI_ADMIN_PASSWORD_FILE: file };
      const hh = await start(env);
      expect((await createAdminFromEnv(hh.ctx, env)).created).toBe(true);
      expect((await login(hh, 'admin', PASSWORD)).statusCode).toBe(200);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['a password that the setup would refuse', { PAPERLESS_AI_ADMIN_USERNAME: 'admin', PAPERLESS_AI_ADMIN_PASSWORD: 'short' }],
    ['the password and its file at once', { ...ADMIN, PAPERLESS_AI_ADMIN_PASSWORD_FILE: '/run/secrets/pw' }],
    ['a file that cannot be read', { PAPERLESS_AI_ADMIN_USERNAME: 'admin', PAPERLESS_AI_ADMIN_PASSWORD_FILE: '/nonexistent/pw' }],
    ['a username without a password', { PAPERLESS_AI_ADMIN_USERNAME: 'admin' }],
    ['a password without a username', { PAPERLESS_AI_ADMIN_PASSWORD: PASSWORD }],
    [
      'a username longer than the setup allows',
      { PAPERLESS_AI_ADMIN_USERNAME: 'a'.repeat(101), PAPERLESS_AI_ADMIN_PASSWORD: PASSWORD },
    ],
  ])('creates no account for %s', async (_case, env) => {
    const hh = await start({ ...COMPANION, ...env });
    expect(await createAdminFromEnv(hh.ctx, { ...COMPANION, ...env })).toEqual({ created: false, setupCompleted: false });
    expect(hh.ctx.repos.users.count()).toBe(0);
    expect(hh.ctx.cfg.setupCompleted).toBe(false);
  });

  it('creates no account when sign-in is single sign-on only', async () => {
    const env = {
      ...ADMIN,
      OIDC_ENABLED: 'true',
      OIDC_ISSUER: 'https://idp.invalid',
      OIDC_CLIENT_ID: 'paperless-ai',
      PASSWORD_LOGIN: 'false',
    };
    const hh = await start(env);
    expect(await createAdminFromEnv(hh.ctx, env)).toEqual({ created: false, setupCompleted: false });
    expect(hh.ctx.repos.users.count()).toBe(0);
  });

  it('does nothing without the variables', async () => {
    const hh = await start({ ...COMPANION });
    expect(await createAdminFromEnv(hh.ctx, { ...COMPANION })).toEqual({ created: false, setupCompleted: false });
    expect(hh.ctx.repos.users.count()).toBe(0);
  });
});

describe('connection check after a setup from the environment', () => {
  it('reports nothing when Paperless-ngx and the AI answer', async () => {
    const hh = await createHarness(); // configured with the mocks
    h = hh;
    expect(await warnOnFailedConnections(hh.ctx)).toEqual([]);
  });

  it('names the service that does not answer', async () => {
    const hh = await createHarness();
    h = hh;
    hh.ctx.config.update({ paperless: { url: 'http://127.0.0.1:9' } });
    const warnings = await warnOnFailedConnections(hh.ctx);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Cannot reach Paperless-ngx at http://127.0.0.1:9');
  });
});
