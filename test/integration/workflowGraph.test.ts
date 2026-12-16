/**
 * Workflows as graphs (docs/standalone/workflows.md §7): branches, switch, HTTP requests with the
 * network access of the settings, code in the sandbox, variables, error paths, secrets, incoming
 * webhooks and the triggers "OCR finished" and "analysis failed".
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';
import type { Action, DryRunResult, GraphNode, Workflow, WorkflowDefinition, WorkflowGraph } from '../../src/shared/workflows.js';
import type { DocumentDetail } from '../../src/shared/api.js';

let h: Harness;
let server: http.Server | null = null;
afterEach(async () => {
  server?.close();
  server = null;
  await h?.close();
});

const local = () => h.ctx.archive() as LocalBackend;
let n = 0;
async function ingest(lines: string[]): Promise<number> {
  const r = await local().ingest(SYSTEM_SCOPE, { data: makePdf([[...lines, `Nr ${++n}`]]), filename: `g-${n}.pdf` }, 'upload', {
    skipAnalysis: true,
  });
  return r.documentId!;
}

/** A local API: GET /customer/<id> answers JSON, /redirect sends elsewhere, /fail answers 500. */
async function api(): Promise<{
  base: string;
  calls: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[];
}> {
  const calls: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      if (req.url?.startsWith('/customer/')) {
        res
          .writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=1' })
          .end(JSON.stringify({ name: 'Stadtwerke Nord', status: 'paid', amount: 84.2 }));
      } else if (req.url === '/redirect-metadata') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }).end();
      } else if (req.url === '/fail') {
        res.writeHead(500).end('broken');
      } else {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      }
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

const at = (x: number, y = 0) => ({ x, y });
const node = <T extends GraphNode>(n: T) => n;
const def = (graph: WorkflowGraph, d: Partial<WorkflowDefinition> = {}): WorkflowDefinition => ({
  name: 'Graph',
  enabled: true,
  libraryId: null,
  trigger: { type: 'manual' },
  conditions: { op: 'all', items: [] },
  actions: [],
  stopAfterMatch: false,
  allowedLibraries: [],
  graph,
  ...d,
});

async function create(cookie: string, d: WorkflowDefinition): Promise<Workflow> {
  const res = await h.inject({ method: 'POST', url: '/api/workflows', headers: { cookie }, payload: d });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Workflow;
}

async function runOn(cookie: string, wf: Workflow, id: number) {
  const res = await h.inject({
    method: 'POST',
    url: `/api/workflows/${wf.id}/run`,
    headers: { cookie },
    payload: { documentIds: [id] },
  });
  expect(res.statusCode, res.body).toBe(200);
  await h.workflows.drain();
  return h.ctx.repos.workflows.run(h.ctx.repos.workflows.runs({ workflowId: wf.id })[0].id)!;
}

const tagsOf = async (id: number, cookie: string) => {
  const d = (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
  const meta = h.ctx.metadata(d.library_id ?? null);
  await meta.snapshot(true);
  return d.tags.map((t) => meta.tagName(t)).sort();
};

describe('workflows as graphs', () => {
  it('branches, calls an API, sets variables, switches and uses the outputs in later steps', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false }, workflows: { httpAccess: 'all' } } });
    const cookie = await h.login();
    const { base, calls } = await api();
    const graph: WorkflowGraph = {
      nodes: [
        node({ id: 'trigger', kind: 'trigger', name: 'Trigger', position: at(0) }),
        node({
          id: 'invoice',
          kind: 'condition',
          name: 'Invoice?',
          conditions: { op: 'all', items: [{ type: 'text', contains: 'Rechnung' }] },
          position: at(1),
        }),
        node({
          id: 'lookup',
          kind: 'action',
          name: 'Customer',
          action: {
            type: 'http_request',
            method: 'GET',
            url: `${base}/customer/{{document.id}}`,
            query: [{ name: 'q', value: '{{document.title}}' }],
            headers: [{ name: 'Authorization', value: 'Bearer top-secret-token', secret: true }],
            bodyType: 'none',
            body: '',
            timeoutSeconds: 5,
            failOnError: true,
            responseFormat: 'auto',
            sensitive: false,
          },
          position: at(2),
        }),
        node({
          id: 'remember',
          kind: 'action',
          name: 'Remember',
          action: { type: 'set_variable', values: [{ name: 'status', value: '{{nodes.lookup.body.status}}' }] },
          position: at(3),
        }),
        node({
          id: 'state',
          kind: 'switch',
          name: 'State',
          value: '{{vars.status}}',
          cases: [
            { id: 'open', op: 'equals', value: 'open' },
            { id: 'paid', op: 'equals', value: 'PAID' },
          ],
          position: at(4),
        }),
        node({
          id: 'paid',
          kind: 'action',
          name: 'Paid',
          action: { type: 'add_tags', names: ['bezahlt', '{{nodes.lookup.body.name}}'] },
          position: at(5),
        }),
        node({
          id: 'title',
          kind: 'action',
          name: 'Title',
          action: { type: 'set_title', template: '{{nodes.lookup.body.name}} {{nodes.lookup.body.amount}}' },
          position: at(6),
        }),
        node({
          id: 'other',
          kind: 'action',
          name: 'Other',
          action: { type: 'add_tags', names: ['kein-beleg'] },
          position: at(2, 200),
        }),
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'invoice' },
        { from: 'invoice', port: 'true', to: 'lookup' },
        { from: 'invoice', port: 'false', to: 'other' },
        { from: 'lookup', port: 'next', to: 'remember' },
        { from: 'remember', port: 'next', to: 'state' },
        { from: 'state', port: 'case:paid', to: 'paid' },
        { from: 'paid', port: 'next', to: 'title' },
      ],
    };
    const wf = await create(cookie, def(graph));
    expect(wf.graph?.nodes).toHaveLength(8);

    const invoice = await ingest(['Stadtwerke Rechnung', 'Betrag 84,20 EUR']);
    const letter = await ingest(['Ein Brief']);
    const run = await runOn(cookie, wf, invoice);
    expect(run.status, run.error ?? '').toBe('succeeded');
    expect(await tagsOf(invoice, cookie)).toEqual(['Stadtwerke Nord', 'bezahlt']);
    const d = (await h.inject({ method: 'GET', url: `/api/documents/${invoice}`, headers: { cookie } })).json() as DocumentDetail;
    expect(d.title).toBe('Stadtwerke Nord 84.2');
    // The request: the document id in the path, the query encoded, the header sent.
    expect(calls[0].url).toMatch(new RegExp(`^/customer/${invoice}\\?q=`));
    expect(calls[0].headers.authorization).toBe('Bearer top-secret-token');
    // Steps carry their node; the secret never reaches the run log, cookies of the response neither.
    const steps = run.steps!;
    expect(steps.map((s) => s.node)).toEqual(['invoice', 'lookup', 'remember', 'state', 'paid', 'title']);
    expect(steps.find((s) => s.node === 'lookup')!.details).toMatchObject({ method: 'GET', status: 200, irreversible: true });
    expect(steps.find((s) => s.node === 'state')!.details).toMatchObject({ case: 'paid' });
    expect(JSON.stringify(steps)).not.toMatch(/top-secret-token|sid=1/);

    // The other branch.
    const other = await runOn(cookie, wf, letter);
    expect(other.status).toBe('succeeded');
    expect(await tagsOf(letter, cookie)).toEqual(['kein-beleg']);
    expect(calls).toHaveLength(1);
  });

  it('keeps to the network access of the settings, checks redirects and stops at the time limit', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const { base } = await api();
    const request = (url: string, sensitive = false) =>
      def({
        nodes: [
          { id: 'trigger', kind: 'trigger', name: 'Trigger', position: at(0) },
          {
            id: 'call',
            kind: 'action',
            name: 'Call',
            action: {
              type: 'http_request',
              method: 'GET',
              url,
              query: [],
              headers: [],
              bodyType: 'none',
              body: '',
              timeoutSeconds: 5,
              failOnError: true,
              responseFormat: 'auto',
              sensitive,
            },
            position: at(1),
          },
        ],
        edges: [{ from: 'trigger', port: 'next', to: 'call' }],
      });
    const id = await ingest(['Netz']);
    // Default: public addresses only, the local API is refused, also by name.
    let run = await runOn(cookie, await create(cookie, request(`${base}/customer/1`)), id);
    expect(run).toMatchObject({ status: 'failed' });
    expect(run.error).toMatch(/local network - workflows may only reach public addresses/);
    run = await runOn(cookie, await create(cookie, request(base.replace('127.0.0.1', 'localhost'))), id);
    expect(run.error).toMatch(/local network/);

    // The local network allowed, but only listed hosts.
    h.ctx.config.update({ workflows: { httpAccess: 'private', httpAllowedHosts: ['nas.local'] } });
    run = await runOn(cookie, await create(cookie, request(`${base}/customer/1`)), id);
    expect(run.error).toMatch(/not on the list of allowed hosts/);
    h.ctx.config.update({ workflows: { httpAllowedHosts: [] } });
    run = await runOn(cookie, await create(cookie, request(`${base}/customer/1`)), id);
    expect(run.status).toBe('succeeded');
    // A redirect is checked again: cloud metadata addresses are never reachable.
    run = await runOn(cookie, await create(cookie, request(`${base}/redirect-metadata`)), id);
    expect(run.error).toMatch(/169\.254\.169\.254 is a link-local or reserved address/);
    // An error status fails the step.
    run = await runOn(cookie, await create(cookie, request(`${base}/fail`)), id);
    expect(run.error).toMatch(/HTTP 500: broken/);
    // A sensitive response stays out of the message as well.
    run = await runOn(cookie, await create(cookie, request(`${base}/fail`, true)), id);
    expect(run.error).toBe('HTTP 500');
    h.ctx.config.update({ workflows: { httpAccess: 'off' } });
    run = await runOn(cookie, await create(cookie, request(`${base}/customer/1`)), id);
    expect(run.error).toMatch(/turned off/);
  });

  it('runs code in the sandbox, takes the error path when a step fails and checks graphs on save', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'trigger', kind: 'trigger', name: 'Trigger', position: at(0) },
        {
          id: 'extract',
          kind: 'action',
          name: 'Extract',
          action: {
            type: 'run_code',
            code: 'const m = document.content.match(/Kunde (\\d+)/); return { customer: m ? Number(m[1]) : null, tags: document.tags };',
            timeoutSeconds: 5,
          },
          position: at(1),
        },
        {
          id: 'check',
          kind: 'condition',
          name: 'Has customer',
          conditions: { op: 'all', items: [{ type: 'value', left: '{{nodes.extract.customer}}', op: 'gt', right: '1000' }] },
          position: at(2),
        },
        {
          id: 'tag',
          kind: 'action',
          name: 'Tag',
          action: { type: 'add_tags', names: ['kunde-{{nodes.extract.customer}}'] },
          position: at(3),
        },
        {
          id: 'loop',
          kind: 'action',
          name: 'Endless',
          action: { type: 'run_code', code: 'while (true) {}', timeoutSeconds: 1 },
          position: at(4),
        },
        { id: 'rescue', kind: 'action', name: 'Rescue', action: { type: 'add_tags', names: ['code-failed'] }, position: at(5) },
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'extract' },
        { from: 'extract', port: 'next', to: 'check' },
        { from: 'check', port: 'true', to: 'tag' },
        { from: 'tag', port: 'next', to: 'loop' },
        { from: 'loop', port: 'error', to: 'rescue' },
      ],
    };
    const wf = await create(cookie, def(graph));
    const id = await ingest(['Kunde 4711', 'Rechnung']);
    const run = await runOn(cookie, wf, id);
    expect(run.status, run.error ?? '').toBe('succeeded');
    expect(await tagsOf(id, cookie)).toEqual(['code-failed', 'kunde-4711']);
    const loop = run.steps!.find((s) => s.node === 'loop')!;
    expect(loop.status).toBe('failed');
    expect(loop.details.error).toMatch(/Code did not finish within 1 s/);
    expect(run.steps!.find((s) => s.node === 'extract')!.details.output).toEqual({ customer: 4711, tags: [] });

    // A condition that says no after steps that only compute (code, variables): not matched.
    const small = await ingest(['Kunde 12']);
    expect((await runOn(cookie, wf, small)).status).toBe('not_matched');

    // Saved graphs are checked: loops, unknown outputs, a graph together with a list of actions.
    const bad = [
      { ...graph, edges: [...graph.edges, { from: 'tag', port: 'next', to: 'extract' }] },
      { ...graph, edges: [...graph.edges, { from: 'check', port: 'maybe', to: 'tag' }] },
    ];
    for (const g of bad)
      expect((await h.inject({ method: 'POST', url: '/api/workflows', headers: { cookie }, payload: def(g) })).statusCode).toBe(
        400,
      );
    const both = await h.inject({
      method: 'POST',
      url: '/api/workflows',
      headers: { cookie },
      payload: def(graph, { actions: [{ type: 'assign_asn' }] }),
    });
    expect(both.statusCode).toBe(400);
  });

  it('tests graphs without sending changes elsewhere, and hides secrets from those who cannot change them', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false }, workflows: { httpAccess: 'all' } } });
    const admin = await h.login();
    const { base, calls } = await api();
    const lib = local().ensureDefaultLibrary();
    const userId = h.ctx.repos.users.create('vera', await hashPassword('vera password 1'), 'member');
    h.ctx.repos.libraries.setMember(lib, 'user', userId, 'owner');
    const vera = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(userId)!)}`;
    const post = (method: 'GET' | 'POST'): Action => ({
      type: 'http_request',
      method,
      url: `${base}/customer/7?key=abc`,
      query: [{ name: 'apikey', value: 'q-secret', secret: true }],
      headers: [{ name: 'X-Token', value: 'h-secret', secret: true }],
      bodyType: method === 'POST' ? 'json' : 'none',
      body: '{"title": "{{document.title}}", "tags": {{document.tags}}}',
      timeoutSeconds: 5,
      failOnError: true,
      responseFormat: 'auto',
      sensitive: method === 'POST',
    });
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'trigger', kind: 'trigger', name: 'Trigger', position: at(0) },
        { id: 'read', kind: 'action', name: 'Read', action: post('GET'), position: at(1) },
        { id: 'send', kind: 'action', name: 'Send', action: post('POST'), position: at(2) },
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'read' },
        { from: 'read', port: 'next', to: 'send' },
      ],
    };
    const wf = await create(admin, def(graph, { libraryId: lib }));
    const id = await ingest(['Anführungszeichen']);
    await h.inject({
      method: 'PATCH',
      url: `/api/documents/${id}`,
      headers: { cookie: admin },
      payload: { title: 'Titel mit "Anführungszeichen"' },
    });

    // The test reads (GET) but does not send the POST.
    const dry = (
      await h.inject({
        method: 'POST',
        url: '/api/workflows/dry-run',
        headers: { cookie: admin },
        payload: { documentId: id, workflowId: wf.id },
      })
    ).json() as DryRunResult;
    expect(dry.matched).toBe(true);
    expect(calls.map((c) => c.method)).toEqual(['GET']);
    expect(dry.outputs?.read).toMatchObject({ status: 200, body: { name: 'Stadtwerke Nord' } });
    expect(dry.steps.find((s) => s.node === 'send')!.details).toMatchObject({ notSent: true });
    // Asked for, it sends the POST as well: the JSON body stays valid with quotes in the title.
    const live = await h.inject({
      method: 'POST',
      url: '/api/workflows/dry-run',
      headers: { cookie: admin },
      payload: { documentId: id, workflowId: wf.id, liveHttp: true },
    });
    expect(live.statusCode, live.body).toBe(200);
    const sent = calls.find((c) => c.method === 'POST')!;
    expect(JSON.parse(sent.body)).toEqual({ title: 'Titel mit "Anführungszeichen"', tags: [] });
    expect(sent.url).toMatch(/apikey=q-secret/);
    // A sensitive response is not kept.
    expect((live.json() as DryRunResult).steps.find((s) => s.node === 'send')!.details.output).toBe('(not kept: sensitive)');

    // Vera (owner of the library) sees the workflow without its secrets and cannot send requests.
    const seen = JSON.stringify(
      (await h.inject({ method: 'GET', url: `/api/workflows/${wf.id}`, headers: { cookie: vera } })).json(),
    );
    expect(seen).not.toMatch(/q-secret|h-secret|key=abc/);
    expect(seen).toMatch(/127\.0\.0\.1/);
    const veraLive = await h.inject({
      method: 'POST',
      url: '/api/workflows/dry-run',
      headers: { cookie: vera },
      payload: { documentId: id, workflowId: wf.id, liveHttp: true },
    });
    expect(veraLive.statusCode).toBe(403);
    const veraDry = (
      await h.inject({
        method: 'POST',
        url: '/api/workflows/dry-run',
        headers: { cookie: vera },
        payload: { documentId: id, workflowId: wf.id },
      })
    ).json() as DryRunResult;
    expect(veraDry.outputs).toBeUndefined();
  });
});

describe('new triggers', () => {
  it('starts workflows from an incoming webhook with its data, by a secret address', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const wf = await create(cookie, {
      ...def(null as unknown as WorkflowGraph),
      graph: null,
      trigger: { type: 'webhook.incoming', token: '' },
      actions: [
        { type: 'add_tags', names: ['{{trigger.body.label}}'] },
        { type: 'set_title', template: 'From {{trigger.headers.x-source}}: {{trigger.query.note}}' },
      ],
    });
    if (wf.trigger.type !== 'webhook.incoming') throw new Error('trigger');
    const token = wf.trigger.token;
    expect(token.length).toBeGreaterThanOrEqual(32);
    const id = await ingest(['Hook']);

    const res = await h.inject({
      method: 'POST',
      url: `/api/hooks/workflows/${token}?note=hi`,
      headers: { 'x-source': 'erp' },
      payload: { documentId: id, label: 'Extern' },
    });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toMatchObject({ queued: 1 });
    await h.workflows.drain();
    expect(await tagsOf(id, cookie)).toEqual(['Extern']);
    const d = (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
    expect(d.title).toBe('From erp: hi');

    // Wrong address, no document named (and no filter): refused.
    expect(
      (await h.inject({ method: 'POST', url: `/api/hooks/workflows/${token.slice(0, -1)}x`, payload: { documentId: id } }))
        .statusCode,
    ).toBe(404);
    expect((await h.inject({ method: 'POST', url: `/api/hooks/workflows/${token}`, payload: { label: 'x' } })).statusCode).toBe(
      400,
    );
    // Saving keeps the address; a new one ends the old.
    const saved = (
      await h.inject({
        method: 'PUT',
        url: `/api/workflows/${wf.id}`,
        headers: { cookie },
        payload: { ...wf, trigger: { type: 'webhook.incoming', token: '' } },
      })
    ).json() as Workflow;
    expect(saved.trigger).toMatchObject({ token });
    const renewed = (
      await h.inject({ method: 'POST', url: `/api/workflows/${wf.id}/webhook-token`, headers: { cookie } })
    ).json() as Workflow;
    expect(renewed.trigger).not.toMatchObject({ token });
    expect((await h.inject({ method: 'GET', url: `/api/hooks/workflows/${token}?documentId=${id}` })).statusCode).toBe(404);
    // A disabled workflow has no address.
    await h.inject({ method: 'PATCH', url: `/api/workflows/${wf.id}`, headers: { cookie }, payload: { enabled: false } });
    const t2 = (renewed.trigger as { token: string }).token;
    expect((await h.inject({ method: 'GET', url: `/api/hooks/workflows/${t2}?documentId=${id}` })).statusCode).toBe(404);
  });

  it('reacts to finished OCR runs and failed analyses', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const base = {
      conditions: { op: 'all' as const, items: [] },
      stopAfterMatch: false,
      allowedLibraries: [],
      libraryId: null,
      enabled: true,
      graph: null,
    };
    await create(cookie, {
      ...base,
      name: 'Kept',
      trigger: { type: 'ocr.finished', outcomes: ['kept', 'failed'] },
      actions: [{ type: 'add_tags', names: ['ocr-{{trigger.outcome}}'] }],
    });
    await create(cookie, {
      ...base,
      name: 'Failed',
      trigger: { type: 'analysis.failed', finalOnly: true },
      actions: [{ type: 'add_tags', names: ['aufgegeben'] }],
    });
    const id = await ingest(['Signal']);
    const lib = local().ensureDefaultLibrary();
    h.ctx.events.emitSignal({ type: 'ocr.finished', id, libraryId: lib, outcome: 'improved', details: {} });
    h.ctx.events.emitSignal({
      type: 'ocr.finished',
      id,
      libraryId: lib,
      outcome: 'kept',
      details: { scoreBefore: 80, scoreAfter: 60 },
    });
    h.ctx.events.emitSignal({
      type: 'analysis.failed',
      id,
      libraryId: lib,
      reason: 'boom',
      attempts: 1,
      maxAttempts: 3,
      final: false,
    });
    await h.workflows.drain();
    expect(await tagsOf(id, cookie)).toEqual(['ocr-kept']);
    h.ctx.events.emitSignal({
      type: 'analysis.failed',
      id,
      libraryId: lib,
      reason: 'boom',
      attempts: 3,
      maxAttempts: 3,
      final: true,
    });
    await h.workflows.drain();
    expect(await tagsOf(id, cookie)).toEqual(['aufgegeben', 'ocr-kept']);
  });
});
