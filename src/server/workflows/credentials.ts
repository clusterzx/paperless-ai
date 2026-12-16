/**
 * Credentials of the HTTP request step (Settings → Workflows): a token, a user name and password,
 * a header or a query parameter, stored encrypted with the instance secret (util/secretBox.ts).
 * The secret is put into the request on the server; the API, the editor, the run log and the logs
 * never see it.
 */
import type { AppContext } from '../context.js';
import { open, seal } from '../util/secretBox.js';
import {
  workflowActions,
  type CredentialKind,
  type WorkflowCredential,
  type WorkflowCredentialInput,
} from '../../shared/workflows.js';

const PURPOSE = 'workflow-credential';

interface CredentialRow {
  id: number;
  name: string;
  kind: CredentialKind;
  field: string | null;
  username: string | null;
  secret_enc: string;
  created_at: number;
  updated_at: number;
}

export class CredentialError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** What a request needs of a credential. */
export interface ResolvedCredential {
  name: string;
  kind: CredentialKind;
  field: string | null;
  username: string | null;
  secret: string;
}

export class CredentialStore {
  constructor(private readonly ctx: AppContext) {}

  private get secret(): string {
    return this.ctx.cfg.security.jwtSecret;
  }

  private row(id: number): CredentialRow | undefined {
    return this.ctx.db.prepare('SELECT * FROM workflow_credentials WHERE id = ?').get(id) as CredentialRow | undefined;
  }

  /** Workflows whose HTTP requests use each credential. */
  private usage(): Map<number, { id: number; name: string }[]> {
    const used = new Map<number, { id: number; name: string }[]>();
    for (const wf of this.ctx.repos.workflows.list()) {
      const ids = new Set(
        workflowActions(wf).flatMap((a) => (a.type === 'http_request' && a.credentialId ? [a.credentialId] : [])),
      );
      for (const id of ids) used.set(id, [...(used.get(id) ?? []), { id: wf.id, name: wf.name }]);
    }
    return used;
  }

  private toDto(r: CredentialRow, used: Map<number, { id: number; name: string }[]>): WorkflowCredential {
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      field: r.field,
      username: r.username,
      readable: open(r.secret_enc, this.secret, PURPOSE) !== null,
      usedBy: used.get(r.id) ?? [],
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  list(): WorkflowCredential[] {
    const used = this.usage();
    return (this.ctx.db.prepare('SELECT * FROM workflow_credentials ORDER BY name COLLATE NOCASE').all() as CredentialRow[]).map(
      (r) => this.toDto(r, used),
    );
  }

  get(id: number): WorkflowCredential | null {
    const r = this.row(id);
    return r ? this.toDto(r, this.usage()) : null;
  }

  exists(id: number): boolean {
    return Boolean(this.row(id));
  }

  private check(input: WorkflowCredentialInput, id: number | null): void {
    const clash = this.ctx.db
      .prepare('SELECT id FROM workflow_credentials WHERE name = ? COLLATE NOCASE')
      .get(input.name.trim()) as { id: number } | undefined;
    if (clash && clash.id !== id) throw new CredentialError(409, `A credential named “${input.name.trim()}” exists already`);
    if ((input.kind === 'header' || input.kind === 'query') && !input.field?.trim()) {
      throw new CredentialError(400, input.kind === 'header' ? 'Name the header' : 'Name the query parameter');
    }
    if (input.kind === 'basic' && !input.username?.trim()) throw new CredentialError(400, 'Enter the user name');
  }

  create(input: WorkflowCredentialInput, userId: number | null): WorkflowCredential {
    this.check(input, null);
    if (!input.secret) throw new CredentialError(400, 'Enter the secret');
    const now = Date.now();
    const id = Number(
      this.ctx.db
        .prepare(
          'INSERT INTO workflow_credentials (name, kind, field, username, secret_enc, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          input.name.trim(),
          input.kind,
          fieldOf(input),
          userOf(input),
          seal(input.secret, this.secret, PURPOSE),
          userId,
          now,
          now,
        ).lastInsertRowid,
    );
    return this.get(id)!;
  }

  /** Change a credential; without `secret` the stored one stays. */
  update(id: number, input: WorkflowCredentialInput): WorkflowCredential {
    const cur = this.row(id);
    if (!cur) throw new CredentialError(404, 'Credential not found');
    this.check(input, id);
    const secretEnc = input.secret ? seal(input.secret, this.secret, PURPOSE) : cur.secret_enc;
    this.ctx.db
      .prepare(
        'UPDATE workflow_credentials SET name = ?, kind = ?, field = ?, username = ?, secret_enc = ?, updated_at = ? WHERE id = ?',
      )
      .run(input.name.trim(), input.kind, fieldOf(input), userOf(input), secretEnc, Date.now(), id);
    return this.get(id)!;
  }

  /** Delete a credential (not while a workflow uses it). */
  delete(id: number): void {
    const cur = this.get(id);
    if (!cur) throw new CredentialError(404, 'Credential not found');
    if (cur.usedBy.length) throw new CredentialError(409, `Still used by ${cur.usedBy.map((w) => `“${w.name}”`).join(', ')}`);
    this.ctx.db.prepare('DELETE FROM workflow_credentials WHERE id = ?').run(id);
  }

  /** The credential with its secret, for a request (throws when it is gone or unreadable). */
  resolve(id: number): ResolvedCredential {
    const r = this.row(id);
    if (!r) throw new Error(`The credential #${id} does not exist any more`);
    const secret = open(r.secret_enc, this.secret, PURPOSE);
    if (secret === null)
      throw new Error(`The credential “${r.name}” cannot be read (the instance secret changed) - enter it again`);
    return { name: r.name, kind: r.kind, field: r.field, username: r.username, secret };
  }
}

const fieldOf = (input: WorkflowCredentialInput) =>
  input.kind === 'header' || input.kind === 'query' ? (input.field?.trim() ?? null) : null;
const userOf = (input: WorkflowCredentialInput) => (input.kind === 'basic' ? (input.username?.trim() ?? null) : null);
