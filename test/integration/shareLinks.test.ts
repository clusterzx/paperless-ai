/**
 * Share links: editors create a secret, public address of a document; anyone with it opens the file
 * without an account – until it ends, is revoked, the document goes to the trash or share links are
 * switched off. The same links in the Paperless-ngx compatible API.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, TEST_PASSWORD, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { ShareLinkInfo } from '../../src/shared/api.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const local = () => h.ctx.archive() as LocalBackend;
const pathOf = (l: ShareLinkInfo) => new URL(l.url).pathname;

describe('share links', () => {
  it('opens the document without an account until the link ends or is revoked', async () => {
    h = await createHarness({ archive: 'builtin' });
    const admin = await h.login();
    const lib = local().ensureDefaultLibrary();
    const pdf = makePdf([['Mietvertrag Musterstraße 1']]);
    const id = (
      await local().ingest(SYSTEM_SCOPE, { data: pdf, filename: 'scan_0042.pdf' }, 'api', {
        skipAnalysis: true,
        title: 'Mietvertrag: Wohnung',
      })
    ).documentId!;
    const session = async (name: string, role: 'viewer' | 'editor') => {
      const uid = h.ctx.repos.users.create(name, await hashPassword(`${name} password 1`), 'member');
      h.ctx.repos.libraries.setMember(lib, 'user', uid, role);
      return `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(uid)!)}`;
    };
    const editor = await session('ed', 'editor');
    const viewer = await session('vera', 'viewer');

    const created = await h.inject({
      method: 'POST',
      url: `/api/documents/${id}/share-links`,
      headers: { cookie: editor },
      payload: { expiresInDays: 7 },
    });
    expect(created.statusCode, created.body).toBe(200);
    const link = created.json() as ShareLinkInfo;
    expect(link).toMatchObject({ documentId: id, createdBy: 'ed', fileVersion: 'archive', downloads: 0, expired: false });
    expect(link.url).toMatch(/^http:\/\/[^/]+\/share\/[A-Za-z0-9_-]{43}$/);
    expect(link.expiresAt! - Date.now()).toBeGreaterThan(6.9 * 86_400_000);

    // Anyone with the address: the PDF, named after the title, shown in the browser.
    const open = await h.app.inject({ method: 'GET', url: pathOf(link) });
    expect(open.statusCode).toBe(200);
    expect(open.headers['content-type']).toBe('application/pdf');
    expect(open.headers['content-disposition']).toContain('inline');
    expect(open.headers['content-disposition']).toContain('Mietvertrag Wohnung.pdf');
    expect(open.headers['referrer-policy']).toBe('no-referrer');
    expect(open.headers['cache-control']).toBe('private, no-store');
    expect(open.rawPayload.equals(pdf)).toBe(true);
    // Apps for Paperless-ngx build the address from their server address (…/ngx).
    expect((await h.app.inject({ method: 'GET', url: `/ngx${pathOf(link)}` })).statusCode).toBe(200);
    const listed = (
      await h.inject({ method: 'GET', url: `/api/documents/${id}/share-links`, headers: { cookie: admin } })
    ).json() as ShareLinkInfo[];
    expect(listed).toEqual([expect.objectContaining({ id: link.id, downloads: 2, lastAccessAt: expect.any(Number) })]);

    // Readers neither see nor create links.
    expect(
      (await h.inject({ method: 'GET', url: `/api/documents/${id}/share-links`, headers: { cookie: viewer } })).statusCode,
    ).toBe(403);
    expect(
      (await h.inject({ method: 'POST', url: `/api/documents/${id}/share-links`, headers: { cookie: viewer }, payload: {} }))
        .statusCode,
    ).toBe(403);
    expect(
      (await h.inject({ method: 'DELETE', url: `/api/share-links/${link.id}`, headers: { cookie: viewer } })).statusCode,
    ).toBe(404);
    // A key that may only read.
    const reader = h.ctx.repos.apiKeys.create(h.ctx.repos.users.byUsername('admin')!.id, { name: 'r', scopes: ['read'] }).key;
    expect(
      (
        await h.app.inject({
          method: 'POST',
          url: `/api/documents/${id}/share-links`,
          headers: { 'x-api-key': reader },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
    // The end must lie in the future.
    expect(
      (
        await h.inject({
          method: 'POST',
          url: `/api/documents/${id}/share-links`,
          headers: { cookie: editor },
          payload: { expiresAt: Date.now() - 1000 },
        })
      ).statusCode,
    ).toBe(400);

    // In the trash: not shared; restored: shared again.
    await h.inject({ method: 'DELETE', url: `/api/documents/${id}`, headers: { cookie: admin } });
    expect((await h.app.inject({ method: 'GET', url: pathOf(link) })).statusCode).toBe(404);
    await h.inject({
      method: 'POST',
      url: '/api/documents/bulk',
      headers: { cookie: admin },
      payload: { ids: [id], action: 'restore' },
    });
    expect((await h.app.inject({ method: 'GET', url: pathOf(link) })).statusCode).toBe(200);

    // Ended.
    h.ctx.db.prepare('UPDATE lib_share_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1, link.id);
    const ended = await h.app.inject({ method: 'GET', url: pathOf(link) });
    expect(ended.statusCode).toBe(404);
    expect(ended.headers['content-type']).toContain('text/html');
    expect(ended.body).toContain('This link is not valid');
    expect(ended.body).not.toContain('<script');
    expect(
      (
        (
          await h.inject({ method: 'GET', url: `/api/documents/${id}/share-links`, headers: { cookie: editor } })
        ).json() as ShareLinkInfo[]
      )[0].expired,
    ).toBe(true);

    // Valid until revoked, then revoked.
    const forever = (
      await h.inject({
        method: 'POST',
        url: `/api/documents/${id}/share-links`,
        headers: { cookie: editor },
        payload: { fileVersion: 'original' },
      })
    ).json() as ShareLinkInfo;
    expect(forever.expiresAt).toBeNull();
    expect((await h.app.inject({ method: 'GET', url: pathOf(forever) })).statusCode).toBe(200);
    expect(
      (await h.inject({ method: 'DELETE', url: `/api/share-links/${forever.id}`, headers: { cookie: editor } })).statusCode,
    ).toBe(200);
    expect((await h.app.inject({ method: 'GET', url: pathOf(forever) })).statusCode).toBe(404);

    // Guessing gets nowhere.
    for (const slug of ['x', 'A'.repeat(43), `${'a'.repeat(43)}%00`, '%2e%2e%2fapi'])
      expect((await h.app.inject({ method: 'GET', url: `/share/${slug}` })).statusCode).toBe(404);

    // Recorded in the audit log.
    const log = (await h.inject({ method: 'GET', url: '/api/audit-log?limit=20', headers: { cookie: admin } })).json() as {
      action: string;
      actor: string;
    }[];
    expect(log.filter((e) => e.action.startsWith('document.share')).map((e) => [e.action, e.actor])).toEqual([
      ['document.share_revoked', 'ed'],
      ['document.shared', 'ed'],
      ['document.shared', 'ed'],
    ]);
  });

  it('stops all links when share links are switched off', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const id = (
      await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Zeugnis']]), filename: 'z.pdf' }, 'api', { skipAnalysis: true })
    ).documentId!;
    const link = (
      await h.inject({ method: 'POST', url: `/api/documents/${id}/share-links`, headers: { cookie }, payload: {} })
    ).json() as ShareLinkInfo;
    expect(
      (
        (await h.inject({ method: 'GET', url: '/api/session', headers: { cookie } })).json() as {
          archive: { shareLinks: boolean };
        }
      ).archive.shareLinks,
    ).toBe(true);
    h.ctx.config.update({ archive: { builtin: { shareLinks: false } } });
    expect((await h.app.inject({ method: 'GET', url: pathOf(link) })).statusCode).toBe(404);
    expect(
      (await h.inject({ method: 'POST', url: `/api/documents/${id}/share-links`, headers: { cookie }, payload: {} })).json()
        .error,
    ).toMatch(/switched off/);
    expect(
      (
        (await h.inject({ method: 'GET', url: '/api/session', headers: { cookie } })).json() as {
          archive: { shareLinks: boolean };
        }
      ).archive.shareLinks,
    ).toBe(false);
    h.ctx.config.update({ archive: { builtin: { shareLinks: true } } });
    expect((await h.app.inject({ method: 'GET', url: pathOf(link) })).statusCode).toBe(200);
  });

  it('works in the Paperless-ngx compatible API', async () => {
    h = await createHarness({ archive: 'builtin' });
    await h.login();
    const id = (
      await local().ingest(SYSTEM_SCOPE, { data: makePdf([['Rechnung']]), filename: 'r.pdf' }, 'api', { skipAnalysis: true })
    ).documentId!;
    const token = (
      await h.inject({ method: 'POST', url: '/ngx/api/token/', payload: { username: 'admin', password: TEST_PASSWORD } })
    ).json().token as string;
    const auth = { authorization: `Token ${token}` };
    const expiration = new Date(Date.now() + 86_400_000).toISOString();
    const res = await h.inject({
      method: 'POST',
      url: '/ngx/api/share_links/',
      headers: auth,
      payload: { document: id, expiration, file_version: 'original' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const link = res.json();
    expect(link).toMatchObject({
      document: id,
      file_version: 'original',
      slug: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiration: expect.any(String),
    });
    expect((await h.inject({ method: 'GET', url: `/ngx/api/documents/${id}/share_links/`, headers: auth })).json()).toEqual([
      link,
    ]);
    expect((await h.inject({ method: 'GET', url: `/ngx/api/share_links/?document=${id}`, headers: auth })).json()).toMatchObject({
      count: 1,
      results: [link],
    });
    expect((await h.app.inject({ method: 'GET', url: `/ngx/share/${link.slug}` })).statusCode).toBe(200);
    expect((await h.inject({ method: 'DELETE', url: `/ngx/api/share_links/${link.id}/`, headers: auth })).statusCode).toBe(204);
    expect((await h.inject({ method: 'GET', url: '/ngx/api/share_links/', headers: auth })).json().count).toBe(0);
    expect((await h.app.inject({ method: 'GET', url: `/share/${link.slug}` })).statusCode).toBe(404);
  });
});
