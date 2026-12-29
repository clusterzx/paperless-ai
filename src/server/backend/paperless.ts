/**
 * Companion mode: Paperless-ngx is the archive. Thin adapter from the DocumentBackend interface to
 * the Paperless-ngx REST API (PaperlessClient). Access scopes are not applied here – Paperless-AI
 * sees what its API token sees (one shared view, see docs/standalone/access-control.md §7).
 */
import { documentUrl, PaperlessClient } from '../paperless/client.js';
import type { Paginated } from '../paperless/types.js';
import type { AccessScope } from '../access/scope.js';
import { describeError } from '../util/http.js';
import type { MetadataCache } from './metadata.js';
import {
  ArchiveError,
  type ArchiveDocument,
  type BackendCapabilities,
  type BackendInfo,
  type CustomFieldCondition,
  type ChangeOrigin,
  type DocumentBackend,
  type DocumentFacets,
  type DocumentFilter,
  type DocumentListQuery,
  type DocumentPage,
  type DocumentPatch,
  type DocumentQuery,
  type DocumentQueryResult,
  type DocumentSearchQuery,
  type FileChecksums,
  type FileData,
  type IngestChannel,
  type IngestFile,
  type IngestHints,
  type IngestResult,
  type MetadataKind,
  type MetadataSource,
  type MetadataUpdate,
} from './types.js';
import fs from 'node:fs/promises';
import { splitWords } from '../../shared/searchSyntax.js';

/** A checked condition as the `custom_field_query` expression the Paperless-ngx API reads. */
function customFieldExpr(c: CustomFieldCondition): unknown {
  if ('and' in c) return ['AND', c.and.map(customFieldExpr)];
  if ('or' in c) return ['OR', c.or.map(customFieldExpr)];
  if ('not' in c) return ['NOT', customFieldExpr(c.not)];
  const tests = c.fields.map((field) => [field, c.op, c.value]);
  return tests.length === 1 ? tests[0] : ['OR', tests];
}

const CAPABILITIES: BackendCapabilities = Object.freeze({
  upload: 'forward',
  intakeChannels: [],
  fileVersions: false,
  libraries: false,
  fullChangeLog: false,
  trash: 'external',
  externalLink: true,
  manageMetadata: true,
}) as BackendCapabilities;

const ENDPOINT: Record<MetadataKind, string> = {
  tag: 'tags',
  correspondent: 'correspondents',
  documentType: 'document_types',
  customField: 'custom_fields',
};

/** Fields of list rows (no content – it is large). */
const LIST_FIELDS = ['id', 'title', 'created', 'modified', 'added', 'tags', 'correspondent', 'document_type', 'storage_path', 'owner', 'archive_serial_number', 'original_file_name', 'archived_file_name', 'mime_type', 'page_count', 'custom_fields', 'notes', 'versions'];
/** A SHA-256 checksum (Paperless-ngx ≥ 3.0; 2.x uses MD5, which is never taken for one). */
const SHA256 = /^[0-9a-f]{64}$/i;
const sha256Of = (v: unknown): string | null => (typeof v === 'string' && SHA256.test(v) ? v.toLowerCase() : null);
/** Above this many matches, filtered facets fall back to the unfiltered counts. */
const FACET_LIMIT = 20_000;
/** API version of Paperless-ngx 3.0 – the first with SHA-256 checksums (paperless-ngx#12432). */
const SHA256_API_VERSION = 10;
/** Checksum lookups sent to Paperless-ngx at the same time (its filter takes one checksum per request). */
const LOOKUP_CONCURRENCY = 8;

export interface PaperlessBackendOptions {
  url: string;
  token: string;
  publicUrl?: string;
  /** Metadata cache of the companion namespace (for names in upload hints). */
  metadata: () => MetadataCache;
}

export class PaperlessBackend implements DocumentBackend {
  readonly kind = 'paperless' as const;
  readonly label = 'Paperless-ngx';
  readonly capabilities = CAPABILITIES;
  readonly client: PaperlessClient;

  constructor(private readonly opts: PaperlessBackendOptions) {
    this.client = new PaperlessClient({ url: opts.url, token: opts.token });
  }

  async info(_scope: AccessScope): Promise<BackendInfo> {
    try {
      const c = await this.client.connect();
      return { kind: this.kind, label: this.label, connected: true, version: c.serverVersion, apiVersion: c.apiVersion, user: c.user };
    } catch (err) {
      return { kind: this.kind, label: this.label, connected: false, error: describeError(err) };
    }
  }

  // ---------------------------------------------------------------- documents

  listDocuments(_scope: AccessScope, q: DocumentListQuery = {}): Promise<ArchiveDocument[]> {
    return this.client.listDocuments({ ids: q.ids, tagsAny: q.tagsAny, tagsNone: q.tagsNone, ordering: q.ordering, fields: q.fields, pageSize: q.pageSize });
  }

  searchDocuments(_scope: AccessScope, q: DocumentSearchQuery): Promise<DocumentPage> {
    return this.client.searchDocuments(q);
  }

  async queryDocuments(_scope: AccessScope, q: DocumentQuery): Promise<DocumentQueryResult> {
    const limit = Math.min(Math.max(q.limit ?? 50, 1), 250);
    const page = q.cursor && /^p\d+$/.test(q.cursor) ? Number(q.cursor.slice(1)) : (q.page ?? 1);
    const query: Record<string, string | number | boolean> = {
      ...(await this.filterQuery(q.filter)),
      page,
      page_size: limit,
      fields: LIST_FIELDS.join(','),
    };
    const sort = q.sort ?? (q.filter.query ? 'relevance' : '-created');
    if (sort !== 'relevance') query.ordering = sort;
    const res = await this.client.req<Paginated<ArchiveDocument & { __search_hit__?: { highlights?: string } }>>('/documents/', { query });
    const snippets: Record<number, string> = {};
    for (const d of res.results) {
      const h = d.__search_hit__?.highlights;
      if (h) snippets[d.id] = h.replace(/<\/?span\b[^<>]*>/g, (m) => (m.startsWith('</') ? '</mark>' : '<mark>'));
      delete d.__search_hit__;
    }
    return { results: res.results, nextCursor: res.next ? `p${page + 1}` : null, count: res.count, snippets };
  }

  async facets(scope: AccessScope, filter: DocumentFilter): Promise<DocumentFacets> {
    const meta = this.opts.metadata();
    const snap = await meta.snapshot();
    const unfiltered = (total: number, approximate: boolean): DocumentFacets => ({
      tags: snap.tags.map((t) => ({ id: t.id, count: t.document_count ?? 0 })),
      correspondents: snap.correspondents.map((c) => ({ id: c.id, count: c.document_count ?? 0 })),
      documentTypes: snap.documentTypes.map((d) => ({ id: d.id, count: d.document_count ?? 0 })),
      total,
      ...(approximate ? { approximate: true } : {}),
    });
    const total = await this.countDocuments(scope, filter);
    if (isEmptyFilter(filter)) return unfiltered(total, false);
    if (total > FACET_LIMIT || total === 0) {
      return total === 0 ? { tags: [], correspondents: [], documentTypes: [], total: 0 } : unfiltered(total, true);
    }
    const ids = (
      await this.client.listAll<{ id: number }>('/documents/', { ...(await this.filterQuery(filter)), fields: 'id' }, 1000)
    ).map((d) => d.id);
    type Sel = { id: number; document_count: number }[];
    const sel = await this.client.req<{ selected_tags?: Sel; selected_correspondents?: Sel; selected_document_types?: Sel }>('/documents/selection_data/', {
      method: 'POST',
      body: { documents: ids },
    });
    const conv = (s: Sel | undefined) => (s ?? []).filter((x) => x.document_count > 0).map((x) => ({ id: x.id, count: x.document_count }));
    return { tags: conv(sel.selected_tags), correspondents: conv(sel.selected_correspondents), documentTypes: conv(sel.selected_document_types), total };
  }

  async countDocuments(_scope: AccessScope, filter: DocumentFilter = {}): Promise<number> {
    return this.client.count('/documents/', await this.filterQuery(filter));
  }

  async documentIds(_scope: AccessScope, filter: DocumentFilter = {}): Promise<number[]> {
    const docs = await this.client.listAll<{ id: number }>('/documents/', { ...(await this.filterQuery(filter)), fields: 'id', ordering: 'id' }, 1000);
    return docs.map((d) => d.id).sort((a, b) => a - b);
  }

  getDocument(_scope: AccessScope, id: number): Promise<ArchiveDocument> {
    return this.client.getDocument(id);
  }

  /**
   * SHA-256 from Paperless-ngx ≥ 3.0: the original from the newest entry of `versions` (in the
   * list, no request per document). The archived PDF only with `detail`, from the metadata, which
   * describes the newest version; used only when its original matches that entry.
   */
  async fileChecksums(_scope: AccessScope, docs: ArchiveDocument[], opts: { detail?: boolean } = {}): Promise<Map<number, FileChecksums>> {
    const out = new Map<number, FileChecksums>();
    const newerVersion = (d: ArchiveDocument) => (d.versions?.length ?? 0) > 1;
    for (const d of docs) {
      const original = sha256Of(d.versions?.[0]?.checksum);
      // Without an archived PDF /file sends the original; with versions it is not known which file of which version.
      const file = original && d.archived_file_name === null && !newerVersion(d) ? original : null;
      out.set(d.id, { original, archive: null, file });
    }
    // Paperless-ngx 2.x: the metadata has MD5 checksums – not worth a request.
    if (opts.detail && (await this.client.connect()).apiVersion >= SHA256_API_VERSION) {
      await Promise.all(
        docs.map(async (d) => {
          const meta = await this.client
            .req<{ original_checksum?: string | null; has_archive_version?: boolean; archive_checksum?: string | null }>(`/documents/${d.id}/metadata/`)
            .catch(() => null);
          const metaOriginal = sha256Of(meta?.original_checksum);
          const sums = out.get(d.id)!;
          // Without ?version= the metadata describes the newest version: taken when its original is the
          // one of the newest entry of `versions` (or no versions are known).
          if (!meta || !metaOriginal || (sums.original ? sums.original !== metaOriginal : newerVersion(d))) return;
          const archive = meta.has_archive_version ? sha256Of(meta.archive_checksum) : null;
          out.set(d.id, { original: metaOriginal, archive, file: meta.has_archive_version ? archive : metaOriginal });
        }),
      );
    }
    return out;
  }

  /**
   * Paperless-ngx's `checksum` filter, one request per checksum (it has no "one of"). It matches
   * Document.checksum – the first upload, not a newer version of the document.
   */
  async documentsBySha256(_scope: AccessScope, sha256: string[]): Promise<Map<string, number>> {
    await this.requireSha256();
    const out = new Map<string, number>();
    const queue = [...sha256];
    const worker = async () => {
      for (let h = queue.shift(); h !== undefined; h = queue.shift()) {
        const res = await this.client.req<Paginated<{ id: number }>>('/documents/', {
          query: { checksum__iexact: h, fields: 'id', ordering: 'id', page_size: 1 },
        });
        if (res.results[0]) out.set(h, res.results[0].id);
      }
    };
    await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, queue.length) }, worker));
    return out;
  }

  /** Paperless-ngx 2.x keeps MD5 checksums: a SHA-256 would find nothing, which a client must not take for "not there". */
  private async requireSha256(): Promise<void> {
    if ((await this.client.connect()).apiVersion < SHA256_API_VERSION) {
      throw new ArchiveError('Looking up documents by SHA-256 needs Paperless-ngx 3.0 or newer (older versions keep MD5 checksums)', 409, 'not_supported_by_backend');
    }
  }

  /** Paperless-ngx ≥ 1.13 answers the next free ASN; older versions: the highest one plus one. */
  async nextAsn(): Promise<number> {
    try {
      const n = await this.client.req<number>('/documents/next_asn/');
      if (typeof n === 'number' && Number.isFinite(n)) return n;
    } catch {
      /* fall back below */
    }
    const res = await this.client.req<Paginated<{ archive_serial_number: number | null }>>('/documents/', {
      query: { ordering: '-archive_serial_number', page_size: 1, fields: 'archive_serial_number', archive_serial_number__isnull: 0 },
    });
    return (res.results[0]?.archive_serial_number ?? 0) + 1;
  }

  updateDocument(_scope: AccessScope, id: number, patch: DocumentPatch, _origin: ChangeOrigin): Promise<ArchiveDocument> {
    const { library_id: _library, ...rest } = patch;
    return this.client.updateDocument(id, rest);
  }

  async deleteDocument(_scope: AccessScope, id: number, _origin: ChangeOrigin): Promise<void> {
    await this.client.req(`/documents/${id}/`, { method: 'DELETE', responseType: 'text' });
  }

  async download(_scope: AccessScope, id: number, opts: { original: boolean; version?: number; signal?: AbortSignal }): Promise<FileData> {
    const res = await this.client.download(id, opts.original, opts.signal);
    return { data: res.data, contentType: res.contentType, filename: res.filename ?? null };
  }

  thumbnail(_scope: AccessScope, id: number): Promise<FileData> {
    return this.client.thumbnail(id);
  }

  documentLink(id: number): string {
    return documentUrl(this.opts.publicUrl || this.opts.url, id);
  }

  /** Upload to Paperless-ngx (post_document); the document arrives later through the webhook or the scan. */
  async ingest(_scope: AccessScope, file: IngestFile, _channel: IngestChannel, hints: IngestHints): Promise<IngestResult> {
    const data = file.data ?? (file.path ? await fs.readFile(file.path) : null);
    if (!data) return { status: 'rejected', reason: 'No file content' };
    const meta = this.opts.metadata();
    const form = new FormData();
    form.append('document', new Blob([data], { type: file.mimeType || 'application/octet-stream' }), file.filename);
    if (hints.title) form.append('title', hints.title);
    if (hints.created) form.append('created', hints.created);
    if (hints.archiveSerialNumber != null) form.append('archive_serial_number', String(hints.archiveSerialNumber));
    if (hints.correspondent) {
      const r = await meta.resolveCorrespondent(hints.correspondent, true);
      if (r.id != null) form.append('correspondent', String(r.id));
    }
    if (hints.documentType) {
      const r = await meta.resolveDocumentType(hints.documentType, true);
      if (r.id != null) form.append('document_type', String(r.id));
    }
    if (hints.tags?.length) {
      const r = await meta.resolveTags(hints.tags, true);
      for (const id of r.ids) form.append('tags', String(id));
    }
    const res = await this.client.req<unknown>('/documents/post_document/', { method: 'POST', body: form, timeoutMs: 300_000 });
    const taskId = typeof res === 'string' ? res : typeof (res as { task_id?: unknown })?.task_id === 'string' ? (res as { task_id: string }).task_id : undefined;
    return { status: 'forwarded', taskId };
  }

  // ---------------------------------------------------------------- metadata

  async metadataScopes(): Promise<(number | null)[]> {
    return [null];
  }

  metadataSource(): MetadataSource {
    return this.client;
  }

  async updateMetadata(_scope: AccessScope, kind: MetadataKind, id: number, update: MetadataUpdate): Promise<void> {
    const body: Record<string, unknown> = {};
    if (update.name !== undefined) body.name = update.name;
    if (kind === 'tag' && update.color !== undefined && update.color !== null) body.color = update.color;
    if (kind === 'tag' && update.parent !== undefined) body.parent = update.parent;
    if (!Object.keys(body).length) return;
    await this.client.req(`/${ENDPOINT[kind]}/${id}/`, { method: 'PATCH', body });
    this.opts.metadata().invalidate();
  }

  async deleteMetadata(_scope: AccessScope, kind: MetadataKind, id: number): Promise<void> {
    await this.client.req(`/${ENDPOINT[kind]}/${id}/`, { method: 'DELETE', responseType: 'text' });
    this.opts.metadata().invalidate();
  }

  metadataLibrary(): number | null {
    return null;
  }

  // ---------------------------------------------------------------- helpers

  /** Paperless-ngx query parameters for a structured filter. */
  async filterQuery(f: DocumentFilter): Promise<Record<string, string | number | boolean>> {
    const q: Record<string, string | number | boolean> = {};
    const list = (v: number[]) => v.join(',');
    if (f.ids?.length) q.id__in = list(f.ids);
    if (f.tagsAny?.length) q.tags__id__in = list(f.tagsAny);
    if (f.tagsAll?.length) q.tags__id__all = list(f.tagsAll);
    if (f.tagsNone?.length) q.tags__id__none = list(f.tagsNone);
    if (f.tagged !== undefined) q.is_tagged = String(f.tagged);
    if (f.correspondent === null) q.correspondent__isnull = true;
    else if (f.correspondent !== undefined) q.correspondent__id = f.correspondent;
    if (f.correspondents?.length) q.correspondent__id__in = list(f.correspondents);
    if (f.documentType === null) q.document_type__isnull = true;
    else if (f.documentType !== undefined) q.document_type__id = f.documentType;
    if (f.documentTypes?.length) q.document_type__id__in = list(f.documentTypes);
    if (f.storagePath === null) q.storage_path__isnull = true;
    else if (f.storagePath !== undefined) q.storage_path__id = f.storagePath;
    else if (f.storagePaths?.length) q.storage_path__id__in = f.storagePaths.join(',');
    if (f.owner === null) q.owner__isnull = true;
    else if (f.owner !== undefined) q.owner__id = f.owner;
    const v = this.client.negotiatedVersion ?? 9;
    const createdKey = v >= 9 ? 'created' : 'created__date';
    if (f.createdFrom) q[`${createdKey}__gte`] = f.createdFrom;
    if (f.createdTo) q[`${createdKey}__lte`] = f.createdTo;
    if (f.createdYear) q.created__year = f.createdYear;
    if (f.createdMonth) q.created__month = f.createdMonth;
    if (f.addedFrom) q.added__date__gte = f.addedFrom;
    if (f.addedTo) q.added__date__lte = f.addedTo;
    if (f.modifiedFrom) q.modified__gte = f.modifiedFrom;
    if (f.sha256) {
      await this.requireSha256();
      q.checksum__iexact = f.sha256;
    }
    // Words to leave out: Paperless-ngx's full text search understands NOT (next to other words).
    const exclude = splitWords(f.notQuery ?? '').map((w) => {
      const plain = w.value.replace(/["()]/g, '').trim();
      return w.quoted ? `"${plain}"` : plain;
    });
    if (f.query?.trim()) q.query = [f.query.trim(), ...exclude.filter((w) => /[^"]/.test(w)).map((w) => `NOT ${w}`)].join(' ');
    if (f.partQuery?.trim()) q[v >= 10 ? 'text' : 'title_content'] = f.partQuery.trim();
    // "Contains" there: the words stay together with or without quotes, which are not part of the text.
    if (f.titleQuery) q.title__icontains = f.titleQuery.replace(/"/g, '');
    if (f.contentQuery) q.content__icontains = f.contentQuery.replace(/"/g, '');
    if (f.correspondentsNone?.length) q.correspondent__id__none = list(f.correspondentsNone);
    if (f.documentTypesNone?.length) q.document_type__id__none = list(f.documentTypesNone);
    if (f.asn !== undefined) q.archive_serial_number = f.asn;
    const cfParts: unknown[] = [];
    if (f.customFields?.length) {
      const op = { exists: 'exists', eq: 'exact', gte: 'gte', lte: 'lte', contains: 'icontains' } as const;
      for (const c of f.customFields) cfParts.push([c.field, op[c.op], c.op === 'exists' ? true : c.value]);
    }
    if (f.customFieldQuery) cfParts.push(customFieldExpr(f.customFieldQuery));
    if (cfParts.length) q.custom_field_query = JSON.stringify(cfParts.length === 1 ? cfParts[0] : ['AND', cfParts]);
    return q;
  }
}

export function isEmptyFilter(f: DocumentFilter): boolean {
  return !Object.values(f).some((v) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0));
}
