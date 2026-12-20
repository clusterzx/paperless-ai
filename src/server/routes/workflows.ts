/**
 * Workflows API: list, edit (revisions), order, enable, dry run, manual runs, run log, re-run and
 * undo of a run, incoming webhooks. Only administrators build workflows (they can call other
 * services and run code); library members see the workflows of their libraries and owners and
 * editors run them by hand (docs/standalone/access-control.md §6).
 */
import { randomBytes } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Services } from '../http/app.js';
import { HttpProblem, notFound } from '../http/helpers.js';
import { canRead, isAdmin, readableLibraries, roleIn, userIdOf, type AccessScope } from '../access/scope.js';
import { audit } from '../access/context.js';
import { workflowDefinitionSchema } from '../workflows/schema.js';
import { lockedRuleWorkflows } from '../workflows/promptRules.js';
import { verifySmtp } from '../workflows/notify.js';
import { mapActions } from '../workflows/graph.js';
import { WebhookError } from '../workflows/engine.js';
import { CredentialError, CredentialStore } from '../workflows/credentials.js';
import { LocalBackend } from '../archive/backend.js';
import {
  BUILTIN_ONLY_ACTIONS,
  BUILTIN_ONLY_TRIGGERS,
  CREDENTIAL_KINDS,
  workflowActions,
  type Action,
  type RunStatus,
  type Workflow,
  type WorkflowCredential,
  type WorkflowDefinition,
  type WorkflowRun,
} from '../../shared/workflows.js';
import { describeError } from '../util/http.js';
import { logger } from '../logger.js';

const log = logger.child({ module: 'workflows' });
const id = z.object({ id: z.coerce.number().int().positive() });
const WEEK = 7 * 86_400_000;
const MASK = '••••••';
/** Largest body of an incoming webhook that is kept for the run (as JSON). */
const MAX_WEBHOOK_PAYLOAD = 64 * 1024;

const newToken = () => randomBytes(24).toString('base64url');

/** `https://host/…`: an address without what may be a credential (path, query). */
function hostOnly(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}/…`;
  } catch {
    return url.includes('{{') ? `${url.split('{{')[0]}…` : '…';
  }
}

/** An action as those who cannot change the workflow see it: no credentials. */
function maskedAction(a: Action): Action {
  if (a.type === 'notify_webhook') return { type: a.type, preset: a.preset, url: hostOnly(a.url), ...(a.secret ? { secret: MASK } : {}) };
  if (a.type === 'http_request') {
    const hide = (p: { name: string; value: string; secret?: boolean }) => (p.secret ? { ...p, value: MASK } : p);
    return { ...a, url: hostOnly(a.url), query: a.query.map(hide), headers: a.headers.map(hide) };
  }
  return a;
}

export const workflowRoutes =
  ({ ctx, workflows }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    const repo = ctx.repos.workflows;
    const engine = () => {
      if (!workflows) throw new HttpProblem(503, 'The workflow engine is not running');
      return workflows;
    };

    /** May the caller see this workflow? Global ones: everybody (read-only); library ones: its readers. */
    const visible = (scope: AccessScope, wf: Pick<Workflow, 'libraryId'>) => wf.libraryId === null || isAdmin(scope) || canRead(scope, wf.libraryId);
    /**
     * May the caller change it? Administrators only: a workflow can call other services and run code.
     * Library workflows made by owners before keep running (with the rights of their library).
     */
    const editable = (scope: AccessScope, _libraryId: number | null) => isAdmin(scope);

    /**
     * What a caller who cannot change the workflow sees of it: webhooks and HTTP requests without
     * their secrets and only the host of their address (an ntfy topic or a Gotify token in it is a
     * credential), incoming webhooks without their token.
     */
    const shown = (scope: AccessScope, wf: Workflow): Workflow => {
      if (editable(scope, wf.libraryId)) return wf;
      const masked = mapActions(wf, maskedAction);
      return wf.trigger.type === 'webhook.incoming' ? { ...masked, trigger: { ...wf.trigger, token: MASK } } : masked;
    };

    /** A webhook trigger gets its token: the one it had, or a new one. */
    const withToken = (def: WorkflowDefinition, previous?: Workflow): WorkflowDefinition => {
      if (def.trigger.type !== 'webhook.incoming' || def.trigger.token) return def;
      const kept = previous?.trigger.type === 'webhook.incoming' && previous.trigger.token ? previous.trigger.token : newToken();
      return { ...def, trigger: { ...def.trigger, token: kept } };
    };

    const withStats = (wf: Workflow): Workflow => {
      if (wf.id < 0) return wf;
      const s = repo.stats(wf.id, Date.now() - WEEK);
      return { ...wf, stats: { runs7d: s.runs, failed7d: s.failed, lastRun: s.last, rateLimited: s.skippedRate > 0 } };
    };

    const get = (scope: AccessScope, wfId: number): Workflow => {
      const wf = repo.get(wfId);
      if (!wf || !visible(scope, wf)) throw notFound('Workflow not found');
      return wf;
    };

    /** May the caller run it by hand (and test it)? Administrators, for a library workflow also its owners and editors. */
    const runnable = (scope: AccessScope, wf: Workflow) =>
      isAdmin(scope) || (wf.libraryId !== null && ['owner', 'editor'].includes(roleIn(scope, wf.libraryId) ?? ''));

    /** Checks of a definition beyond the schema: rights, mode, targets. */
    const check = (scope: AccessScope, def: WorkflowDefinition) => {
      if (!editable(scope, def.libraryId)) throw new HttpProblem(403, 'Only administrators can create and change workflows');
      const builtin = ctx.archive().capabilities.libraries;
      const actions = workflowActions(def);
      if (!builtin) {
        if (def.libraryId !== null) throw new HttpProblem(400, 'Libraries exist only in the built-in archive');
        if (BUILTIN_ONLY_TRIGGERS.includes(def.trigger.type)) throw new HttpProblem(400, 'This trigger needs the built-in archive');
        if (actions.some((a) => BUILTIN_ONLY_ACTIONS.includes(a.type))) throw new HttpProblem(400, 'Moving to another library needs the built-in archive');
      } else if (def.libraryId !== null && !ctx.repos.libraries.get(def.libraryId)) throw new HttpProblem(400, 'Unknown library');
      const credentials = new CredentialStore(ctx);
      for (const a of actions) {
        if (a.type === 'http_request' && a.credentialId && !credentials.exists(a.credentialId)) throw new HttpProblem(400, `The credential #${a.credentialId} does not exist`);
        if (a.type === 'run_workflow') {
          const target = repo.get(a.workflowId);
          if (!target) throw new HttpProblem(400, `The workflow #${a.workflowId} to start does not exist`);
          // A library workflow starts only workflows of its own library (they act with its rights).
          if (def.libraryId !== null && target.libraryId !== def.libraryId) throw new HttpProblem(400, `“${target.name}” belongs to another library`);
        }
      }
    };

    app.get('/api/workflows', async (req): Promise<Workflow[]> => {
      const scope = req.access!;
      const libs = readableLibraries(scope);
      const list = [...lockedRuleWorkflows(ctx), ...repo.list({ libraryIds: isAdmin(scope) ? null : libs })];
      return list.filter((w) => visible(scope, w)).map((w) => shown(scope, withStats(w)));
    });

    app.get('/api/workflows/:id', { schema: { params: id } }, async (req) => shown(req.access!, withStats(get(req.access!, req.params.id))));

    app.post('/api/workflows', { schema: { body: workflowDefinitionSchema } }, async (req): Promise<Workflow> => {
      check(req.access!, req.body);
      const wfId = repo.create(withToken(req.body), userIdOf(req.access!));
      audit(ctx, req.access, 'workflow.created', `workflow:${wfId}`, { name: req.body.name }, req.body.libraryId);
      workflows?.reloadSchedules();
      return repo.get(wfId)!;
    });

    app.put('/api/workflows/:id', { schema: { params: id, body: workflowDefinitionSchema } }, async (req): Promise<Workflow> => {
      const cur = get(req.access!, req.params.id);
      if (!editable(req.access!, cur.libraryId)) throw new HttpProblem(403, 'You cannot change this workflow');
      check(req.access!, req.body);
      repo.update(req.params.id, withToken(req.body, cur), userIdOf(req.access!));
      // The new owner takes over a workflow suspended for its old creator.
      ctx.db.prepare('UPDATE workflows SET created_by = COALESCE(?, created_by) WHERE id = ?').run(userIdOf(req.access!), req.params.id);
      audit(ctx, req.access, 'workflow.changed', `workflow:${req.params.id}`, { name: req.body.name }, req.body.libraryId);
      workflows?.reloadSchedules();
      return repo.get(req.params.id)!;
    });

    app.post(
      '/api/workflows/:id/webhook-token',
      { schema: { params: id, description: 'A new address for the incoming webhook of the workflow; the old one stops working.' } },
      async (req): Promise<Workflow> => {
        const cur = get(req.access!, req.params.id);
        if (!editable(req.access!, cur.libraryId)) throw new HttpProblem(403, 'You cannot change this workflow');
        if (cur.trigger.type !== 'webhook.incoming') throw new HttpProblem(400, 'This workflow is not started by a webhook');
        const { id: _id, position: _p, revision: _r, suspendedReason: _s, createdBy: _c, createdAt: _ca, updatedAt: _u, locked: _l, stats: _st, ...def } = cur;
        repo.update(cur.id, { ...def, trigger: { ...cur.trigger, token: newToken() } }, userIdOf(req.access!));
        audit(ctx, req.access, 'workflow.changed', `workflow:${cur.id}`, { name: cur.name, webhookToken: 'renewed' }, cur.libraryId);
        return repo.get(cur.id)!;
      },
    );

    app.patch('/api/workflows/:id', { schema: { params: id, body: z.object({ enabled: z.boolean() }) } }, async (req) => {
      const cur = get(req.access!, req.params.id);
      if (!editable(req.access!, cur.libraryId)) throw new HttpProblem(403, 'You cannot change this workflow');
      repo.setEnabled(req.params.id, req.body.enabled);
      workflows?.reloadSchedules();
      return { ok: true };
    });

    app.delete('/api/workflows/:id', { schema: { params: id } }, async (req) => {
      const cur = get(req.access!, req.params.id);
      if (!editable(req.access!, cur.libraryId)) throw new HttpProblem(403, 'You cannot delete this workflow');
      repo.delete(req.params.id);
      audit(ctx, req.access, 'workflow.deleted', `workflow:${req.params.id}`, { name: cur.name }, cur.libraryId);
      workflows?.reloadSchedules();
      return { ok: true };
    });

    app.post('/api/workflows/order', { schema: { body: z.object({ ids: z.array(z.number().int().positive()).max(1000) }) } }, async (req) => {
      for (const wfId of req.body.ids) {
        const wf = get(req.access!, wfId);
        if (!editable(req.access!, wf.libraryId)) throw new HttpProblem(403, `You cannot move “${wf.name}”`);
      }
      repo.reorder(req.body.ids);
      return { ok: true };
    });

    // ------------------------------------------------------------ testing and running

    app.post(
      '/api/workflows/dry-run',
      {
        schema: {
          description:
            'Evaluate a workflow (saved: `workflowId`, or an unsaved `workflow`) against a document. Nothing is written; AI conditions are really asked, code runs, ' +
            'HTTP GET and HEAD requests are sent (other methods only with `liveHttp`). `trigger`: example data of the trigger (`{{trigger…}}`).',
          body: z.object({
            documentId: z.number().int().positive(),
            workflowId: z.number().int().optional(),
            workflow: workflowDefinitionSchema.optional(),
            liveHttp: z.boolean().optional(),
            trigger: z.record(z.string(), z.unknown()).optional(),
          }),
        },
      },
      async (req) => {
        const def = req.body.workflow ?? (req.body.workflowId !== undefined ? ([...lockedRuleWorkflows(ctx), ...repo.list()].find((w) => w.id === req.body.workflowId) ?? null) : null);
        if (!def) throw new HttpProblem(400, 'Send a workflow or the id of one');
        // A test runs code and sends GET requests with the workflow's credentials: who may run it by hand.
        if (req.body.workflowId !== undefined && req.body.workflowId > 0 && !runnable(req.access!, get(req.access!, req.body.workflowId)))
          throw new HttpProblem(403, 'Only who may run this workflow can test it');
        // A workflow that is not saved (yet) is tested by the one who may save it.
        if (req.body.workflow && !editable(req.access!, req.body.workflow.libraryId)) throw new HttpProblem(403, 'Only administrators can test changed workflows');
        // Requests that change something elsewhere are sent only on the request of who may build the workflow.
        if (req.body.liveHttp && !isAdmin(req.access!)) throw new HttpProblem(403, 'Only administrators can send requests in a test');
        const result = await engine().dryRun({ ...def, id: req.body.workflowId }, req.body.documentId, req.access!, { liveHttp: req.body.liveHttp, trigger: req.body.trigger });
        // What HTTP requests returned may hold data of other services: for those who may build the workflow.
        return isAdmin(req.access!) ? result : { ...result, outputs: undefined, vars: undefined };
      },
    );

    app.post('/api/workflows/:id/run', { schema: { params: id, body: z.object({ documentIds: z.array(z.number().int().positive()).min(1).max(1000) }) } }, async (req) => {
      const wf = get(req.access!, req.params.id);
      // Running acts with the workflow's rights: only who may change the documents of its library.
      if (wf.libraryId !== null ? !['owner', 'editor'].includes(roleIn(req.access!, wf.libraryId) ?? '') && !isAdmin(req.access!) : !isAdmin(req.access!)) {
        throw new HttpProblem(403, 'You cannot run this workflow');
      }
      return engine().runManually(wf.id, req.body.documentIds, req.access!);
    });

    // ------------------------------------------------------------ run log

    const visibleRun = (scope: AccessScope, run: WorkflowRun) => {
      const wf = repo.get(run.workflowId);
      return !wf || visible(scope, wf);
    };

    app.get(
      '/api/workflows/runs',
      {
        schema: {
          querystring: z.object({
            workflowId: z.coerce.number().int().positive().optional(),
            documentId: z.coerce.number().int().positive().optional(),
            status: z.enum(['queued', 'running', 'succeeded', 'failed', 'skipped', 'not_matched']).optional(),
            limit: z.coerce.number().int().min(1).max(500).default(100),
          }),
        },
      },
      async (req): Promise<WorkflowRun[]> => {
        const scope = req.access!;
        if (req.query.documentId) await ctx.backend(scope).getDocument(req.query.documentId);
        const runs = repo.runs({ ...req.query, status: req.query.status as RunStatus | undefined, libraryIds: isAdmin(scope) ? null : readableLibraries(scope) });
        return runs.filter((r) => visibleRun(scope, r));
      },
    );

    app.get('/api/workflows/runs/:id', { schema: { params: id } }, async (req): Promise<WorkflowRun> => {
      const run = repo.run(req.params.id);
      if (!run || !visibleRun(req.access!, run)) throw notFound('Run not found');
      if (run.documentId) await ctx.backend(req.access!).getDocument(run.documentId);
      const { payload: _payload, parentRunId: _parent, ...rest } = run;
      return rest;
    });

    app.post('/api/workflows/runs/:id/rerun', { schema: { params: id } }, async (req) => {
      const run = repo.run(req.params.id);
      if (!run || !visibleRun(req.access!, run)) throw notFound('Run not found');
      const wf = repo.get(run.workflowId);
      if (!wf || !editable(req.access!, wf.libraryId)) throw new HttpProblem(403, 'You cannot run this workflow');
      const newId = engine().rerun(run.id);
      return { runId: newId };
    });

    app.post(
      '/api/workflows/runs/:id/cancel',
      { schema: { params: id, description: 'Cancel a run that waits (a wait step) or is still queued.' } },
      async (req) => {
        const run = repo.run(req.params.id);
        if (!run || !visibleRun(req.access!, run)) throw notFound('Run not found');
        const wf = repo.get(run.workflowId);
        if (!wf || !editable(req.access!, wf.libraryId)) throw new HttpProblem(403, 'You cannot change this workflow');
        if (!repo.cancel(run.id, 'Cancelled')) throw new HttpProblem(409, 'Only a run that waits or is queued can be cancelled');
        audit(ctx, req.access, 'workflow.run.cancelled', `workflow:${wf.id}`, { run: run.id }, wf.libraryId);
        return { ok: true };
      },
    );

    app.post(
      '/api/workflows/runs/:id/undo',
      { schema: { params: id, description: 'Undo the changes of a run (built-in archive: its change log entries).', body: z.object({ force: z.boolean().optional() }).nullish() } },
      async (req) => {
        const run = repo.run(req.params.id);
        if (!run || !visibleRun(req.access!, run) || !run.documentId) throw notFound('Run not found');
        const b = ctx.archive();
        if (!(b instanceof LocalBackend)) throw new HttpProblem(409, 'Undo the change in the History (Paperless-ngx keeps no change log of its own)');
        const events = ctx.db
          .prepare('SELECT id FROM lib_document_events WHERE document_id = ? AND ref = ? AND reverted_by IS NULL ORDER BY id DESC')
          .all(run.documentId, `run:${run.id}`) as { id: number }[];
        if (!events.length) throw new HttpProblem(409, 'This run changed nothing that can be undone');
        const fields: string[] = [];
        for (const e of events) {
          const res = await b.undoEvent(req.access!, run.documentId, e.id, { actor: 'user', actorId: userIdOf(req.access!), ref: `undo:run:${run.id}` }, Boolean(req.body?.force));
          fields.push(...res.fields);
          ctx.events.emit({ type: 'document.updated', id: run.documentId, fields: res.fields, origin: { actor: 'user', actorId: userIdOf(req.access!), ref: `undo:run:${run.id}` }, libraryId: res.libraryId });
        }
        return { ok: true, fields: [...new Set(fields)] };
      },
    );

    // ------------------------------------------------------------ credentials (administrators)

    const credentialBody = z.object({
      name: z.string().trim().min(1).max(100),
      kind: z.enum(CREDENTIAL_KINDS),
      field: z.string().trim().max(200).regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]*$/, 'Not a valid header or parameter name').nullish(),
      username: z.string().trim().max(200).nullish(),
      secret: z.string().min(1).max(8000).optional(),
    });
    const adminOnly = (scope: AccessScope) => {
      if (!isAdmin(scope)) throw new HttpProblem(403, 'Only administrators manage credentials');
    };
    const credentialCall = <T>(fn: () => T): T => {
      try {
        return fn();
      } catch (err) {
        if (err instanceof CredentialError) throw new HttpProblem(err.status, err.message);
        throw err;
      }
    };

    app.get('/api/workflows/credentials', { schema: { description: 'Stored credentials of HTTP requests (never their secrets).' } }, async (req): Promise<WorkflowCredential[]> => {
      adminOnly(req.access!);
      return new CredentialStore(ctx).list();
    });
    app.post('/api/workflows/credentials', { schema: { body: credentialBody } }, async (req): Promise<WorkflowCredential> => {
      adminOnly(req.access!);
      const created = credentialCall(() => new CredentialStore(ctx).create(req.body, userIdOf(req.access!)));
      audit(ctx, req.access, 'workflow.credential.created', `credential:${created.id}`, { name: created.name, kind: created.kind }, null);
      return created;
    });
    app.put('/api/workflows/credentials/:id', { schema: { params: id, body: credentialBody } }, async (req): Promise<WorkflowCredential> => {
      adminOnly(req.access!);
      const changed = credentialCall(() => new CredentialStore(ctx).update(req.params.id, req.body));
      audit(ctx, req.access, 'workflow.credential.changed', `credential:${changed.id}`, { name: changed.name, secret: req.body.secret ? 'renewed' : 'kept' }, null);
      return changed;
    });
    app.delete('/api/workflows/credentials/:id', { schema: { params: id } }, async (req) => {
      adminOnly(req.access!);
      credentialCall(() => new CredentialStore(ctx).delete(req.params.id));
      audit(ctx, req.access, 'workflow.credential.deleted', `credential:${req.params.id}`, {}, null);
      return { ok: true };
    });

    // ------------------------------------------------------------ incoming webhooks

    const hook = async (req: { params: { token: string }; body?: unknown; query: unknown; headers: Record<string, string | string[] | undefined> }) => {
      const wf = engine().webhookWorkflow(req.params.token);
      if (!wf) throw new HttpProblem(404, 'Not found');
      const query: Record<string, string> = {};
      for (const [k, v] of Object.entries((req.query ?? {}) as Record<string, unknown>)) if (typeof v === 'string') query[k] = v.slice(0, 2000);
      const body = req.body ?? null;
      if ((JSON.stringify(body) ?? '').length > MAX_WEBHOOK_PAYLOAD) throw new HttpProblem(413, `The body is larger than ${MAX_WEBHOOK_PAYLOAD / 1024} KB`);
      // Which documents: documentId / documentIds in the body or the query.
      const raw = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
      const named = [raw.documentId, ...(Array.isArray(raw.documentIds) ? raw.documentIds : []), query.documentId, ...(query.documentIds ?? '').split(',')];
      const documentIds = [...new Set(named.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))];
      if (documentIds.length > 100) throw new HttpProblem(400, 'At most 100 documents per call');
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v !== 'string' || !(k === 'content-type' || k === 'user-agent' || k.startsWith('x-'))) continue;
        if (Object.keys(headers).length < 20) headers[k] = v.slice(0, 500);
      }
      try {
        const res = await engine().fireWebhook(wf, { documentIds, body, query, headers });
        return { queued: res.queued.length, runs: res.queued, skipped: res.skipped };
      } catch (err) {
        if (err instanceof WebhookError) throw new HttpProblem(err.status, err.message);
        throw err;
      }
    };
    const token = z.object({ token: z.string().min(1).max(128) });
    const hookConfig = { auth: 'public' as const, rateLimit: { max: 60, timeWindow: '1 minute' } };
    const hookDescription = 'Start a workflow with the trigger "incoming webhook". Name documents with documentId / documentIds (body or query); the body is `{{trigger.body}}`.';
    app.post('/api/hooks/workflows/:token', { config: hookConfig, bodyLimit: 256 * 1024, schema: { params: token, description: hookDescription } }, async (req, reply) =>
      reply.code(202).send(await hook(req)),
    );
    app.get('/api/hooks/workflows/:token', { config: hookConfig, schema: { params: token, description: hookDescription } }, async (req, reply) =>
      reply.code(202).send(await hook(req)),
    );

    // ------------------------------------------------------------ notifications (settings)

    app.post('/api/settings/test-smtp', { config: { auth: 'session' } }, async () => {
      try {
        await verifySmtp(ctx);
        return { ok: true };
      } catch (err) {
        log.warn(`SMTP test failed: ${describeError(err)}`);
        throw new HttpProblem(400, `The mail server did not accept the connection: ${describeError(err)}`);
      }
    });
  };
