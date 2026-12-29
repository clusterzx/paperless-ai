/**
 * The search syntax of the document list through the API: names → ids of what the caller sees,
 * what each term was understood as, terms that match nothing, and bulk edits of "all matching".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import type { DocumentListResponse } from '../../src/shared/api.js';

let h: Harness;
afterEach(() => h.close());

describe('search syntax of the document list', () => {
  it('understands title:, text:, tag:, correspondent:, type:, created:, asn: and negation', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    local.ensureDefaultLibrary();
    const add = async (name: string, lines: string[], hints: Record<string, unknown>) =>
      (await local.ingest(SYSTEM_SCOPE, { data: makePdf([lines]), filename: name }, 'upload', { skipAnalysis: true, ...hints })).documentId!;
    const strom = await add('strom.pdf', ['Stromrechnung März', 'Stadtwerke Overath'], { title: 'Stromrechnung März 2024', tags: ['Rechnung', 'Energie'], correspondent: 'Stadtwerke Overath', documentType: 'Rechnung', created: '2024-03-31' });
    const gas = await add('gas.pdf', ['Gasrechnung April', 'Stadtwerke Overath'], { title: 'Gasrechnung April 2024', tags: ['Rechnung', 'Energie', 'Erledigt'], correspondent: 'Stadtwerke Overath', documentType: 'Rechnung', created: '2024-04-30' });
    const kfz = await add('kfz.pdf', ['Beitragsrechnung Kfz-Versicherung'], { title: 'Kfz-Versicherung 2025', tags: ['Versicherung'], correspondent: 'ADAC Versicherung AG', documentType: 'Vertrag', created: '2025-01-15' });
    await h.engine.drain();
    h.ctx.db.prepare('UPDATE lib_documents SET archive_serial_number = 17 WHERE id = ?').run(kfz);

    const search = async (q: string) => {
      const res = (await h.inject({ method: 'GET', url: `/api/documents?q=${encodeURIComponent(q)}&sort=created`, headers: { cookie } })).json() as DocumentListResponse;
      return { ids: res.results.map((d) => d.id), search: res.search ?? [] };
    };
    expect((await search('tag:rechnung -tag:erledigt')).ids).toEqual([strom]);
    expect((await search('correspondent:stadtwerke created:2024-04')).ids).toEqual([gas]);
    expect((await search('from:adac')).ids).toEqual([kfz]); // part of the name
    expect((await search('type:vertrag')).ids).toEqual([kfz]);
    expect((await search('-type:vertrag')).ids).toEqual([strom, gas]);
    expect((await search('title:gasrechnung')).ids).toEqual([gas]);
    expect((await search('text:beitragsrechnung')).ids).toEqual([kfz]);
    expect((await search('rechnung -gas created:2024')).ids).toEqual([strom]);
    expect((await search('created:>2024-12-31')).ids).toEqual([kfz]);
    expect((await search('asn:17')).ids).toEqual([kfz]);

    // What each term was understood as – and a name that does not exist matches nothing.
    const understood = await search('tag:energ correspondent:"stadtwerke overath" created:2024');
    expect(understood.search).toEqual([
      { key: 'tag', value: 'energ', negate: false, matched: ['Energie'] },
      { key: 'correspondent', value: 'stadtwerke overath', negate: false, matched: ['Stadtwerke Overath'] },
      { key: 'created', value: '2024', negate: false, matched: ['2024-01-01 – 2024-12-31'] },
    ]);
    const unknown = await search('tag:urlaub');
    expect(unknown.ids).toEqual([]);
    expect(unknown.search[0]).toMatchObject({ key: 'tag', problem: 'No tag “urlaub”' });
    expect((await search('created:bald')).search[0].problem).toContain('Not a date');

    // Facets and "all matching" in bulk edits use the same interpretation.
    const facets = (await h.inject({ method: 'GET', url: `/api/documents/facets?q=${encodeURIComponent('tag:rechnung')}`, headers: { cookie } })).json() as { total: number };
    expect(facets.total).toBe(2);
    const bulk = await h.inject({ method: 'POST', url: '/api/documents/bulk', headers: { cookie }, payload: { filter: { q: 'tag:rechnung -tag:erledigt' }, action: 'edit', edit: { addTags: ['Geprüft'] } } });
    expect(bulk.statusCode, bulk.body).toBe(200);
    expect((await search('tag:geprüft')).ids).toEqual([strom]);
  });

  it('filters custom fields with cf:field:value, also with spaces, parts and negation', async () => {
    h = await createHarness({ archive: 'builtin' });
    const cookie = await h.login();
    const local = h.ctx.archive() as LocalBackend;
    local.ensureDefaultLibrary();
    const add = async (name: string, lines: string[], hints: Record<string, unknown>) =>
      (await local.ingest(SYSTEM_SCOPE, { data: makePdf([lines]), filename: name }, 'upload', { skipAnalysis: true, ...hints })).documentId!;
    const types = {
      'Kunden Referenz': { dataType: 'string' },
      Betrag: { dataType: 'monetary' },
      Fällig: { dataType: 'date' },
      Bezahlt: { dataType: 'boolean' },
    };
    const eins = await add('eins.pdf', ['Gast Rechnung'], {
      title: 'Gast Rechnung',
      customFields: { 'Kunden Referenz': 'INV 2024 17', Betrag: 'EUR84.20', Fällig: '2024-04-15', Bezahlt: true },
      customFieldTypes: types,
    });
    const zwei = await add('zwei.pdf', ['Strom Rechnung'], {
      title: 'Strom Rechnung',
      customFields: { 'Kunden Referenz': 'Rechnung März 2024' },
      customFieldTypes: types,
    });
    const drei = await add('drei.pdf', ['Ohne Feld'], { title: 'Ohne Feld' });
    await h.engine.drain();
    const search = async (q: string) => {
      const res = (await h.inject({ method: 'GET', url: `/api/documents?q=${encodeURIComponent(q)}`, headers: { cookie } })).json() as DocumentListResponse;
      return { ids: res.results.map((d) => d.id).sort((a, b) => a - b), search: res.search ?? [] };
    };
    expect((await search('cf:"Kunden Referenz":"2024 17"')).ids).toEqual([eins]);
    expect((await search('cf:kunden:17')).ids).toEqual([eins]);
    expect((await search('cf:Kunden Referenz:17')).ids).toEqual([eins]);
    expect((await search('cf:"Kunden Referenz":"rechnung märz"')).ids).toEqual([zwei]);
    expect((await search('cf:Betrag:84')).ids).toEqual([eins]);
    expect((await search('cf:Fällig:2024')).ids).toEqual([eins]);
    expect((await search('cf:Bezahlt:true')).ids).toEqual([eins]);
    expect((await search('-cf:"Kunden Referenz":17')).ids).toEqual([zwei, drei]);
    expect((await search('cf:"Kunden Referenz":2024 cf:"Kunden Referenz":17')).ids).toEqual([eins]);
    const understood = await search('cf:kunden:17');
    expect(understood.search).toEqual([{ key: 'customField', field: 'kunden', value: '17', negate: false, matched: ['Kunden Referenz'] }]);
    const unknown = await search('cf:Nix:1');
    expect(unknown.ids).toEqual([]);
    expect(unknown.search[0]).toMatchObject({ key: 'customField', field: 'Nix', value: '1', problem: 'No custom field “Nix”' });
  });

  it('searches custom fields through Paperless-ngx, quoted, part and negated', async () => {
    h = await createHarness();
    const cookie = await h.login();
    const ref = h.paperless.addCustomField('Kunden Referenz', 'string');
    const status = h.paperless.addCustomField('Status', 'select', {
      select_options: [
        { id: 'open', label: 'Offen' },
        { id: 'done', label: 'Erledigt' },
      ],
      default_currency: null,
    });
    h.paperless.addDocument({
      id: 1,
      title: 'Gast Rechnung',
      content: 'Gast Rechnung',
      custom_fields: [
        { field: ref.id, value: 'INV 2024 17' },
        { field: status.id, value: 'done' },
      ],
    });
    h.paperless.addDocument({
      id: 2,
      title: 'Strom Rechnung',
      content: 'Strom Rechnung',
      custom_fields: [
        { field: ref.id, value: 'Rechnung März 2024' },
        { field: status.id, value: 'open' },
      ],
    });
    h.paperless.addDocument({ id: 3, title: 'Ohne Feld', content: 'Ohne Feld' });
    const search = async (q: string) => {
      const res = (await h.inject({ method: 'GET', url: `/api/documents?q=${encodeURIComponent(q)}`, headers: { cookie } })).json() as DocumentListResponse;
      return { ids: res.results.map((d) => d.id).sort((a, b) => a - b), search: res.search ?? [] };
    };
    expect((await search('cf:"Kunden Referenz":"2024 17"')).ids).toEqual([1]);
    expect((await search('cf:kunden:2024')).ids).toEqual([1, 2]);
    expect((await search('cf:Status:erled')).ids).toEqual([1]);
    expect((await search('cf:Status:offen')).ids).toEqual([2]);
    expect((await search('-cf:"Kunden Referenz":2024')).ids).toEqual([3]);
    const understood = await search('cf:Status:erled');
    expect(understood.search).toEqual([{ key: 'customField', field: 'Status', value: 'erled', negate: false, matched: ['Status'] }]);
  });

  it('says what Paperless-ngx cannot do', async () => {
    h = await createHarness();
    const cookie = await h.login();
    h.paperless.addDocument({ id: 1, title: 'Stromrechnung', content: 'Strom Rechnung Stadtwerke' });
    h.paperless.addDocument({ id: 2, title: 'Gasrechnung', content: 'Gas Rechnung Stadtwerke' });
    const res = (await h.inject({ method: 'GET', url: `/api/documents?q=${encodeURIComponent('-title:gas -werbung')}`, headers: { cookie } })).json() as DocumentListResponse;
    expect(res.search?.map((t) => t.problem)).toEqual(['With Paperless-ngx, words can only be left out next to words to search for', 'Leaving out title words needs the built-in archive']);
    const ok = (await h.inject({ method: 'GET', url: `/api/documents?q=${encodeURIComponent('rechnung -gas title:strom')}`, headers: { cookie } })).json() as DocumentListResponse;
    expect(ok.results.map((d) => d.id)).toEqual([1]);
  });
});
