/**
 * In-memory fake of the Paperless-ngx REST API (the subset used by the client).
 *
 * - token authentication (`Authorization: Token …`)
 * - API version negotiation via the Accept header (406 outside [minVersion, maxVersion])
 * - paginated lists without the `all` field for API ≥ 10
 * - document PATCH with `created` (API ≥ 9) vs `created_date` (API < 9)
 * - 400 on duplicate names when creating tags/correspondents/document types/custom fields
 * - every request is recorded for assertions
 */
import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export interface MockPaperlessOptions {
  token?: string;
  /** Highest API version the server accepts (3.x: 10, 2.16–2.20: 9, 2.14: 7). */
  maxVersion?: number;
  /** Lowest API version the server accepts (3.x: 9). */
  minVersion?: number;
  /** Version used when the client does not ask for one. Defaults to minVersion. */
  defaultVersion?: number;
  /** Value of the X-Version response header. */
  serverVersion?: string;
  user?: { id: number; username: string; is_superuser?: boolean };
  /** Lists the API user may not read (HTTP 403), like without the view permission. */
  forbidden?: ('correspondents' | 'document_types' | 'custom_fields')[];
}

export interface MockDoc {
  id: number;
  title: string;
  content: string;
  tags: number[];
  correspondent: number | null;
  document_type: number | null;
  /** Date part (YYYY-MM-DD). */
  created: string;
  modified: string;
  added: string;
  custom_fields: { field: number; value: unknown }[];
  user_can_change: boolean;
  original_file_name: string | null;
  owner: number | null;
  storage_path: number | null;
  page_count: number | null;
  /** The uploaded file (default: a small PDF). */
  file: { data: Buffer; contentType: string };
  /** The archived PDF Paperless created (none for documents it did not convert). */
  archive: Buffer | null;
  archive_serial_number: number | null;
  /** View / change permissions (returned with `full_perms=true`). */
  permissions: { view: { users: number[]; groups: number[] }; change: { users: number[]; groups: number[] } };
  notes: { id: number; note: string; created: string; user: number | null }[];
  /** Versions uploaded with update_version (Paperless-ngx with document versions), oldest first. */
  versions: { id: number; label: string | null; data: Buffer; added: string; content: string }[];
  /** Paperless-ngx ≥ 3.0: documents with the same checksum (it consumes duplicates and flags them). */
  duplicate_documents: number[];
}

/** A consumption task (post_document) as /api/tasks/ reports it. */
export interface MockTask {
  task_id: string;
  task_file_name: string;
  status: 'PENDING' | 'STARTED' | 'SUCCESS' | 'FAILURE' | 'REVOKED';
  result: string | null;
  /** The document it made (SUCCESS). */
  documentId: number | null;
}

/** What the mock "reads" from an uploaded version unless `versionText` says otherwise. */
export const VERSION_TEXT = 'Text that Paperless-ngx read from the PDF of the new version';

/** A tiny but valid-looking PDF for download tests. */
export const SAMPLE_PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');

export interface MockNamed {
  id: number;
  name: string;
  matching_algorithm?: number;
  color?: string;
  /** Like Paperless: the creating user unless `owner` is sent explicitly. */
  owner?: number | null;
  /** Storage paths: the path template. */
  path?: string;
  is_inbox_tag?: boolean;
  parent?: number | null;
}

export interface MockCustomField {
  id: number;
  name: string;
  data_type: string;
  extra_data?: Record<string, unknown> | null;
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: http.IncomingHttpHeaders;
  body: unknown;
  version: number;
}

export interface InterceptResult {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

type Collection = 'tags' | 'correspondents' | 'document_types' | 'custom_fields';

const BASE_TIME = Date.UTC(2024, 0, 1, 12, 0, 0);

export class MockPaperless {
  readonly token: string;
  /** Content type of thumbnails (a broken server or proxy may send something else). */
  thumbContentType = 'image/webp';
  maxVersion: number;
  minVersion: number;
  defaultVersion: number;
  serverVersion: string;
  user: { id: number; username: string; is_superuser?: boolean };
  /** Checksum algorithm of the metadata endpoint: current Paperless-ngx SHA-256, older versions MD5. */
  checksums: 'sha256' | 'md5' = 'sha256';

  readonly docs = new Map<number, MockDoc>();
  readonly tags = new Map<number, MockNamed>();
  readonly correspondents = new Map<number, MockNamed>();
  readonly documentTypes = new Map<number, MockNamed>();
  readonly storagePaths = new Map<number, MockNamed>();
  /** Paperless users; `null` = the API user may not view users (403). */
  users: { id: number; username: string; is_superuser?: boolean }[] | null = [];
  groups: { id: number; name: string; users?: number[] }[] = [];
  /** Lists of objects the migration does not transfer (workflows, mail accounts …). */
  readonly extras: Record<'workflows' | 'mail_accounts' | 'mail_rules' | 'saved_views' | 'share_links', unknown[]> = {
    workflows: [],
    mail_accounts: [],
    mail_rules: [],
    saved_views: [],
    share_links: [],
  };
  readonly customFields = new Map<number, MockCustomField>();
  readonly requests: RecordedRequest[] = [];
  /** Optional hook to fake errors / slow responses for specific requests. */
  intercept: ((req: RecordedRequest) => InterceptResult | undefined | Promise<InterceptResult | undefined>) | null = null;

  private server: http.Server | null = null;
  private nextId = 1000;
  private clock = 0;

  /** Files received through post_document. */
  readonly uploads: { documentId: number; filename: string; size: number }[] = [];
  /** Consumption tasks of post_document, by task id. */
  readonly tasks = new Map<string, MockTask>();
  /**
   * What the consumer does with an upload: `consume` (default, at once), `pending` (the task waits –
   * finish it with `finishTask`) or a failure message.
   */
  consume: (filename: string) => 'consume' | 'pending' | { fail: string } = () => 'consume';
  /** PAPERLESS_CONSUMER_DELETE_DUPLICATES: a duplicate fails instead of being consumed and flagged. */
  deleteDuplicates = false;
  private nextTaskId = 1;
  /** Document versions (update_version, versions in the document); false: an older Paperless-ngx without them. */
  documentVersions = true;
  /** The text Paperless-ngx reads from an uploaded version (it runs pdftotext on the PDF). */
  versionText: (data: Buffer) => string = () => VERSION_TEXT;
  private nextVersionId = 50_000;

  constructor(opts: MockPaperlessOptions = {}) {
    this.token = opts.token ?? 'test-token';
    this.maxVersion = opts.maxVersion ?? 10;
    this.minVersion = opts.minVersion ?? 1;
    this.defaultVersion = opts.defaultVersion ?? this.minVersion;
    this.serverVersion = opts.serverVersion ?? (this.maxVersion >= 10 ? '3.0.0' : this.maxVersion >= 9 ? '2.20.0' : '2.14.7');
    this.user = opts.user ?? { id: 3, username: 'paperless-ai', is_superuser: false };
    this.forbidden = new Set(opts.forbidden ?? []);
  }

  /** Lists that answer 403 (can be changed during a test). */
  forbidden: Set<string>;

  // ------------------------------------------------------------------ lifecycle

  get url(): string {
    const addr = this.server?.address() as AddressInfo | null;
    if (!addr) throw new Error('Mock Paperless server not started');
    return `http://127.0.0.1:${addr.port}`;
  }

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => {
      void this.handle(req, res).catch((err) => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ detail: String(err) }));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    return this;
  }

  async close(): Promise<void> {
    const s = this.server;
    this.server = null;
    if (!s) return;
    s.closeAllConnections?.();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  // ------------------------------------------------------------------ seeding & inspection

  private tick(): string {
    this.clock++;
    return new Date(BASE_TIME + this.clock * 1000).toISOString();
  }

  addDocument(d: Partial<MockDoc> & { id?: number }): MockDoc {
    const id = d.id ?? this.nextId++;
    const now = this.tick();
    const doc: MockDoc = {
      id,
      title: d.title ?? `Document ${id}`,
      content: d.content ?? '',
      tags: d.tags ?? [],
      correspondent: d.correspondent ?? null,
      document_type: d.document_type ?? null,
      created: d.created ?? '2024-01-01',
      modified: d.modified ?? now,
      added: d.added ?? now,
      custom_fields: d.custom_fields ?? [],
      user_can_change: d.user_can_change ?? true,
      original_file_name: d.original_file_name ?? `${id}.pdf`,
      owner: d.owner === undefined ? this.user.id : d.owner,
      storage_path: d.storage_path ?? null,
      page_count: d.page_count ?? 1,
      file: d.file ?? { data: SAMPLE_PDF, contentType: 'application/pdf' },
      archive: d.archive ?? null,
      archive_serial_number: d.archive_serial_number ?? null,
      permissions: d.permissions ?? { view: { users: [], groups: [] }, change: { users: [], groups: [] } },
      notes: d.notes ?? [],
      versions: d.versions ?? [],
      duplicate_documents: d.duplicate_documents ?? [],
    };
    this.docs.set(id, doc);
    return doc;
  }

  /** Paperless-ngx ≥ 3.0 consumes duplicates and lists them in `duplicate_documents`. */
  flagsDuplicates(): boolean {
    return Number(this.serverVersion.split('.')[0]) >= 3;
  }

  /** A waiting consumption task (`consume` answered `pending`) consumes the file now. */
  finishTask(taskId: string, filename = 'upload.pdf'): MockDoc {
    const task = this.tasks.get(taskId)!;
    const doc = this.addDocument({ title: filename.replace(/\.[^.]+$/, ''), original_file_name: filename });
    Object.assign(task, { status: 'SUCCESS', result: `Success. New document id ${doc.id} created`, documentId: doc.id });
    return doc;
  }

  /** The text Paperless-ngx shows for a document: the one of its newest version. */
  contentOf(id: number): string {
    const doc = this.docs.get(id)!;
    return doc.versions.at(-1)?.content ?? doc.content;
  }

  /** Change a document "from the Paperless UI" (bumps `modified`). */
  editDocument(id: number, patch: Partial<MockDoc>): MockDoc {
    const doc = this.docs.get(id);
    if (!doc) throw new Error(`No document ${id}`);
    Object.assign(doc, patch, { modified: this.tick() });
    return doc;
  }

  deleteDocument(id: number): void {
    this.docs.delete(id);
  }

  private addNamed(map: Map<number, MockNamed>, name: string, id?: number, extra: Partial<MockNamed> = {}): MockNamed {
    const item: MockNamed = { id: id ?? this.nextId++, name, matching_algorithm: 1, ...extra };
    map.set(item.id, item);
    return item;
  }

  addTag(name: string, id?: number): MockNamed {
    return this.addNamed(this.tags, name, id, { color: '#a6cee3' });
  }

  addCorrespondent(name: string, id?: number): MockNamed {
    return this.addNamed(this.correspondents, name, id);
  }

  addDocumentType(name: string, id?: number): MockNamed {
    return this.addNamed(this.documentTypes, name, id);
  }

  addStoragePath(name: string, id?: number): MockNamed {
    return this.addNamed(this.storagePaths, name, id);
  }

  addCustomField(name: string, dataType: string, extra: Record<string, unknown> | null = null, id?: number): MockCustomField {
    const f: MockCustomField = { id: id ?? this.nextId++, name, data_type: dataType, extra_data: extra };
    this.customFields.set(f.id, f);
    return f;
  }

  tagByName(name: string): MockNamed | undefined {
    return [...this.tags.values()].find((t) => t.name.toLowerCase() === name.toLowerCase());
  }

  correspondentByName(name: string): MockNamed | undefined {
    return [...this.correspondents.values()].find((t) => t.name.toLowerCase() === name.toLowerCase());
  }

  documentTypeByName(name: string): MockNamed | undefined {
    return [...this.documentTypes.values()].find((t) => t.name.toLowerCase() === name.toLowerCase());
  }

  customFieldByName(name: string): MockCustomField | undefined {
    return [...this.customFields.values()].find((t) => t.name.toLowerCase() === name.toLowerCase());
  }

  /** Recorded requests filtered by method and (exact or regex) path. */
  calls(method: string, path?: string | RegExp): RecordedRequest[] {
    return this.requests.filter(
      (r) => r.method === method && (path === undefined || (typeof path === 'string' ? r.path === path : path.test(r.path))),
    );
  }

  patches(id?: number): RecordedRequest[] {
    return this.calls('PATCH', id === undefined ? /^\/api\/documents\/\d+\/$/ : `/api/documents/${id}/`);
  }

  clearRequests(): void {
    this.requests.length = 0;
  }

  // ------------------------------------------------------------------ request handling

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const u = new URL(req.url ?? '/', 'http://localhost');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rawBuffer = Buffer.concat(chunks);
    const raw = String(req.headers['content-type'] ?? '').startsWith('multipart/') ? '' : rawBuffer.toString('utf8');
    let body: unknown = undefined;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const accept = String(req.headers.accept ?? '');
    const vMatch = /version=(\d+)/.exec(accept);
    const requested = vMatch ? Number(vMatch[1]) : null;
    const version = requested ?? this.defaultVersion;
    const record: RecordedRequest = {
      method: req.method ?? 'GET',
      path: u.pathname,
      query: Object.fromEntries(u.searchParams.entries()),
      headers: req.headers,
      body,
      version,
    };
    this.requests.push(record);

    const send = (status: number, payload: unknown, headers: Record<string, string> = {}) => {
      const isBuffer = Buffer.isBuffer(payload);
      res.writeHead(status, {
        'Content-Type': isBuffer ? 'image/webp' : 'application/json',
        'X-Api-Version': String(this.maxVersion),
        'X-Version': this.serverVersion,
        ...headers,
      });
      res.end(isBuffer ? payload : payload === undefined ? '' : JSON.stringify(payload));
    };

    if (req.headers.authorization !== `Token ${this.token}`) return send(401, { detail: 'Invalid token.' });
    if (requested !== null && (requested > this.maxVersion || requested < this.minVersion)) {
      return send(406, { detail: 'Invalid version in "Accept" header.' });
    }
    if (this.intercept) {
      const r = await this.intercept(record);
      if (r) return send(r.status, r.body, r.headers);
    }

    const path = u.pathname;
    const q = u.searchParams;
    let m: RegExpExecArray | null;

    if (path === '/api/ui_settings/' && record.method === 'GET') {
      return send(200, { user: this.user, settings: { version: this.serverVersion }, permissions: [] });
    }
    if (path === '/api/statistics/' && record.method === 'GET') {
      return send(200, {
        documents_total: this.docs.size,
        documents_inbox: 0,
        tag_count: this.tags.size,
        correspondent_count: this.correspondents.size,
        document_type_count: this.documentTypes.size,
      });
    }
    if (path === '/api/documents/' && record.method === 'GET') return send(200, this.listDocuments(q, version, u));
    if (path === '/api/storage_paths/' && record.method === 'GET') {
      const items = [...this.storagePaths.values()].sort((a, b) => a.name.localeCompare(b.name));
      return send(200, this.paginate(items, q, version, u, items.map((i) => i.id)));
    }
    if (path === '/api/groups/' && record.method === 'GET') return send(200, this.paginate(this.groups, q, version, u, this.groups.map((g) => g.id)));
    if ((m = /^\/api\/(workflows|mail_accounts|mail_rules|saved_views|share_links)\/$/.exec(path)) && record.method === 'GET') {
      const items = this.extras[m[1] as keyof MockPaperless['extras']];
      return send(200, this.paginate(items, q, version, u, items.map((_, i) => i + 1)));
    }
    if ((m = /^\/api\/documents\/(\d+)\/metadata\/$/.exec(path)) && record.method === 'GET') {
      const doc = this.docs.get(Number(m[1]));
      if (!doc) return send(404, { detail: 'Not found.' });
      // Paperless-ngx 2.x reports SHA-256; older versions (and their documents) MD5.
      const sum = (b: Buffer) => createHash(this.checksums).update(b).digest('hex');
      return send(200, {
        original_checksum: sum(doc.file.data),
        original_size: doc.file.data.length,
        original_mime_type: doc.file.contentType,
        original_filename: doc.original_file_name,
        has_archive_version: Boolean(doc.archive),
        archive_checksum: doc.archive ? sum(doc.archive) : null,
        archive_size: doc.archive?.length ?? null,
      });
    }
    if ((m = /^\/api\/documents\/(\d+)\/notes\/$/.exec(path)) && record.method === 'GET') {
      const doc = this.docs.get(Number(m[1]));
      if (!doc) return send(404, { detail: 'Not found.' });
      return send(200, doc.notes);
    }
    if (path === '/api/users/' && record.method === 'GET') {
      if (!this.users) return send(403, { detail: 'You do not have permission to perform this action.' });
      return send(200, this.paginate(this.users, q, version, u, this.users.map((i) => i.id)));
    }
    if (path === '/api/documents/post_document/' && record.method === 'POST') {
      const form = await new Request('http://mock/', { method: 'POST', headers: { 'content-type': String(req.headers['content-type'] ?? '') }, body: rawBuffer }).formData();
      const file = form.get('document');
      if (!(file instanceof Blob)) return send(400, { document: ['No file was submitted.'] });
      const data = Buffer.from(await file.arrayBuffer());
      const name = (file as File).name || 'upload.pdf';
      const taskId = `task-${this.nextTaskId++}`;
      const task: MockTask = { task_id: taskId, task_file_name: name, status: 'PENDING', result: null, documentId: null };
      this.tasks.set(taskId, task);
      const outcome = this.consume(name);
      if (outcome === 'pending') return send(200, taskId);
      if (typeof outcome === 'object') {
        Object.assign(task, { status: 'FAILURE', result: outcome.fail });
        return send(200, taskId);
      }
      const sum = (b: Buffer) => createHash('sha256').update(b).digest('hex');
      const same = [...this.docs.values()].filter((d) => sum(d.file.data) === sum(data));
      // Paperless-ngx 3.x consumes duplicates and flags them; before (or with DELETE_DUPLICATES) it refuses them.
      if (same.length && (this.deleteDuplicates || !this.flagsDuplicates())) {
        Object.assign(task, { status: 'FAILURE', result: `Not consuming ${name}: It is a duplicate of ${same[0].title} (#${same[0].id}).` });
        return send(200, taskId);
      }
      const doc = this.addDocument({
        duplicate_documents: same.map((d) => d.id),
        title: String(form.get('title') ?? name.replace(/\.[^.]+$/, '')),
        content: '',
        tags: form.getAll('tags').map((t) => Number(t)),
        correspondent: form.get('correspondent') ? Number(form.get('correspondent')) : null,
        document_type: form.get('document_type') ? Number(form.get('document_type')) : null,
        created: form.get('created') ? String(form.get('created')).slice(0, 10) : undefined,
        original_file_name: name,
        file: { data, contentType: file.type || 'application/pdf' },
      });
      for (const d of same) d.duplicate_documents.push(doc.id);
      this.uploads.push({ documentId: doc.id, filename: name, size: data.length });
      Object.assign(task, { status: 'SUCCESS', result: `Success. New document id ${doc.id} created`, documentId: doc.id });
      return send(200, taskId);
    }
    if (path === '/api/tasks/' && record.method === 'GET') {
      const wanted = q.get('task_id');
      const list = [...this.tasks.values()].filter((t) => !wanted || t.task_id === wanted);
      // Not paginated. API 10: related_document_ids; before: related_document (a string).
      return send(
        200,
        list.map((t) => ({
          id: Number(t.task_id.replace(/\D/g, '')),
          task_id: t.task_id,
          task_file_name: t.task_file_name,
          type: 'file',
          status: t.status,
          result: t.result,
          acknowledged: false,
          ...(version >= 10
            ? { related_document_ids: t.documentId != null ? [t.documentId] : [] }
            : { related_document: t.documentId != null ? String(t.documentId) : null }),
        })),
      );
    }
    if ((m = /^\/api\/documents\/(\d+)\/update_version\/$/.exec(path)) && record.method === 'POST' && this.documentVersions) {
      const doc = this.docs.get(Number(m[1]));
      if (!doc) return send(404, { detail: 'No Document matches the given query.' });
      const form = await new Request('http://mock/', { method: 'POST', headers: { 'content-type': String(req.headers['content-type'] ?? '') }, body: rawBuffer }).formData();
      const file = form.get('document');
      if (!(file instanceof Blob)) return send(400, { document: ['No file was submitted.'] });
      const label = form.get('version_label');
      if (typeof label === 'string' && label.length > 64) return send(400, { version_label: ['Ensure this field has no more than 64 characters.'] });
      // Consumed at once: the version is there and the root document counts as modified.
      const id = this.nextVersionId++;
      const data = Buffer.from(await file.arrayBuffer());
      doc.versions.push({ id, label: typeof label === 'string' && label.trim() ? label.trim() : null, data, added: this.tick(), content: this.versionText(data) });
      doc.modified = this.tick();
      return send(200, `version-task-${id}`);
    }
    if ((m = /^\/api\/documents\/(\d+)\/versions\/(\d+)\/$/.exec(path)) && record.method === 'DELETE' && this.documentVersions) {
      const doc = this.docs.get(Number(m[1]));
      const index = doc?.versions.findIndex((v) => v.id === Number(m![2])) ?? -1;
      if (!doc || index < 0) return send(404, { detail: 'Not found.' });
      doc.versions.splice(index, 1);
      doc.modified = this.tick();
      return send(200, { result: 'OK', current_version_id: doc.versions.at(-1)?.id ?? doc.id });
    }
    if (path === '/api/documents/selection_data/' && record.method === 'POST') {
      const ids = new Set(((body as { documents?: number[] })?.documents ?? []).map(Number));
      const docs = [...this.docs.values()].filter((d) => ids.has(d.id));
      const count = (items: Iterable<{ id: number }>, has: (d: MockDoc, id: number) => boolean) =>
        [...items].map((i) => ({ id: i.id, document_count: docs.filter((d) => has(d, i.id)).length }));
      return send(200, {
        selected_tags: count(this.tags.values(), (d, id) => d.tags.includes(id)),
        selected_correspondents: count(this.correspondents.values(), (d, id) => d.correspondent === id),
        selected_document_types: count(this.documentTypes.values(), (d, id) => d.document_type === id),
        selected_storage_paths: [],
        selected_custom_fields: [],
      });
    }
    if ((m = /^\/api\/documents\/(\d+)\/$/.exec(path))) {
      const doc = this.docs.get(Number(m[1]));
      if (!doc) return send(404, { detail: 'No Document matches the given query.' });
      if (record.method === 'GET') return send(200, this.serialize(doc, version));
      if (record.method === 'PATCH') return this.patchDocument(doc, body as Record<string, unknown>, version, send);
      if (record.method === 'DELETE') {
        this.deleteDocument(doc.id);
        return send(204, undefined);
      }
    }
    if ((m = /^\/api\/documents\/(\d+)\/download\/$/.exec(path)) && record.method === 'GET') {
      const doc = this.docs.get(Number(m[1]));
      if (!doc) return send(404, { detail: 'Not found.' });
      const disposition = (name: string) => ({ 'Content-Disposition': `attachment; filename="${name}"` });
      const base = (doc.original_file_name ?? `document-${doc.id}.pdf`).replace(/\.[^.]+$/, '');
      // The newest version is the document's file now.
      const newest = doc.versions.at(-1);
      if (newest) return send(200, newest.data, { 'Content-Type': 'application/pdf', ...disposition(`${base}.pdf`) });
      if (q.get('original') === 'true' || !doc.archive) {
        return send(200, doc.file.data, { 'Content-Type': doc.file.contentType, ...disposition(doc.original_file_name ?? `document-${doc.id}.pdf`) });
      }
      return send(200, doc.archive, { 'Content-Type': 'application/pdf', ...disposition(`${base}.pdf`) });
    }
    if ((m = /^\/api\/documents\/(\d+)\/thumb\/$/.exec(path)) && record.method === 'GET') {
      if (!this.docs.has(Number(m[1]))) return send(404, { detail: 'Not found.' });
      // As Paperless-ngx 3.5 (DRF content negotiation): only */* gets the image (#1039).
      if (accept && !accept.split(',').some((a) => a.trim().startsWith('*/*'))) return send(406, { detail: 'Could not satisfy the request Accept header.' });
      return send(200, Buffer.from(`THUMB-${m[1]}`), { 'Content-Type': this.thumbContentType });
    }
    if ((m = /^\/api\/(tags|correspondents|document_types|custom_fields)\/$/.exec(path))) {
      const collection = m[1] as Collection;
      if (this.forbidden.has(collection)) return send(403, { detail: 'You do not have permission to perform this action.' });
      if (record.method === 'GET') return send(200, this.listCollection(collection, q, version, u));
      if (record.method === 'POST') return this.create(collection, body as Record<string, unknown>, send);
    }
    if ((m = /^\/api\/(tags|correspondents|document_types|custom_fields)\/(\d+)\/$/.exec(path))) {
      const collection = m[1] as Collection;
      const map = this.collection(collection);
      const item = map.get(Number(m[2]));
      if (!item) return send(404, { detail: 'Not found.' });
      if (record.method === 'PATCH') {
        const b = (body ?? {}) as Record<string, unknown>;
        if (typeof b.name === 'string') {
          if ([...map.values()].some((i) => i.id !== item.id && i.name.toLowerCase() === (b.name as string).toLowerCase())) {
            return send(400, { error: 'Object violates owner / name unique constraint' });
          }
          item.name = b.name;
        }
        if (typeof b.color === 'string') (item as MockNamed).color = b.color;
        return send(200, { ...item, document_count: this.documentCount(collection, item.id) });
      }
      if (record.method === 'DELETE') {
        map.delete(item.id);
        for (const d of this.docs.values()) {
          if (collection === 'tags') d.tags = d.tags.filter((t) => t !== item.id);
          if (collection === 'correspondents' && d.correspondent === item.id) d.correspondent = null;
          if (collection === 'document_types' && d.document_type === item.id) d.document_type = null;
          if (collection === 'custom_fields') d.custom_fields = d.custom_fields.filter((f) => f.field !== item.id);
        }
        return send(204, undefined);
      }
    }
    return send(404, { detail: 'Not found.' });
  }

  private paginate<T>(items: T[], q: URLSearchParams, version: number, u: URL, ids: number[]) {
    const pageSize = Math.max(1, Number(q.get('page_size') ?? 25));
    const page = Math.max(1, Number(q.get('page') ?? 1));
    const start = (page - 1) * pageSize;
    const results = items.slice(start, start + pageSize);
    const link = (p: number) => {
      const next = new URL(u.toString());
      next.searchParams.set('page', String(p));
      return `${this.url}${next.pathname}${next.search}`;
    };
    const out: Record<string, unknown> = {
      count: items.length,
      next: start + pageSize < items.length ? link(page + 1) : null,
      previous: page > 1 ? link(page - 1) : null,
      results,
    };
    if (version < 10) out.all = ids;
    return out;
  }

  private serialize(doc: MockDoc, version: number): Record<string, unknown> {
    const out: Record<string, unknown> = {
      id: doc.id,
      title: doc.title,
      content: this.contentOf(doc.id),
      tags: [...doc.tags],
      correspondent: doc.correspondent,
      document_type: doc.document_type,
      storage_path: doc.storage_path,
      created: version >= 9 ? doc.created : `${doc.created}T00:00:00+01:00`,
      modified: doc.modified,
      added: doc.added,
      archive_serial_number: doc.archive_serial_number,
      original_file_name: doc.original_file_name,
      owner: doc.owner,
      user_can_change: doc.user_can_change,
      custom_fields: doc.custom_fields.map((f) => ({ ...f })),
      notes: doc.notes.map((n) => ({ ...n })),
      mime_type: doc.file.contentType,
      page_count: doc.page_count,
    };
    if (this.flagsDuplicates()) out.duplicate_documents = doc.duplicate_documents.map((id) => ({ id, title: this.docs.get(id)?.title ?? '', deleted_at: null }));
    if (version < 9) out.created_date = doc.created;
    if (this.documentVersions) {
      // Newest first, the root (the first upload) last.
      out.versions = [
        ...[...doc.versions].reverse().map((v) => ({ id: v.id, added: v.added, version_label: v.label, checksum: null, is_root: false })),
        { id: doc.id, added: doc.added, version_label: null, checksum: null, is_root: true },
      ];
    }
    return out;
  }

  private listDocuments(q: URLSearchParams, version: number, u: URL) {
    let docs = [...this.docs.values()];
    const tagsIn = q.get('tags__id__in');
    if (tagsIn) {
      const wanted = tagsIn.split(',').map(Number);
      docs = docs.filter((d) => d.tags.some((t) => wanted.includes(t)));
    }
    const tagsAll = q.get('tags__id__all');
    if (tagsAll) {
      const wanted = tagsAll.split(',').map(Number);
      docs = docs.filter((d) => wanted.every((t) => d.tags.includes(t)));
    }
    const tagsNone = q.get('tags__id__none');
    if (tagsNone) {
      const unwanted = tagsNone.split(',').map(Number);
      docs = docs.filter((d) => !d.tags.some((t) => unwanted.includes(t)));
    }
    if (q.has('correspondent__id')) docs = docs.filter((d) => d.correspondent === Number(q.get('correspondent__id')));
    if (q.has('document_type__id')) docs = docs.filter((d) => d.document_type === Number(q.get('document_type__id')));
    const inList = (key: string) => (q.get(key) ?? '').split(',').filter(Boolean).map(Number);
    if (q.has('correspondent__id__in')) docs = docs.filter((d) => d.correspondent !== null && inList('correspondent__id__in').includes(d.correspondent));
    if (q.has('document_type__id__in')) docs = docs.filter((d) => d.document_type !== null && inList('document_type__id__in').includes(d.document_type));
    if (q.get('correspondent__isnull')) docs = docs.filter((d) => d.correspondent === null);
    if (q.get('document_type__isnull')) docs = docs.filter((d) => d.document_type === null);
    if (q.has('storage_path__id')) docs = docs.filter((d) => d.storage_path === Number(q.get('storage_path__id')));
    if (q.has('owner__id')) docs = docs.filter((d) => d.owner === Number(q.get('owner__id')));
    const createdGte = q.get('created__gte') ?? q.get('created__date__gte');
    const createdLte = q.get('created__lte') ?? q.get('created__date__lte');
    if (createdGte) docs = docs.filter((d) => d.created >= createdGte);
    if (createdLte) docs = docs.filter((d) => d.created <= createdLte);
    if (q.get('added__date__gte')) docs = docs.filter((d) => d.added.slice(0, 10) >= q.get('added__date__gte')!);
    if (q.get('added__date__lte')) docs = docs.filter((d) => d.added.slice(0, 10) <= q.get('added__date__lte')!);
    const cfq = q.get('custom_field_query');
    if (cfq) {
      const parsed = JSON.parse(cfq) as unknown[];
      const conds = (parsed[0] === 'AND' ? parsed[1] : [parsed]) as [number, string, unknown][];
      docs = docs.filter((d) =>
        conds.every(([field, op, value]) => {
          const f = d.custom_fields.find((x) => x.field === Number(field));
          if (op === 'exists') return Boolean(f) === Boolean(value);
          if (!f) return false;
          const v = f.value as string | number;
          const num = (x: unknown) => (typeof x === 'string' ? Number(x.replace(/^[A-Z]{3}/, '')) : Number(x));
          if (op === 'exact') return String(v) === String(value);
          if (op === 'gte') return num(v) >= num(value);
          if (op === 'lte') return num(v) <= num(value);
          if (op === 'icontains') return String(v).toLowerCase().includes(String(value).toLowerCase());
          return false;
        }),
      );
    }
    if (q.has('created__year')) docs = docs.filter((d) => Number(d.created.slice(0, 4)) === Number(q.get('created__year')));
    if (q.has('created__month')) docs = docs.filter((d) => Number(d.created.slice(5, 7)) === Number(q.get('created__month')));
    const none = (key: string) => (q.get(key) ?? '').split(',').filter(Boolean).map(Number);
    if (q.has('correspondent__id__none')) docs = docs.filter((d) => d.correspondent === null || !none('correspondent__id__none').includes(d.correspondent));
    if (q.has('document_type__id__none')) docs = docs.filter((d) => d.document_type === null || !none('document_type__id__none').includes(d.document_type));
    if (q.has('title__icontains')) docs = docs.filter((d) => d.title.toLowerCase().includes(q.get('title__icontains')!.toLowerCase()));
    if (q.has('content__icontains')) docs = docs.filter((d) => d.content.toLowerCase().includes(q.get('content__icontains')!.toLowerCase()));
    if (q.has('archive_serial_number')) docs = docs.filter((d) => d.archive_serial_number === Number(q.get('archive_serial_number')));
    const idIn = q.get('id__in');
    if (idIn) {
      const wanted = idIn.split(',').map(Number);
      docs = docs.filter((d) => wanted.includes(d.id));
    }
    const text = q.get('title_content') ?? q.get('text') ?? q.get('query');
    if (text) {
      // Like Paperless-ngx's full text search: words (all), NOT word leaves documents out.
      const words = text.toLowerCase().split(/\s+/).filter(Boolean);
      const not = words.flatMap((w, i) => (words[i - 1] === 'not' ? [w] : []));
      const want = words.filter((w, i) => w !== 'not' && words[i - 1] !== 'not');
      const has = (d: MockDoc, w: string) => d.title.toLowerCase().includes(w) || d.content.toLowerCase().includes(w);
      docs = docs.filter((d) => (want.length ? has(d, want.join(' ')) || want.every((w) => has(d, w)) : true) && !not.some((w) => has(d, w)));
    }
    const ordering = q.get('ordering') ?? 'id';
    const desc = ordering.startsWith('-');
    const key = ordering.replace(/^-/, '') as keyof MockDoc;
    docs.sort((a, b) => {
      const av = a[key] as string | number;
      const bv = b[key] as string | number;
      const c = av < bv ? -1 : av > bv ? 1 : a.id - b.id;
      return desc ? -c : c;
    });
    const fields = q.get('fields')?.split(',').filter(Boolean);
    const serialized = docs.map((d) => {
      const full = this.serialize(d, version);
      if (q.get('full_perms') === 'true') full.permissions = structuredClone(d.permissions);
      if (q.get('truncate_content') === 'true') full.content = d.content.slice(0, 300);
      return fields ? Object.fromEntries(fields.filter((f) => f in full).map((f) => [f, full[f]])) : full;
    });
    return this.paginate(serialized, q, version, u, docs.map((d) => d.id));
  }

  private collection(c: Collection): Map<number, MockNamed | MockCustomField> {
    return c === 'tags' ? this.tags : c === 'correspondents' ? this.correspondents : c === 'document_types' ? this.documentTypes : this.customFields;
  }

  private documentCount(c: Collection, id: number): number {
    const docs = [...this.docs.values()];
    switch (c) {
      case 'tags':
        return docs.filter((d) => d.tags.includes(id)).length;
      case 'correspondents':
        return docs.filter((d) => d.correspondent === id).length;
      case 'document_types':
        return docs.filter((d) => d.document_type === id).length;
      default:
        return docs.filter((d) => d.custom_fields.some((f) => f.field === id)).length;
    }
  }

  private listCollection(c: Collection, q: URLSearchParams, version: number, u: URL) {
    const items = [...this.collection(c).values()]
      .map((i) => ({ ...i, document_count: this.documentCount(c, i.id) }))
      .sort((a, b) => (q.get('ordering') === 'name' ? a.name.localeCompare(b.name) : a.id - b.id));
    return this.paginate(items, q, version, u, items.map((i) => i.id));
  }

  private create(c: Collection, body: Record<string, unknown>, send: (s: number, p: unknown) => void): void {
    const name = typeof body?.name === 'string' ? body.name : '';
    if (!name.trim()) return send(400, { name: ['This field may not be blank.'] });
    const map = this.collection(c);
    if ([...map.values()].some((i) => i.name.toLowerCase() === name.toLowerCase())) {
      return send(400, { error: 'Object violates owner / name unique constraint' });
    }
    if (c === 'custom_fields') {
      const f = this.addCustomField(name, String(body.data_type ?? 'string'), (body.extra_data as Record<string, unknown>) ?? null);
      return send(201, { ...f, document_count: 0 });
    }
    const item: MockNamed = {
      id: this.nextId++,
      name,
      matching_algorithm: Number(body.matching_algorithm ?? 1),
      owner: 'owner' in body ? (body.owner as number | null) : this.user.id,
    };
    map.set(item.id, item);
    return send(201, { ...item, document_count: 0 });
  }

  private customFieldError(field: MockCustomField, value: unknown): Record<string, string[]> {
    if (value === null) return {};
    switch (field.data_type) {
      case 'string':
        return typeof value === 'string' && value.length <= 128 ? {} : { non_field_errors: ['Ensure this field has no more than 128 characters.'] };
      case 'monetary':
        return typeof value === 'string' && /^([A-Z]{3})?-?\d+(\.\d{1,2})?$/.test(value) ? {} : { non_field_errors: ['Invalid monetary value'] };
      case 'url':
        return typeof value === 'string' && /^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/i.test(value) ? {} : { non_field_errors: ['Enter a valid URL.'] };
      default:
        return {};
    }
  }

  private patchDocument(doc: MockDoc, body: Record<string, unknown>, version: number, send: (s: number, p: unknown) => void): void {
    if (!doc.user_can_change) return send(403, { detail: 'You do not have permission to perform this action.' });
    if (!body || typeof body !== 'object') return send(400, { detail: 'Invalid body' });
    const errors: Record<string, string[]> = {};
    const next = { ...doc };
    if ('title' in body) {
      if (typeof body.title !== 'string' || body.title.length > 128) errors.title = ['Ensure this field has no more than 128 characters.'];
      else next.title = body.title;
    }
    if ('content' in body) {
      if (typeof body.content !== 'string') errors.content = ['Not a valid string.'];
      // With versions the text of the newest one is changed (as Paperless-ngx does).
      else if (doc.versions.length) doc.versions.at(-1)!.content = body.content;
      else next.content = body.content;
    }
    if ('tags' in body) {
      const tags = body.tags as unknown[];
      if (!Array.isArray(tags) || tags.some((t) => !this.tags.has(Number(t)))) errors.tags = ['Invalid pk - object does not exist.'];
      else next.tags = tags.map(Number);
    }
    if ('correspondent' in body) {
      if (body.correspondent !== null && !this.correspondents.has(Number(body.correspondent))) errors.correspondent = ['Invalid pk'];
      else next.correspondent = body.correspondent as number | null;
    }
    if ('document_type' in body) {
      if (body.document_type !== null && !this.documentTypes.has(Number(body.document_type))) errors.document_type = ['Invalid pk'];
      else next.document_type = body.document_type as number | null;
    }
    if ('created' in body) {
      const v = String(body.created);
      if (version >= 9) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) errors.created = ['Date has wrong format. Use one of these formats instead: YYYY-MM-DD.'];
        else next.created = v;
      } else if (!/^\d{4}-\d{2}-\d{2}T/.test(v)) {
        errors.created = ['Datetime has wrong format.'];
      } else next.created = v.slice(0, 10);
    }
    if ('created_date' in body) {
      const v = String(body.created_date);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) errors.created_date = ['Date has wrong format.'];
      else next.created = v;
    }
    if ('custom_fields' in body) {
      const cf = body.custom_fields as { field: number; value: unknown }[];
      if (!Array.isArray(cf) || cf.some((f) => !this.customFields.has(Number(f?.field)))) errors.custom_fields = ['Invalid custom field'];
      else {
        // Per-field validation like Paperless: one entry per submitted field, empty when valid.
        const fieldErrors = cf.map((f) => this.customFieldError(this.customFields.get(Number(f.field))!, f.value));
        if (fieldErrors.some((e) => Object.keys(e).length)) (errors as Record<string, unknown>).custom_fields = fieldErrors;
        else next.custom_fields = cf.map((f) => ({ field: Number(f.field), value: f.value }));
      }
    }
    if (Object.keys(errors).length) return send(400, errors);
    Object.assign(doc, next, { modified: this.tick() });
    return send(200, this.serialize(doc, version));
  }
}

export async function startMockPaperless(opts: MockPaperlessOptions = {}): Promise<MockPaperless> {
  return new MockPaperless(opts).start();
}
