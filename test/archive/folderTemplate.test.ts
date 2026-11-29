import { describe, expect, it } from 'vitest';
import { renderTemplate, safeSegment, type TemplateDocument } from '../../src/server/archive/folderTemplate.js';

const doc = (over: Partial<TemplateDocument> = {}): TemplateDocument => ({
  id: 42,
  title: 'Stromrechnung März',
  created: '2024-03-31',
  added: '2024-04-02T10:00:00.000Z',
  asn: 17,
  library: 'Familie',
  correspondent: 'Stadtwerke',
  documentType: 'Rechnung',
  storagePath: null,
  owner: 'anna',
  originalName: 'scan_0001.pdf',
  tags: ['Strom', 'Haus'],
  fields: { Betrag: 'EUR42.10' },
  ...over,
});

describe('folder templates', () => {
  it('fills the placeholders of Paperless-ngx', () => {
    expect(renderTemplate('{{ library }}/{{ correspondent }}/{{ created_year }}/{{ title }}', doc())).toEqual(['Familie', 'Stadtwerke', '2024', 'Stromrechnung März']);
    expect(renderTemplate('{{ created_year }}-{{ created_month }}-{{ created_day }} {{ document_type }} {{ asn }}', doc())).toEqual(['2024-03-31 Rechnung 0000017']);
    expect(renderTemplate('{{ created_month_name }}/{{ created_month_name_short }}/{{ added_year_short }}', doc())).toEqual(['March', 'Mar', '24']);
    expect(renderTemplate('{{ tag_list }}/{{ owner_username }}/{{ original_name }}/{{ doc_pk }}', doc())).toEqual(['Haus,Strom', 'anna', 'scan_0001', '0000042']);
    expect(renderTemplate("{{ custom_fields | get_cf_value('Betrag') }}/{{ custom_fields|get_cf_value(\"Fehlt\", 'leer') }}", doc())).toEqual(['EUR42.10', 'leer']);
    // The old single braces.
    expect(renderTemplate('{correspondent}/{title}', doc())).toEqual(['Stadtwerke', 'Stromrechnung März']);
  });

  it('writes "none" for what is missing and never lets a value open a folder', () => {
    // Without a document date the day it was added counts, as in Paperless-ngx.
    expect(renderTemplate('{{ correspondent }}/{{ created_year }}/{{ title }}', doc({ correspondent: null, created: null }))).toEqual(['none', '2024', 'Stromrechnung März']);
    expect(renderTemplate('{{ correspondent }}/{{ title }}', doc({ correspondent: 'A/B ../..', title: '../../etc/passwd' }))).toEqual(['A_B .._', '_.._etc_passwd']);
    expect(renderTemplate('{{ title }}', doc({ title: '  ' }))).toEqual(['document-42']);
    expect(renderTemplate('//{{ unknown }}//{{ title }}', doc())).toEqual(['Stromrechnung März']);
    expect(renderTemplate('', doc())).toEqual(['Stromrechnung März']);
  });

  it('makes names that work on every system', () => {
    expect(safeSegment('a:b*c?d"e<f>g|h')).toBe('a_b_c_d_e_f_g_h');
    expect(safeSegment(' ..x.. ')).toBe('x');
    expect(safeSegment('x'.repeat(300))).toHaveLength(120);
  });
});
