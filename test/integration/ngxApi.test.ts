/**
 * The Paperless-ngx compatible API (/ngx/api/) of the built-in archive: what the mobile apps made
 * for Paperless-ngx (Swift Paperless, Paperless Mobile, Paperless Native …) call, in the shapes they
 * decode – and our own Paperless-ngx client (the companion mode) working against it over HTTP.
 */
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { PaperlessClient } from '../../src/server/paperless/client.js';
import { PaperlessBackend } from '../../src/server/backend/paperless.js';
import { MetadataCache } from '../../src/server/backend/metadata.js';
import { newTotpSecret, timeStep, totpCode } from '../../src/server/totp.js';
import { documentDateOf, filterFromQuery, intakeIdOf, taskIdOf, takeDateRanges } from '../../src/server/ngx/format.js';

let h: Harness;
let token: string;
const PASSWORD = 'correct horse battery';

beforeEach(async () => {
  h = await createHarness({ archive: 'builtin' });
  await h.login();
  const res = await h.inject({ method: 'POST', url: '/ngx/api/token/', payload: { username: 'admin', password: PASSWORD } });
  expect(res.statusCode, res.body).toBe(200);
  token = res.json().token;
});
afterEach(() => h.close());

const local = () => h.ctx.archive() as LocalBackend;
const auth = (extra: Record<string, string> = {}) => ({ authorization: `Token ${token}`, accept: 'application/json; version=9', ...extra });
const get = (url: string, headers: Record<string, string> = auth()) => h.inject({ method: 'GET', url, headers });

async function addDocument(title: string, text: string, hints: { tags?: string[]; correspondent?: string; created?: string } = {}) {
  // Long enough to count as a good text layer (short ones are read again by the test OCR).
  const lines = [text, 'Sehr geehrte Damen und Herren, anbei erhalten Sie die Unterlagen zu Ihrem Vorgang.', 'Mit freundlichen Grüßen, Ihre Verwaltung'];
  const res = await local().ingest(SYSTEM_SCOPE, { data: makePdf([lines]), filename: `${title}.pdf` }, 'upload', { title, skipAnalysis: true, ...hints });
  expect(res.status).toBe('stored');
  return res.documentId!;
}

async function addCustomField(name: string, data_type: string, extra_data: Record<string, unknown> = {}) {
  const res = await h.inject({ method: 'POST', url: '/ngx/api/custom_fields/', headers: auth(), payload: { name, data_type, extra_data } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: number; extra_data: { select_options: { id: string; label: string }[] } };
}

async function setFields(id: number, custom_fields: { field: number; value: unknown }[]) {
  const res = await h.inject({ method: 'PATCH', url: `/ngx/api/documents/${id}/`, headers: auth(), payload: { custom_fields } });
  expect(res.statusCode, res.body).toBe(200);
}

describe('signing in like the apps', () => {
  it('answers the server checks of the apps', async () => {
    // Swift Paperless: GET of the token endpoint, versions from 10 down – 406, then 405.
    const v10 = await h.inject({ method: 'GET', url: '/ngx/api/token/', headers: { accept: 'application/json; version=10' } });
    expect(v10.statusCode).toBe(406);
    const v9 = await h.inject({ method: 'GET', url: '/ngx/api/token/', headers: { accept: 'application/json; version=9' } });
    expect(v9.statusCode).toBe(405);
    expect(v9.headers['x-api-version']).toBe('9');
    expect(v9.headers['x-version']).toMatch(/^\d+\.\d+\.\d+$/);
    // Paperless Mobile: HEAD /api/schema/ without signing in, then HEAD /api/profile/ with the token.
    expect((await h.inject({ method: 'HEAD', url: '/ngx/api/schema/' })).statusCode).toBe(200);
    const profile = await h.inject({ method: 'HEAD', url: '/ngx/api/profile/', headers: { authorization: `Token ${token}` } });
    expect(profile.statusCode).toBe(200);
    expect(Number(profile.headers['x-api-version'])).toBeGreaterThanOrEqual(9);
    // Without a token: 401 in the error format of Paperless-ngx, with the version headers.
    const anon = await h.inject({ method: 'GET', url: '/ngx/api/ui_settings/' });
    expect(anon.statusCode).toBe(401);
    expect(anon.json()).toEqual({ detail: 'Authentication credentials were not provided.' });
    expect(anon.headers['x-api-version']).toBe('9');
    const wrong = await h.inject({ method: 'GET', url: '/ngx/api/ui_settings/', headers: { authorization: 'Token nonsense' } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json()).toEqual({ detail: 'Invalid token.' });
  });

  it('works for the apps exactly as they send requests – without the headers of a browser', async () => {
    // h.app.inject: no X-Requested-With, no Origin, no Sec-Fetch-* – like a native app.
    const app = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, headers: Record<string, string> = {}, payload?: unknown) =>
      h.app.inject({ method, url, headers: { accept: 'application/json; version=9', ...headers }, ...(payload !== undefined ? { payload: payload as string } : {}) });
    const login = await app('POST', '/ngx/api/token/', {}, { username: 'admin', password: PASSWORD });
    expect(login.statusCode, login.body).toBe(200);
    const t = { authorization: `Token ${login.json().token}` };
    const id = await addDocument('Handy Test', 'Rechnung vom Handy');
    expect((await app('GET', '/ngx/api/documents/?ordering=-created', t)).json().count).toBeGreaterThan(0);
    expect((await app('PATCH', `/ngx/api/documents/${id}/`, t, { title: 'Vom Handy geändert' })).statusCode).toBe(200);
    expect((await app('POST', '/ngx/api/ui_settings/', t, { settings: { app: true } })).statusCode).toBe(200);
    const thumb = await app('GET', `/ngx/api/documents/${id}/thumb/`, t);
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toMatch(/^image\//);
    const boundary = '----app';
    const upload = await app('POST', '/ngx/api/documents/post_document/', { ...t, 'content-type': `multipart/form-data; boundary=${boundary}` }, Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="scan.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      makePdf([['Gescannt mit der App']]),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]));
    expect(upload.statusCode, upload.body).toBe(200);
    expect((await app('DELETE', `/ngx/api/documents/${id}/`, t)).statusCode).toBe(204);
    // The own profile with e-mail, as the apps show it.
    expect((await app('GET', '/ngx/api/users/?username=admin', t)).json().results[0].username).toBe('admin');
  });

  it('answers the server check of Paperparrot without signing in', async () => {
    // Paperparrot tests the address with the version check (open to anyone in Paperless-ngx) …
    const version = await h.inject({ method: 'GET', url: '/ngx/api/remote_version/', headers: { accept: 'application/json' } });
    expect(version.statusCode, version.body).toBe(200);
    expect(version.json()).toEqual({ version: expect.stringMatching(/^v\d+\.\d+\.\d+$/), update_available: false });
    expect(version.headers['x-version']).toMatch(/^\d+\.\d+\.\d+$/);
    // … asks for a single sign-on of the server (none here: 404, not 401) …
    expect((await h.inject({ method: 'GET', url: '/ngx/api/auth/headless/app/v1/config', headers: { accept: 'application/json' } })).statusCode).toBe(404);
    // … and sends the API version as `Version=` and an empty token before the login.
    expect((await h.inject({ method: 'GET', url: '/ngx/api/', headers: { accept: 'application/json; Version=9' } })).statusCode).toBe(200);
    expect((await h.inject({ method: 'GET', url: '/ngx/api/config/', headers: { accept: 'application/json; Version=10' } })).statusCode).toBe(406);
    const config = await h.inject({ method: 'GET', url: '/ngx/api/config/', headers: { authorization: `Token ${token}`, accept: 'application/json; Version=9', 'content-type': 'application/json' } });
    expect(config.statusCode, config.body).toBe(200);
    expect(config.headers['x-version']).toMatch(/^\d+\.\d+\.\d+$/);
    // The JSON content type on every request, also on a DELETE without a body.
    const tag = (await h.inject({ method: 'POST', url: '/ngx/api/tags/', headers: auth(), payload: { name: 'Weg' } })).json();
    const del = await h.inject({ method: 'DELETE', url: `/ngx/api/tags/${tag.id}/`, headers: auth({ 'content-type': 'application/json', 'content-length': '0' }) });
    expect(del.statusCode, del.body).toBe(204);
    const broken = await h.inject({ method: 'POST', url: '/ngx/api/tags/', headers: auth({ 'content-type': 'application/json' }), payload: '{"name":' });
    expect(broken.statusCode).toBe(400);
    expect(broken.json().detail).toMatch(/^JSON parse error/);
  });

  it('gives Paperparrot every field it decodes and takes what it sends', async () => {
    const pp = (extra: Record<string, string> = {}) => auth({ accept: 'application/json; Version=9', 'content-type': 'application/json', ...extra });
    // Status: Paperparrot decodes every field, dates included.
    const status = (await get('/ngx/api/status/', pp())).json();
    expect(status.database.migration_status).toEqual({ latest_migration: expect.any(String), unapplied_migrations: [] });
    expect(typeof status.tasks.redis_url).toBe('string');
    expect(new Date(status.tasks.index_last_modified).getTime()).not.toBeNaN();
    expect(new Date(status.tasks.classifier_last_trained).getTime()).not.toBeNaN();
    expect(typeof status.storage.total).toBe('number');
    // Statistics: the current ASN is a number; logs and sign-in providers are (empty) lists.
    expect(typeof (await get('/ngx/api/statistics/', pp())).json().current_asn).toBe('number');
    expect((await get('/ngx/api/logs/mail/', pp())).json()).toEqual([]);
    expect((await get('/ngx/api/logs/paperless/', pp())).json()).toEqual([]);
    expect((await get('/ngx/api/logs/other/', pp())).statusCode).toBe(404);
    expect((await get('/ngx/api/profile/social_account_providers/', pp())).json()).toEqual([]);
    expect((await get('/ngx/api/ui_settings/', pp())).json().settings.notes_enabled).toBe(true);

    // New tags with their parent, new select fields with their options.
    const parent = (await h.inject({ method: 'POST', url: '/ngx/api/tags/', headers: pp(), payload: { name: 'Finanzen', color: '#00ff00' } })).json();
    const child = await h.inject({ method: 'POST', url: '/ngx/api/tags/', headers: pp(), payload: { name: 'Steuer', color: '#0000ff', parent: parent.id, match: '', matching_algorithm: 0, is_insensitive: true, is_inbox_tag: false } });
    expect(child.statusCode, child.body).toBe(201);
    expect(child.json()).toMatchObject({ name: 'Steuer', color: '#0000ff', parent: parent.id });
    const select = await h.inject({ method: 'POST', url: '/ngx/api/custom_fields/', headers: pp(), payload: { name: 'Status', data_type: 'select', extra_data: { select_options: [{ id: null, label: 'Offen' }, { id: null, label: 'Bezahlt' }], default_currency: null } } });
    expect(select.statusCode, select.body).toBe(201);
    expect(select.json().extra_data.select_options.map((o: { label: string }) => o.label)).toEqual(['Offen', 'Bezahlt']);
    const renamed = await h.inject({ method: 'PATCH', url: `/ngx/api/custom_fields/${select.json().id}/`, headers: pp(), payload: { name: 'Status', data_type: 'select', extra_data: { select_options: [...select.json().extra_data.select_options, { id: null, label: 'Storniert' }] } } });
    expect(renamed.json().extra_data.select_options.map((o: { label: string }) => o.label)).toEqual(['Offen', 'Bezahlt', 'Storniert']);
    expect(renamed.json().extra_data.select_options[0].id).toBe(select.json().extra_data.select_options[0].id);

    // A document changed with Swift's default JSONEncoder: the date as seconds since 2001.
    const id = await addDocument('Rechnung', 'Eine Rechnung über einen Betrag');
    const doc = (await get(`/ngx/api/documents/${id}/`, pp())).json();
    const midnightBerlin = Date.UTC(2024, 2, 30, 23, 0, 0) / 1000 - 978_307_200; // 2024-03-31 00:00 in UTC+1
    const changed = await h.inject({ method: 'PATCH', url: `/ngx/api/documents/${id}/`, headers: pp(), payload: { ...doc, title: 'Rechnung März', created: midnightBerlin, set_permissions: null } });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({ title: 'Rechnung März', created: '2024-03-31' });
  });

  it('gives a token for user name and password, and asks for the code with two-factor authentication', async () => {
    const bad = await h.inject({ method: 'POST', url: '/ngx/api/token/', payload: { username: 'admin', password: 'wrong' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().non_field_errors[0]).toMatch(/Unable to log in/);
    // form encoded as well
    const form = await h.inject({ method: 'POST', url: '/ngx/api/token/', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: `username=admin&password=${encodeURIComponent(PASSWORD)}` });
    expect(form.statusCode, form.body).toBe(200);

    const admin = h.ctx.repos.users.byUsername('admin')!;
    const secret = newTotpSecret();
    h.ctx.repos.users.setPendingTotp(admin.id, secret);
    h.ctx.repos.users.enableTotp(admin.id, timeStep() - 5, []);
    const noCode = await h.inject({ method: 'POST', url: '/ngx/api/token/', payload: { username: 'admin', password: PASSWORD } });
    expect(noCode.statusCode).toBe(400);
    expect(noCode.json().non_field_errors).toEqual(['MFA code is required']);
    const withCode = await h.inject({ method: 'POST', url: '/ngx/api/token/', payload: { username: 'admin', password: PASSWORD, code: totpCode(secret, timeStep()) } });
    expect(withCode.statusCode, withCode.body).toBe(200);
    expect(withCode.json().token).toMatch(/^pai_/);
  });

  it('describes the user with the permissions the apps check', async () => {
    const ui = (await get('/ngx/api/ui_settings/')).json();
    expect(ui.user.username).toBe('admin');
    expect(ui.permissions).toEqual(expect.arrayContaining(['view_document', 'change_document', 'add_tag', 'view_customfield', 'view_applicationconfiguration']));
    // Settings the app saves come back.
    await h.inject({ method: 'POST', url: '/ngx/api/ui_settings/', headers: auth(), payload: { settings: { saved_views: { dashboard_views_visible_ids: [] } } } });
    expect((await get('/ngx/api/ui_settings/')).json().settings.saved_views).toEqual({ dashboard_views_visible_ids: [] });
    // Paperless Native finds itself in the user list.
    const users = (await get('/ngx/api/users/?username=admin')).json();
    expect(users.results).toHaveLength(1);
    expect(users.results[0].inherited_permissions).toContain('view_document');
    expect(users.results[0]).toHaveProperty('is_mfa_enabled', false);
    // E-mail addresses: the own one only (administrators see all).
    const adminId = h.ctx.repos.users.byUsername('admin')!.id;
    h.ctx.repos.users.setProfile(adminId, { email: 'admin@example.org' });
    expect((await get('/ngx/api/users/?username=admin')).json().results[0].email).toBe('admin@example.org');
    const otherId = h.ctx.repos.users.create('mia', 'x', 'member');
    h.ctx.repos.users.setProfile(otherId, { email: 'mia@example.org' });
    const miaKey = h.ctx.repos.apiKeys.create(otherId, { name: 'app', scopes: ['read'] }).key;
    const asMia = (await h.inject({ method: 'GET', url: '/ngx/api/users/', headers: { authorization: `Token ${miaKey}` } })).json() as { results: { username: string; email: string }[] };
    expect(asMia.results.find((u) => u.username === 'mia')?.email).toBe('mia@example.org');
    expect(asMia.results.find((u) => u.username === 'admin')?.email).toBe('');
    expect((await get('/ngx/api/config/')).json()).toHaveLength(1);
    expect((await get('/ngx/api/remote_version/')).json()).toEqual({ version: expect.stringMatching(/^v\d/), update_available: false });
  });
});

describe('storage paths', () => {
  it('lists, creates and sets storage paths as Paperless-ngx', async () => {
    const id = await addDocument('Steuerbescheid', 'Finanzamt Steuerbescheid 2024');
    const created = await h.inject({ method: 'POST', url: '/ngx/api/storage_paths/', headers: auth(), payload: { name: 'Steuer', path: 'Steuer/{{ created_year }}/{{ title }}' } });
    expect(created.statusCode, created.body).toBe(201);
    const sp = created.json() as { id: number; path: string };
    expect(sp.path).toBe('Steuer/{{ created_year }}/{{ title }}');
    expect((await get('/ngx/api/storage_paths/')).json().results).toEqual([expect.objectContaining({ id: sp.id, name: 'Steuer', document_count: 0 })]);
    expect((await h.inject({ method: 'PATCH', url: `/ngx/api/documents/${id}/`, headers: auth(), payload: { storage_path: sp.id } })).json().storage_path).toBe(sp.id);
    expect((await get(`/ngx/api/documents/?storage_path__id=${sp.id}`)).json().count).toBe(1);
    expect((await get('/ngx/api/documents/?storage_path__isnull=1')).json().count).toBe(0);
    const bulk = await h.inject({ method: 'POST', url: '/ngx/api/documents/bulk_edit/', headers: auth(), payload: { documents: [id], method: 'set_storage_path', parameters: { storage_path: null } } });
    expect(bulk.statusCode, bulk.body).toBe(200);
    expect((await get(`/ngx/api/documents/${id}/`)).json().storage_path).toBeNull();
    expect((await h.inject({ method: 'DELETE', url: `/ngx/api/storage_paths/${sp.id}/`, headers: auth() })).statusCode).toBe(204);
  });
});

describe('documents', () => {
  it('lists, filters, pages and shows documents as Paperless-ngx', async () => {
    const a = await addDocument('Stromrechnung März', 'Stadtwerke Strom März', { tags: ['Rechnung'], correspondent: 'Stadtwerke', created: '2024-03-31' });
    await addDocument('Mietvertrag', 'Mietvertrag Wohnung', { tags: ['Vertrag'], created: '2021-03-01' });
    await addDocument('Versicherung', 'Kfz Versicherung', { created: '2024-12-02' });
    const list = (await get('/ngx/api/documents/?page=1&page_size=2&truncate_content=true&full_perms=true&ordering=-created,id')).json();
    expect(list.count).toBe(3);
    expect(list.results.map((d: { title: string }) => d.title)).toEqual(['Versicherung', 'Stromrechnung März']);
    // `next`: absolute, with the public host and the /ngx prefix (Swift Paperless follows it as is).
    expect(list.next).toMatch(/^http:\/\/localhost(:80)?\/ngx\/api\/documents\/\?page=2&page_size=2&truncate_content=true&full_perms=true&ordering=-created%2Cid$/);
    expect(list.results[1]).toMatchObject({ created: '2024-03-31', created_date: '2024-03-31', storage_path: null, notes: [], is_shared_by_requester: false });
    expect(list.results[1].permissions).toEqual({ view: { users: [], groups: [] }, change: { users: [], groups: [] } });
    expect(list.results[1].content).toContain('Stadtwerke');
    const second = (await get('/ngx/api/documents/?page=2&page_size=2&ordering=-created,id')).json();
    expect(second.results.map((d: { title: string }) => d.title)).toEqual(['Mietvertrag']);
    expect(second.next).toBeNull();

    const tags = (await get('/ngx/api/tags/?page=1&page_size=100000&full_perms=true')).json();
    const rechnung = tags.results.find((t: { name: string }) => t.name === 'Rechnung');
    expect(rechnung).toMatchObject({ slug: 'rechnung', matching_algorithm: 0, is_inbox_tag: false, match: '', is_insensitive: true, document_count: 1 });
    expect(rechnung.color).toMatch(/^#[0-9a-f]{6}$/);
    const byTag = (await get(`/ngx/api/documents/?tags__id__all=${rechnung.id}`)).json();
    expect(byTag.results.map((d: { id: number }) => d.id)).toEqual([a]);
    const byText = (await get('/ngx/api/documents/?query=Wohnung')).json();
    expect(byText.results.map((d: { title: string }) => d.title)).toEqual(['Mietvertrag']);
    // Matched words in <b>, as Paperless-ngx marks them.
    expect(byText.results[0].__search_hit__.highlights).toContain('<b>Wohnung</b>');
    expect(byText.results[0].__search_hit__.highlights).not.toContain('<mark>');
    expect((await get('/ngx/api/documents/?created__date__gt=2024-01-01&ordering=created')).json().results.map((d: { title: string }) => d.title)).toEqual(['Stromrechnung März', 'Versicherung']);
    expect((await get('/ngx/api/documents/?is_tagged=0')).json().results.map((d: { title: string }) => d.title)).toEqual(['Versicherung']);
    expect((await get('/ngx/api/documents/?storage_path__id=3')).json().count).toBe(0);
    // An API version before 9: `created` as date and time.
    const old = (await get(`/ngx/api/documents/${a}/`, auth({ accept: 'application/json; version=5' }))).json();
    expect(old.created).toBe('2024-03-31T12:00:00Z');

    // the files
    const thumb = await get(`/ngx/api/documents/${a}/thumb/`);
    expect(thumb.statusCode).toBe(200);
    expect(String(thumb.headers['content-type'])).toMatch(/^image\/(webp|png)/);
    const download = await get(`/ngx/api/documents/${a}/download/?original=true`);
    expect(download.headers['content-type']).toBe('application/pdf');
    expect(String(download.headers['content-disposition'])).toMatch(/^attachment/);
    expect((await get(`/ngx/api/documents/${a}/preview/`)).headers['content-disposition']).toMatch(/^inline/);
    expect((await get(`/ngx/api/documents/${a}/metadata/`)).json()).toMatchObject({ original_mime_type: 'application/pdf', has_archive_version: false });
    expect((await get(`/ngx/api/documents/${a}/suggestions/`)).json()).toEqual({ correspondents: [], tags: [], document_types: [], storage_paths: [], dates: [] });
    expect((await get('/ngx/api/documents/999/')).statusCode).toBe(404);
  });

  it('filters by names as Paperless-ngx does – a name that matches nothing matches no document', async () => {
    const edf = await addDocument('Facture EDF', 'Électricité facture', { tags: ['Facture', 'Energie'], correspondent: 'EDF' });
    const engie = await addDocument('Facture Engie', 'Gaz facture', { tags: ['Facture'], correspondent: 'Engie' });
    const ordonnance = await addDocument('Ordonnance', 'Pharmacie ordonnance', { tags: ['Santé'] });
    const type = (await h.inject({ method: 'POST', url: '/ngx/api/document_types/', headers: auth(), payload: { name: 'Ordonnance' } })).json();
    await h.inject({ method: 'PATCH', url: `/ngx/api/documents/${ordonnance}/`, headers: auth(), payload: { document_type: type.id } });
    const sp = (await h.inject({ method: 'POST', url: '/ngx/api/storage_paths/', headers: auth(), payload: { name: 'Factures', path: 'Factures/{{ title }}' } })).json();
    await h.inject({ method: 'PATCH', url: `/ngx/api/documents/${engie}/`, headers: auth(), payload: { storage_path: sp.id } });
    const tags = (await get('/ngx/api/tags/')).json().results as { id: number; name: string }[];
    const sante = tags.find((t) => t.name === 'Santé')!.id;
    const ids = async (query: string) =>
      ((await get(`/ngx/api/documents/?${query}`)).json().results as { id: number }[]).map((d) => d.id).sort((a, b) => a - b);

    expect(await ids('correspondent__name__iexact=edf')).toEqual([edf]);
    expect(await ids('correspondent__name__istartswith=E')).toEqual([edf, engie]);
    expect(await ids('correspondent__name__istartswith=e&correspondent__name__iendswith=GIE')).toEqual([engie]);
    expect(await ids('document_type__name__icontains=DONN')).toEqual([ordonnance]);
    expect(await ids('storage_path__name__iexact=factures')).toEqual([engie]);
    expect(await ids('tags__name__iexact=facture')).toEqual([edf, engie]);
    // Each tag filter is a tag of its own, and any tag of the name counts.
    expect(await ids('tags__name__iendswith=e&tags__name__icontains=ner')).toEqual([edf]);
    expect(await ids(`tags__id__in=${sante}&tags__name__iendswith=e`)).toEqual([]);
    expect(await ids(`tags__id__in=${sante}&tags__name__istartswith=s`)).toEqual([ordonnance]);
    // A name nobody has: no document, not all of them. An empty value is no filter.
    expect(await ids('document_type__name__iexact=Rechnung')).toEqual([]);
    expect(await ids('correspondent__name__icontains=EDF&tags__name__iexact=Santé')).toEqual([]);
    expect(await ids('correspondent__name__iexact=')).toEqual([edf, engie, ordonnance]);
    // The same lookups on the label lists.
    expect((await get('/ngx/api/tags/?name__iendswith=IE')).json().results.map((t: { name: string }) => t.name)).toEqual(['Energie']);
  });

  it('reads all ids of a large page in parts', async () => {
    for (let i = 0; i < 7; i++) await addDocument(`Doc ${i}`, `Inhalt ${i}`);
    const all = (await get('/ngx/api/documents/?fields=id&page_size=25000')).json();
    expect(all.results).toHaveLength(7);
    expect(Object.keys(all.results[0])).toEqual(['id']);
    // page_size 3 → three pages of 3, 3, 1
    const p3 = (await get('/ngx/api/documents/?fields=id&page_size=3&page=3')).json();
    expect(p3.results).toHaveLength(1);
  });

  it('changes, edits in bulk, deletes and restores documents', async () => {
    const id = await addDocument('Brief', 'Ein Brief vom Amt mit langem Text '.repeat(20), { tags: ['Post'] });
    const fieldRes = await h.inject({ method: 'POST', url: '/ngx/api/custom_fields/', headers: auth(), payload: { name: 'Betrag', data_type: 'monetary', extra_data: { default_currency: 'EUR' } } });
    expect(fieldRes.statusCode, fieldRes.body).toBe(201);
    const field = fieldRes.json();
    const tag = (await h.inject({ method: 'POST', url: '/ngx/api/tags/', headers: auth(), payload: { name: 'Erledigt', color: '#ff0000' } })).json();
    expect(tag).toMatchObject({ name: 'Erledigt', color: '#ff0000', text_color: '#ffffff' });

    // Paperless Mobile sends the date as a date and time without time zone; the shortened text of a list stays out.
    const listed = (await get(`/ngx/api/documents/?id__in=${id}&truncate_content=true`)).json().results[0];
    const patched = await h.inject({
      method: 'PATCH',
      url: `/ngx/api/documents/${id}/`,
      headers: auth(),
      payload: { title: 'Brief vom Amt', created: '2024-05-01T00:00:00.000', tags: [...listed.tags, tag.id], custom_fields: [{ field: field.id, value: 'EUR12.50' }], content: listed.content },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json()).toMatchObject({ title: 'Brief vom Amt', created: '2024-05-01', custom_fields: [{ field: field.id, value: 'EUR12.50' }] });
    expect(listed.content.length).toBe(300);
    expect((await local().getDocument(SYSTEM_SCOPE, id)).content!.length).toBeGreaterThan(300); // not cut to the list's 300 characters

    const bulk = await h.inject({ method: 'POST', url: '/ngx/api/documents/bulk_edit/', headers: auth(), payload: { documents: [id], method: 'modify_tags', parameters: { add_tags: [], remove_tags: [tag.id] } } });
    expect(bulk.json()).toEqual({ result: 'OK' });
    expect((await get(`/ngx/api/documents/${id}/`)).json().tags).not.toContain(tag.id);

    expect((await h.inject({ method: 'DELETE', url: `/ngx/api/documents/${id}/`, headers: auth() })).statusCode).toBe(204);
    const trash = (await get('/ngx/api/trash/')).json();
    expect(trash.results.map((d: { id: number }) => d.id)).toEqual([id]);
    expect(trash.results[0].deleted_at).toBeTruthy();
    await h.inject({ method: 'POST', url: '/ngx/api/trash/', headers: auth(), payload: { action: 'restore', documents: [id] } });
    expect((await get(`/ngx/api/documents/${id}/`)).statusCode).toBe(200);

    // labels: PUT and PATCH (200), DELETE (204)
    expect((await h.inject({ method: 'PUT', url: `/ngx/api/tags/${tag.id}/`, headers: auth(), payload: { ...tag, name: 'Fertig' } })).json().name).toBe('Fertig');
    expect((await h.inject({ method: 'DELETE', url: `/ngx/api/tags/${tag.id}/`, headers: auth() })).statusCode).toBe(204);
    expect((await get(`/ngx/api/tags/${tag.id}/`)).statusCode).toBe(404);
  });

  it('always sends a document date – the apps cannot read a list with an empty one', async () => {
    const id = await addDocument('Ohne Datum', 'Ein Schreiben ganz ohne Angabe eines Tages');
    expect((await local().getDocument(SYSTEM_SCOPE, id)).created ?? null).toBeNull();
    const listed = (await get('/ngx/api/documents/?ordering=-created,id')).json().results[0];
    expect(listed.created).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(listed.created).toBe(String(listed.added).slice(0, 10));
    expect(listed.created_date).toBe(listed.created);
    expect(listed.title).toBe('Ohne Datum');

    // Swift Paperless sends the whole document back when the title changes: the date shown is not saved.
    const res = await h.inject({ method: 'PUT', url: `/ngx/api/documents/${id}/`, headers: auth(), payload: { ...listed, title: 'Schreiben' } });
    expect(res.statusCode, res.body).toBe(200);
    const doc = await local().getDocument(SYSTEM_SCOPE, id);
    expect(doc.title).toBe('Schreiben');
    expect(doc.created ?? null).toBeNull();
    // A date picked in the app is.
    await h.inject({ method: 'PATCH', url: `/ngx/api/documents/${id}/`, headers: auth(), payload: { created: '2023-07-14' } });
    expect((await local().getDocument(SYSTEM_SCOPE, id)).created).toBe('2023-07-14');
  });

  it('uploads like the apps and reports the task', async () => {
    const boundary = '----app';
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\nVom Handy\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="scan.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      makePdf([['Gescannt mit der App']]),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await h.inject({ method: 'POST', url: '/ngx/api/documents/post_document/', headers: auth({ 'content-type': `multipart/form-data; boundary=${boundary}` }), payload: body });
    expect(res.statusCode, res.body).toBe(200);
    const taskId = res.json() as string;
    expect(taskId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    const [task] = (await get(`/ngx/api/tasks/?task_id=${taskId}`)).json();
    expect(task).toMatchObject({ task_id: taskId, status: 'SUCCESS', task_name: 'consume_file', type: 'auto_task', acknowledged: false });
    expect(typeof task.related_document).toBe('string');
    // Paperless Mobile (no API version) gets pages, the others a list.
    const paged = (await get('/ngx/api/tasks/?task_name=consume_file', { authorization: `Token ${token}` })).json();
    expect(paged.results.map((t: { task_id: string }) => t.task_id)).toContain(taskId);
    await h.inject({ method: 'POST', url: '/ngx/api/tasks/acknowledge/', headers: auth(), payload: { tasks: [task.id] } });
    expect((await get('/ngx/api/tasks/?acknowledged=false')).json()).toEqual([]);
  });

  it('takes the custom fields of an upload, as Paperless-ngx does', async () => {
    const quelle = (await addCustomField('Quelle', 'string')).id;
    const geprueft = (await addCustomField('Geprüft', 'boolean')).id;
    const upload = (customFields: string[], text: string) => {
      const boundary = '----felder';
      return h.inject({
        method: 'POST',
        url: '/ngx/api/documents/post_document/',
        headers: auth({ 'content-type': `multipart/form-data; boundary=${boundary}` }),
        payload: Buffer.concat([
          ...customFields.map((v) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="custom_fields"\r\n\r\n${v}\r\n`)),
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="brief.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
          makePdf([[text]]),
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });
    };
    const fieldsOf = async (res: Awaited<ReturnType<typeof upload>>) => {
      expect(res.statusCode, res.body).toBe(200);
      const [task] = (await get(`/ngx/api/tasks/?task_id=${res.json() as string}`)).json();
      return (await get(`/ngx/api/documents/${task.related_document}/`)).json().custom_fields;
    };
    // An object of ids and values (what scripts send to keep track of where a file came from) …
    expect(await fieldsOf(await upload([JSON.stringify({ [quelle]: 'mail:4711#2' })], 'Rechnung per Mail'))).toEqual([{ field: quelle, value: 'mail:4711#2' }]);
    // … a list of ids (the fields without a value), also as repeated form fields.
    expect(await fieldsOf(await upload([JSON.stringify([quelle, geprueft])], 'Zweiter Brief'))).toEqual(
      expect.arrayContaining([{ field: quelle, value: null }, { field: geprueft, value: null }]),
    );
    expect(await fieldsOf(await upload([String(quelle), String(geprueft)], 'Dritter Brief'))).toHaveLength(2);
    // What a script uploaded, it finds again with custom_field_query before the next upload.
    const query = encodeURIComponent(JSON.stringify(['Quelle', 'istartswith', 'mail:']));
    expect((await get(`/ngx/api/documents/?custom_field_query=${query}`)).json().count).toBe(1);
    // An id that does not exist or a value that does not fit is refused as there, and nothing is stored.
    const unknown = await upload([JSON.stringify({ 999: 'x' })], 'Vierter Brief');
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toEqual({ custom_fields: ['Custom field with id 999 does not exist'] });
    const notABoolean = await upload([JSON.stringify({ [geprueft]: 'vielleicht' })], 'Fünfter Brief');
    expect(notABoolean.statusCode).toBe(400);
    expect(notABoolean.json().custom_fields).toEqual([expect.stringContaining('Geprüft')]);
    expect((await get('/ngx/api/documents/?page_size=10')).json().count).toBe(3);
    expect(h.ctx.db.prepare("SELECT COUNT(*) AS n FROM lib_intake WHERE status = 'rejected'").get()).toEqual({ n: 0 });
  });

  it('takes a custom field of another library over into the one the document goes to', async () => {
    const cookie = await h.login();
    const family = (await h.inject({ method: 'POST', url: '/api/libraries', headers: { cookie }, payload: { name: 'Family' } })).json() as { id: number };
    const familyMeta = h.ctx.metadata(family.id);
    const origine = (await familyMeta.resolveCustomField('Origine', true, 'string')).id!;
    const status = (await familyMeta.resolveCustomField('Status', true, 'select')).id!;
    const upload = (customFields: string, text: string) => {
      const boundary = '----felder';
      return h.inject({
        method: 'POST',
        url: '/ngx/api/documents/post_document/',
        headers: auth({ 'content-type': `multipart/form-data; boundary=${boundary}` }),
        payload: Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="custom_fields"\r\n\r\n${customFields}\r\n`),
          Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="brief.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
          makePdf([[text]]),
          Buffer.from(`\r\n--${boundary}--\r\n`),
        ]),
      });
    };
    // "Origine" exists only in Family; the document goes to the default library, which gets the field.
    const res = await upload(JSON.stringify({ [origine]: 'gmail:4711' }), 'Brief aus dem Postfach');
    expect(res.statusCode, res.body).toBe(200);
    const [task] = (await get(`/ngx/api/tasks/?task_id=${res.json() as string}`)).json();
    const doc = (await get(`/ngx/api/documents/${task.related_document}/`)).json();
    const created = h.ctx.metadata(local().ensureDefaultLibrary()).customFieldByName('Origine')!;
    expect(created).toMatchObject({ data_type: 'string' });
    expect(doc.custom_fields).toEqual([{ field: created.id, value: 'gmail:4711' }]);
    // A select field cannot be created with its options: refused instead of losing the value.
    const select = await upload(JSON.stringify({ [status]: 'offen' }), 'Noch ein Brief');
    expect(select.statusCode).toBe(400);
    expect(select.json().custom_fields).toEqual([expect.stringContaining('"Status" is not in the library the document goes to')]);
  });

  it('counts, searches and describes a selection', async () => {
    const a = await addDocument('Stromrechnung', 'Stadtwerke Strom Abrechnung', { tags: ['Rechnung'], correspondent: 'Stadtwerke' });
    await addDocument('Stundenplan', 'Stundenplan der Schule');
    const stats = (await get('/ngx/api/statistics/')).json();
    expect(stats).toMatchObject({ documents_total: 2, tag_count: 1, correspondent_count: 1, storage_path_count: 0 });
    expect(stats.document_file_type_counts).toEqual([{ mime_type: 'application/pdf', mime_type_count: 2 }]);
    expect(stats.character_count).toBeGreaterThan(50);
    expect((await get('/ngx/api/search/autocomplete/?term=stu&limit=10')).json()).toEqual(['stundenplan']);
    const search = (await get('/ngx/api/search/?query=Stadtwerke')).json();
    expect(search.documents.map((d: { id: number }) => d.id)).toEqual([a]);
    expect(search.correspondents.map((c: { name: string }) => c.name)).toEqual(['Stadtwerke']);
    for (const key of ['saved_views', 'storage_paths', 'users', 'groups', 'mail_rules', 'mail_accounts', 'workflows', 'custom_fields']) expect(search[key]).toEqual(expect.any(Array));
    const selection = (await h.inject({ method: 'POST', url: '/ngx/api/documents/selection_data/', headers: auth(), payload: { documents: [a] } })).json();
    expect(selection.selected_tags).toEqual([expect.objectContaining({ document_count: 1 })]);
    expect(await (await get('/ngx/api/documents/next_asn/')).json()).toBe(1);
    // A second tag of the same name is refused as in Paperless-ngx.
    const dup = await h.inject({ method: 'POST', url: '/ngx/api/tags/', headers: auth(), payload: { name: 'Rechnung' } });
    expect(dup.statusCode).toBe(400);
  });

  it('lists documents "more like this" by meaning with AI search, by the words of the title without', async () => {
    const car = await addDocument('Car insurance', 'Allianz car insurance for your vehicle');
    const kfz = await addDocument('Kfz Versicherung', 'Versicherungsschein automobile Haftpflicht', { created: '2020-01-01' });
    const doctor = await addDocument('Doctor appointment', 'The physician confirms the appointment', { created: '2024-01-01' });
    const titles = async (query: string) =>
      (await get(`/ngx/api/documents/?more_like_id=${car}${query}`)).json().results.map((d: { title: string }) => d.title);
    // Words: the other title shares none.
    expect(await titles('')).toEqual([]);

    h.ctx.config.update({ rag: { embeddingProvider: 'custom', embeddingModel: 'mock-embed' } });
    await h.rag.sync();
    const near = (await get(`/ngx/api/documents/?more_like_id=${car}`)).json();
    expect(near.results.map((d: { id: number }) => d.id)).toEqual([kfz, doctor]);
    const [first, second] = near.results.map((d: { __search_hit__: { score: number } }) => d.__search_hit__.score);
    expect(first).toBeGreaterThan(second);
    expect(near.count).toBe(2);
    // An ordering of the app, other filters and pages as for any list.
    expect(await titles('&ordering=-created')).toEqual(['Doctor appointment', 'Kfz Versicherung']);
    expect(await titles('&page_size=1&page=2')).toEqual(['Doctor appointment']);
    expect(await titles(`&id__in=${doctor}`)).toEqual(['Doctor appointment']);
    // A full text query takes precedence, as in Paperless-ngx: the document itself is found.
    expect(await titles('&query=Allianz')).toEqual(['Car insurance']);
  });

  it('compares "more like this" only with documents of libraries the caller can read', async () => {
    const car = await addDocument('Car insurance', 'Allianz car insurance for your vehicle');
    const cookie = await h.login();
    const family = (await h.inject({ method: 'POST', url: '/api/libraries', headers: { cookie }, payload: { name: 'Family' } })).json() as { id: number };
    const data = makePdf([['Allianz car insurance for the family vehicle', 'Mit freundlichen Grüßen, Ihre Verwaltung']]);
    const res = await local().ingest(SYSTEM_SCOPE, { data, filename: 'family.pdf' }, 'upload', { title: 'Family car insurance', skipAnalysis: true, libraryId: family.id });
    const hidden = res.documentId!;
    h.ctx.config.update({ rag: { embeddingProvider: 'custom', embeddingModel: 'mock-embed' } });
    await h.rag.sync();
    const ids = async (headers: Record<string, string>) =>
      (await get(`/ngx/api/documents/?more_like_id=${car}`, headers)).json().results.map((d: { id: number }) => d.id);
    expect(await ids(auth())).toContain(hidden);

    // A member who reads only the default library never gets the family document.
    const anna = h.ctx.repos.users.create('anna', 'x', 'member');
    const admin = h.ctx.repos.users.byUsername('admin')!.id;
    const members = [
      { type: 'user', id: admin, role: 'owner' },
      { type: 'user', id: anna, role: 'viewer' },
    ];
    const put = await h.inject({ method: 'PUT', url: `/api/libraries/${local().ensureDefaultLibrary()}/members`, headers: { cookie }, payload: { members } });
    expect(put.statusCode, put.body).toBe(200);
    const asAnna = { authorization: `Token ${h.ctx.repos.apiKeys.create(anna, { name: 'k', scopes: ['read'] }).key}`, accept: 'application/json; version=9' };
    expect((await get(`/ngx/api/documents/${car}/`, asAnna)).statusCode).toBe(200);
    expect(await ids(asAnna)).not.toContain(hidden);
    // Like a document she cannot read: nothing, not the whole list.
    expect((await get(`/ngx/api/documents/?more_like_id=${hidden}`, asAnna)).json()).toMatchObject({ count: 0, results: [] });
  });

  it('answers what does not exist here in the API format and only with the built-in archive', async () => {
    expect((await get('/ngx/api/storage_paths/?page_size=100000')).json()).toMatchObject({ count: 0, results: [] });
    expect((await get('/ngx/api/saved_views/')).json().results).toEqual([]);
    const missing = await get('/ngx/api/whatever/');
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ detail: 'Not found.' });
  });
});

describe('custom field queries', () => {
  const query = (q: unknown, extra = '') =>
    get(`/ngx/api/documents/?ordering=id${extra}&custom_field_query=${encodeURIComponent(typeof q === 'string' ? q : JSON.stringify(q))}`);

  it('copes with broken options that an older import stored (#1144)', async () => {
    const status = await addCustomField('Status', 'select', { select_options: [{ id: null, label: 'Offen' }, { id: null, label: 'Erledigt' }] });
    const paid = await addCustomField('Bezahlt', 'boolean');
    const [open, done] = status.extra_data.select_options;
    // What an import from Paperless-ngx kept before the options were cleaned up.
    const store = (id: number, extra: unknown) => h.ctx.db.prepare('UPDATE lib_custom_fields SET extra = ? WHERE id = ?').run(JSON.stringify(extra), id);
    store(status.id, { select_options: [null, open, 7, done], default_currency: null });
    store(paid.id, { select_options: [null], default_currency: null });
    h.ctx.metadata(h.ctx.repos.libraries.list()[0].id).invalidate();

    const fields = (await get('/ngx/api/custom_fields/')).json().results as { name: string; extra_data: { select_options: unknown[] } }[];
    expect(fields.find((f) => f.name === 'Status')?.extra_data.select_options).toEqual([open, done]);
    expect(fields.find((f) => f.name === 'Bezahlt')?.extra_data.select_options).toEqual([]);
    const strom = await addDocument('Strom', 'Stadtwerke Strom');
    await setFields(strom, [
      { field: status.id, value: done.id },
      { field: paid.id, value: true },
    ]);
    expect((await query(['Status', 'exact', 'Erledigt'])).json().results.map((d: { id: number }) => d.id)).toEqual([strom]);
    // New options keep the ids of the old ones.
    const changed = await h.inject({ method: 'PATCH', url: `/ngx/api/custom_fields/${status.id}/`, headers: auth(), payload: { extra_data: { select_options: [open, done, { id: null, label: 'Storniert' }] } } });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json().extra_data.select_options.slice(0, 2)).toEqual([open, done]);
    const cookie = await h.login();
    const meta = (await h.inject({ method: 'GET', url: '/api/metadata', headers: { cookie } })).json() as { customFields: { name: string; extra_data: { select_options: unknown[] } }[] };
    expect(meta.customFields.find((f) => f.name === 'Bezahlt')?.extra_data.select_options).toEqual([]);
    const doc = (await h.inject({ method: 'GET', url: `/api/documents/${strom}`, headers: { cookie } })).json() as { custom_fields: { field: number; value: unknown }[] };
    expect(doc.custom_fields).toEqual(expect.arrayContaining([expect.objectContaining({ field: status.id, value: done.id })]));
  });

  it('filters by custom field values as Paperless-ngx does', async () => {
    const amount = await addCustomField('Betrag', 'monetary', { default_currency: 'EUR' });
    const invoice = await addCustomField('Rechnungsnummer', 'string');
    const due = await addCustomField('Fällig', 'date');
    const paid = await addCustomField('Bezahlt', 'boolean');
    const status = await addCustomField('Status', 'select', { select_options: [{ id: null, label: 'Offen' }, { id: null, label: 'Erledigt' }] });
    const link = await addCustomField('Bezug', 'documentlink');
    const [open, done] = status.extra_data.select_options;
    const strom = await addDocument('Strom', 'Stadtwerke Strom');
    const miete = await addDocument('Miete', 'Miete Wohnung');
    const brief = await addDocument('Brief', 'Brief vom Amt');
    await setFields(strom, [
      { field: amount.id, value: 'EUR84.20' },
      { field: invoice.id, value: 'INV-2024-17' },
      { field: due.id, value: '2024-04-15' },
      { field: paid.id, value: true },
      { field: status.id, value: done.id },
    ]);
    await setFields(miete, [
      { field: amount.id, value: 'EUR950.00' },
      { field: invoice.id, value: 'M-03' },
      { field: due.id, value: '2024-03-01' },
      { field: paid.id, value: false },
      { field: status.id, value: open.id },
      { field: link.id, value: [strom, brief] },
    ]);
    await setFields(brief, [{ field: invoice.id, value: null }]);
    const ids = async (q: unknown, extra = '') => {
      const res = await query(q, extra);
      expect(res.statusCode, res.body).toBe(200);
      // The count takes the other form of the condition (starting from the values).
      expect(res.json().count).toBe(res.json().results.length);
      return res.json().results.map((d: { id: number }) => d.id);
    };

    expect(await ids(['Betrag', 'gte', 100])).toEqual([miete]);
    expect(await ids([amount.id, 'exact', 'EUR84.20'])).toEqual([strom]);
    expect(await ids(['Betrag', 'range', ['50', 1000]])).toEqual([strom, miete]);
    expect(await ids(['Betrag', 'icontains', 'EUR950'])).toEqual([miete]);
    expect(await ids(['Rechnungsnummer', 'istartswith', 'inv-'])).toEqual([strom]);
    expect(await ids(['Rechnungsnummer', 'in', ['M-03', 'X']])).toEqual([miete]);
    // A field set without a value: there, but null.
    expect(await ids(['Rechnungsnummer', 'isnull', true])).toEqual([brief]);
    expect(await ids(['Rechnungsnummer', 'exists', true])).toEqual([strom, miete, brief]);
    expect(await ids(['NOT', ['Betrag', 'exists', true]])).toEqual([brief]);
    expect(await ids(['Fällig', 'lt', '2024-04-01'])).toEqual([miete]);
    expect(await ids(['Bezahlt', 'exact', 'false'])).toEqual([miete]);
    // Select options by label or by id.
    expect(await ids(['Status', 'exact', 'Offen'])).toEqual([miete]);
    expect(await ids(['Status', 'in', [done.id, 'Offen']])).toEqual([strom, miete]);
    expect(await ids(['Bezug', 'contains', [strom]])).toEqual([miete]);
    expect(await ids(['Bezug', 'contains', [strom, miete]])).toEqual([]);
    expect(await ids(['Bezug', 'contains', [strom, brief, strom]])).toEqual([miete]);
    // However many documents: one condition, not one per document (SQLite's expression depth).
    const many = [strom, brief, ...Array.from({ length: 600 }, (_, i) => 100_000 + i)];
    expect(await ids(['Bezug', 'contains', many])).toEqual([]);
    expect(await ids(['OR', [['Status', 'exact', 'Erledigt'], ['AND', [['Betrag', 'gt', 500], ['NOT', ['Bezahlt', 'exact', true]]]]]])).toEqual([strom, miete]);
    // Together with the other filters; an empty query filters nothing.
    expect(await ids(['Betrag', 'exists', true], `&id__in=${strom},${brief}`)).toEqual([strom]);
    expect((await get('/ngx/api/documents/?custom_field_query=')).json().count).toBe(3);
  });

  it('refuses a query as Paperless-ngx refuses it', async () => {
    await addCustomField('Betrag', 'monetary');
    await addCustomField('Bezahlt', 'boolean');
    await addCustomField('Fällig', 'date');
    const refused = async (q: unknown) => {
      const res = await query(q);
      expect(res.statusCode, res.body).toBe(400);
      return res.json().custom_field_query;
    };
    expect(await refused('["Betrag"')).toEqual(['Value must be valid JSON.']);
    expect(await refused(['Betrag'])).toEqual(['Invalid custom field query expression']);
    expect(await refused(['Nichts', 'exists', true])).toEqual({ 0: ["'Nichts' is not a valid custom field."] });
    expect(await refused([999, 'exists', true])).toEqual({ 0: ['999 is not a valid custom field.'] });
    expect(await refused(['Bezahlt', 'gt', 1])).toEqual({ 1: ["boolean does not support query expr 'gt'."] });
    expect(await refused(['Fällig', 'year__exact', 2024])).toEqual({ 1: ["date does not support query expr 'year__exact'."] });
    expect(await refused(['XOR', []])).toEqual({ 0: ["Invalid logical operator 'XOR'"] });
    expect(await refused(['AND', []])).toEqual({ 1: ['Invalid expression list. Must be nonempty.'] });
    expect(await refused(['AND', [['Betrag', 'gte', 1], ['Betrag', 'lte', 'viel']]])).toEqual({ 1: { 1: { 2: ['A valid number is required.'] } } });
    expect(await refused(['Betrag', 'in', []])).toEqual({ 2: ['This list may not be empty.'] });
    expect(await refused(['Fällig', 'range', ['2024-01-01']])).toEqual({ 2: ['Ensure this field has at least 2 elements.'] });
    expect(await refused(['Fällig', 'range', ['2024-01-01', '1.2.2024']])).toEqual({ 2: { 1: ['Date has wrong format. Use one of these formats instead: YYYY-MM-DD.'] } });
    expect(await refused(['Bezahlt', 'isnull', 'vielleicht'])).toEqual({ 2: ['Must be a valid boolean.'] });
    expect(await refused(['OR', Array.from({ length: 21 }, () => ['Betrag', 'exists', true])])).toEqual({ 1: { 20: ['Maximum number of query conditions exceeded.'] } });
    // Ten levels are allowed, not eleven.
    const nested = (levels: number) => Array.from({ length: levels - 1 }).reduce<unknown>((e) => ['NOT', e], ['Betrag', 'exists', true]);
    expect((await query(nested(10))).statusCode).toBe(200);
    const tooDeep = Array.from({ length: 10 }).reduce<unknown>((inner) => ({ 1: inner }), ['Maximum nesting depth exceeded.']);
    expect(await refused(nested(11))).toEqual(tooDeep);
  });
});

describe('our own Paperless-ngx client against it', () => {
  it('connects, reads, writes and uploads over HTTP', async () => {
    await addDocument('Stromrechnung', 'Stadtwerke Strom', { tags: ['Rechnung'], correspondent: 'Stadtwerke', created: '2024-03-31' });
    await h.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (h.app.server.address() as AddressInfo).port;
    const client = new PaperlessClient({ url: `http://127.0.0.1:${port}/ngx`, token });
    const info = await client.connect();
    expect(info.user.username).toBe('admin');
    expect(info.apiVersion).toBe(9);
    const docs = await client.listDocuments({});
    expect(docs.map((d) => d.title)).toEqual(['Stromrechnung']);
    const doc = await client.getDocument(docs[0].id);
    expect(doc.content).toContain('Stadtwerke');
    expect((await client.tags()).map((t) => t.name)).toEqual(['Rechnung']);
    expect((await client.correspondents()).map((c) => c.name)).toEqual(['Stadtwerke']);
    const created = await client.createTag('Neu');
    await client.updateDocument(doc.id, { title: 'Stromrechnung März', tags: [...doc.tags, created.id] });
    const after = await client.getDocument(doc.id);
    expect(after.title).toBe('Stromrechnung März');
    expect(after.tags).toContain(created.id);
    const file = await client.download(doc.id, true);
    expect(file.contentType).toBe('application/pdf');
    expect((await client.thumbnail(doc.id)).data.length).toBeGreaterThan(0);
  });

  it('filters by custom fields as the companion mode asks Paperless-ngx', async () => {
    const strom = await addDocument('Stromrechnung', 'Stadtwerke Strom');
    await addDocument('Mietvertrag', 'Mietvertrag Wohnung');
    const field = await addCustomField('Betrag', 'monetary');
    await setFields(strom, [{ field: field.id, value: 'EUR84.20' }]);
    await h.app.listen({ port: 0, host: '127.0.0.1' });
    const port = (h.app.server.address() as AddressInfo).port;
    let meta: MetadataCache | undefined;
    const backend: PaperlessBackend = new PaperlessBackend({ url: `http://127.0.0.1:${port}/ngx`, token, metadata: () => (meta ??= new MetadataCache(backend.metadataSource(), 0)) });
    // Sent as custom_field_query (backend/paperless.ts).
    const found = await backend.queryDocuments(SYSTEM_SCOPE, { filter: { customFields: [{ field: field.id, op: 'gte', value: 50 }] } });
    expect(found.results.map((d) => d.id)).toEqual([strom]);
    expect((await backend.queryDocuments(SYSTEM_SCOPE, { filter: { customFields: [{ field: field.id, op: 'lte', value: 50 }] } })).count).toBe(0);
  });
});

describe('helpers', () => {
  it('turns task ids into intake ids and back', () => {
    expect(intakeIdOf(taskIdOf(4711))).toBe(4711);
    expect(intakeIdOf('intake-12')).toBe(12);
    expect(intakeIdOf('nonsense')).toBeNull();
  });

  it('reads document dates in the forms the apps send', () => {
    expect(documentDateOf('2024-03-31')).toBe('2024-03-31');
    expect(documentDateOf('2024-03-31T00:00:00')).toBe('2024-03-31');
    expect(documentDateOf('2024-03-31T00:00:00.000')).toBe('2024-03-31');
    expect(documentDateOf('2024-03-31T12:00:00Z')).toBe('2024-03-31');
    expect(documentDateOf('2024-03-31T12:00:00+02:00')).toBe('2024-03-31');
    // Swift's default: seconds since 2001 – midnight on the phone, east or west of UTC.
    expect(documentDateOf(733_536_000)).toBe('2024-03-31'); // 00:00 UTC
    expect(documentDateOf(733_536_000 - 2 * 3600)).toBe('2024-03-31'); // 00:00 in UTC+2
    expect(documentDateOf(733_536_000 + 5 * 3600)).toBe('2024-03-31'); // 00:00 in UTC-5
    expect(documentDateOf('31.03.2024')).toBeNull();
    expect(documentDateOf(null)).toBeNull();
  });

  it('reads the relative date ranges of Paperless Mobile', () => {
    const today = new Date('2026-11-22T10:00:00Z');
    expect(takeDateRanges('created:[-1 week to now]', today)).toEqual({ rest: '', created: { from: '2026-11-15', to: '2026-11-22' }, added: {} });
    const f = filterFromQuery({ query: 'rechnung,added:[-1 month to now]' }, today);
    expect(f).toMatchObject({ query: 'rechnung', addedFrom: '2026-10-22', addedTo: '2026-11-22' });
    expect(takeDateRanges('created:[  20240101   TO   20241231 ] strom', today)).toEqual({ rest: 'strom', created: { from: '2024-01-01', to: '2024-12-31' }, added: {} });
    // Without " to " the bracket stays text; other fields too; several ranges at once.
    expect(takeDateRanges('added:[2024]', today).rest).toBe('added:[2024]');
    expect(takeDateRanges('title:[a to b] modified:[-1 day to now] x', today)).toEqual({ rest: 'title:[a to b] x', created: {}, added: {} });
    expect(takeDateRanges('created:[20240101 to 20240131],added:[-1 week to now]', today)).toEqual({ rest: '', created: { from: '2024-01-01', to: '2024-01-31' }, added: { from: '2026-11-15', to: '2026-11-22' } });
    // Long runs of spaces (CodeQL: polynomial regular expression) take no time.
    const started = Date.now();
    takeDateRanges(`added:[${' '.repeat(50_000)}x`, today);
    takeDateRanges(`added:[ to ${'  '.repeat(50_000)}`, today);
    takeDateRanges(`a${' '.repeat(50_000)},b`, today);
    takeDateRanges('added:['.repeat(50_000), today);
    takeDateRanges(`${'x:['.repeat(50_000)}]`, today);
    expect(Date.now() - started).toBeLessThan(500);
  });
});

describe('with Paperless-ngx as the archive', () => {
  it('is not there', async () => {
    const companion = await createHarness();
    try {
      const res = await companion.inject({ method: 'GET', url: '/ngx/api/ui_settings/', headers: { 'x-api-key': companion.ctx.cfg.security.apiKey } });
      expect(res.statusCode).toBe(404);
      expect(res.json().detail).toMatch(/built-in archive/);
    } finally {
      await companion.close();
    }
  });
});
