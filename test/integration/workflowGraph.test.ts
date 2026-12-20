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
import { CredentialStore } from '../../src/server/workflows/credentials.js';
import type {
  Action,
  DryRunResult,
  GraphNode,
  WorkflowCredential,
  Workflow,
  WorkflowDefinition,
  WorkflowGraph,
} from '../../src/shared/workflows.js';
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

describe('loops, waiting, starting workflows and credentials', () => {
  const T = (id = 'trigger') => ({ id, kind: 'trigger' as const, name: 'Trigger', position: at(0) });

  it('runs steps for each element of a list, then goes on', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const graph: WorkflowGraph = {
      nodes: [
        T(),
        {
          id: 'list',
          kind: 'action',
          name: 'List',
          action: { type: 'run_code', code: "return ['rot', 'grün', 'blau'];", timeoutSeconds: 5 },
          position: at(1),
        },
        { id: 'each', kind: 'loop', name: 'Each colour', items: '{{nodes.list}}', max: 2, position: at(2) },
        {
          id: 'tag',
          kind: 'action',
          name: 'Tag',
          action: { type: 'add_tags', names: ['farbe-{{loop.item}}-{{loop.index}}'] },
          position: at(3),
        },
        {
          id: 'title',
          kind: 'action',
          name: 'Title',
          action: { type: 'set_title', template: '{{nodes.each.count}} Farben' },
          position: at(3, 200),
        },
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'list' },
        { from: 'list', port: 'next', to: 'each' },
        { from: 'each', port: 'each', to: 'tag' },
        { from: 'each', port: 'done', to: 'title' },
      ],
    };
    const wf = await create(cookie, def(graph));
    const id = await ingest(['Farben']);
    const run = await runOn(cookie, wf, id);
    expect(run.status, run.error ?? '').toBe('succeeded');
    // At most `max` elements.
    expect(await tagsOf(id, cookie)).toEqual(['farbe-grün-1', 'farbe-rot-0']);
    const d = (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
    expect(d.title).toBe('2 Farben');
    expect(run.steps!.find((s) => s.node === 'each')!.details).toMatchObject({ count: 3, cut: 2 });

    // Not a list: the run fails with the reason.
    const bad = await create(
      cookie,
      def({ ...graph, nodes: graph.nodes.map((n) => (n.id === 'each' ? { ...n, items: '{{document.title}}' } : n)) }),
    );
    expect((await runOn(cookie, bad, id)).error).toMatch(/is not a list/);
    // Waiting inside "for each" is refused on save.
    const waitInLoop = def({
      nodes: [
        ...graph.nodes,
        { id: 'pause', kind: 'wait', name: 'Pause', mode: 'duration', minutes: 5, until: '', position: at(4) },
      ],
      edges: [...graph.edges, { from: 'tag', port: 'next', to: 'pause' }],
    });
    const refused = await h.inject({ method: 'POST', url: '/api/workflows', headers: { cookie }, payload: waitInLoop });
    expect(refused.statusCode).toBe(400);
    expect(refused.body).toMatch(/waiting is not possible for each element/);
  });

  it('waits, keeps the run across a restart and goes on when its time has come', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const graph: WorkflowGraph = {
      nodes: [
        T(),
        { id: 'first', kind: 'action', name: 'First', action: { type: 'add_tags', names: ['vorher'] }, position: at(1) },
        {
          id: 'remember',
          kind: 'action',
          name: 'Remember',
          action: { type: 'set_variable', values: [{ name: 'note', value: 'gemerkt' }] },
          position: at(2),
        },
        { id: 'pause', kind: 'wait', name: 'Pause', mode: 'duration', minutes: 60, until: '', position: at(3) },
        {
          id: 'after',
          kind: 'action',
          name: 'After',
          action: { type: 'add_tags', names: ['nachher-{{vars.note}}'] },
          position: at(4),
        },
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'first' },
        { from: 'first', port: 'next', to: 'remember' },
        { from: 'remember', port: 'next', to: 'pause' },
        { from: 'pause', port: 'next', to: 'after' },
      ],
    };
    const wf = await create(cookie, def(graph));
    const id = await ingest(['Warten']);
    let run = await runOn(cookie, wf, id);
    expect(run.status).toBe('queued');
    expect(run.resumeAt).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(await tagsOf(id, cookie)).toEqual(['vorher']);

    // A restart keeps it; once due, it goes on where it stopped (with its variables).
    await h.workflows.stop();
    h.workflows.start();
    h.ctx.db.prepare('UPDATE workflow_runs SET resume_at = ? WHERE id = ?').run(Date.now() - 1000, run.id);
    await h.workflows.drain();
    run = h.ctx.repos.workflows.run(run.id)!;
    expect(run.status, run.error ?? '').toBe('succeeded');
    expect(await tagsOf(id, cookie)).toEqual(['nachher-gemerkt', 'vorher']);
    expect(run.steps!.map((s) => s.node)).toEqual(['first', 'remember', 'pause', 'after']);

    // A test does not wait.
    const dry = (
      await h.inject({
        method: 'POST',
        url: '/api/workflows/dry-run',
        headers: { cookie },
        payload: { documentId: id, workflowId: wf.id },
      })
    ).json() as DryRunResult;
    expect(dry.steps.map((s) => s.node)).toEqual(['first', 'remember', 'pause', 'after']);
    expect(dry.steps.find((s) => s.node === 'pause')!.status).toBe('planned');
  });

  it('starts other workflows with data, within the chain depth', async () => {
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
    const child = await create(cookie, {
      ...base,
      name: 'Child',
      trigger: { type: 'workflow.called' },
      actions: [{ type: 'add_tags', names: ['{{trigger.input.tag}}', 'von-{{trigger.from.workflow}}'] }],
    });
    const parent = await create(cookie, {
      ...base,
      name: 'Parent',
      trigger: { type: 'manual' },
      actions: [{ type: 'run_workflow', workflowId: child.id, documentId: '', input: '{"tag": "{{document.title}}-kind"}' }],
    });
    const id = await ingest(['Aufruf']);
    const run = await runOn(cookie, parent, id);
    expect(run.status, run.error ?? '').toBe('succeeded');
    await h.workflows.drain();
    const childRun = h.ctx.repos.workflows.runs({ workflowId: child.id })[0];
    expect(childRun).toMatchObject({ status: 'succeeded', trigger: 'workflow.called' });
    const title = ((await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail)
      .title;
    expect(await tagsOf(id, cookie)).toEqual([`${title}-kind`, 'von-Parent'].sort());

    // A workflow that starts itself ends at the chain depth.
    const self = await create(cookie, {
      ...base,
      name: 'Self',
      trigger: { type: 'workflow.called' },
      actions: [{ type: 'add_tags', names: ['x'] }],
    });
    await h.inject({
      method: 'PUT',
      url: `/api/workflows/${self.id}`,
      headers: { cookie },
      payload: {
        ...base,
        name: 'Self',
        trigger: { type: 'manual' },
        actions: [{ type: 'run_workflow', workflowId: self.id, documentId: '', input: '' }],
      },
    });
    await runOn(cookie, self, id);
    await h.workflows.drain();
    const runs = h.ctx.repos.workflows.runs({ workflowId: self.id });
    expect(runs.some((r) => r.status === 'failed' && /deeper than 3/.test(r.error ?? ''))).toBe(true);
    expect(runs.length).toBeLessThanOrEqual(5);
    // An unknown workflow is refused on save.
    const unknown = await h.inject({
      method: 'POST',
      url: '/api/workflows',
      headers: { cookie },
      payload: { ...base, name: 'X', trigger: { type: 'manual' }, actions: [{ type: 'run_workflow', workflowId: 9999 }] },
    });
    expect(unknown.statusCode).toBe(400);
  });

  it('keeps credentials encrypted and puts them only into the request', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false }, workflows: { httpAccess: 'all' } } });
    const admin = await h.login();
    const { base, calls } = await api();
    const created = await h.inject({
      method: 'POST',
      url: '/api/workflows/credentials',
      headers: { cookie: admin },
      payload: { name: 'ERP', kind: 'bearer', secret: 'erp-token-123' },
    });
    expect(created.statusCode, created.body).toBe(200);
    const cred = created.json() as WorkflowCredential;
    expect(JSON.stringify(cred)).not.toMatch(/erp-token-123/);
    expect(cred).toMatchObject({ name: 'ERP', kind: 'bearer', readable: true });
    const row = h.ctx.db.prepare('SELECT secret_enc FROM workflow_credentials WHERE id = ?').get(cred.id) as {
      secret_enc: string;
    };
    expect(row.secret_enc).not.toMatch(/erp-token-123/);
    const keyCred = (
      await h.inject({
        method: 'POST',
        url: '/api/workflows/credentials',
        headers: { cookie: admin },
        payload: { name: 'Key', kind: 'query', field: 'api_key', secret: 'q-123' },
      })
    ).json() as WorkflowCredential;

    const request = (credentialId: number): WorkflowGraph => ({
      nodes: [
        T(),
        {
          id: 'call',
          kind: 'action',
          name: 'Call',
          action: {
            type: 'http_request',
            method: 'GET',
            url: `${base}/customer/1`,
            query: [],
            headers: [],
            bodyType: 'none',
            body: '',
            timeoutSeconds: 5,
            failOnError: true,
            responseFormat: 'auto',
            sensitive: false,
            credentialId,
          },
          position: at(1),
        },
      ],
      edges: [{ from: 'trigger', port: 'next', to: 'call' }],
    });
    const wf = await create(admin, def(request(cred.id)));
    const id = await ingest(['Credential']);
    const run = await runOn(admin, wf, id);
    expect(run.status, run.error ?? '').toBe('succeeded');
    expect(calls.at(-1)!.headers.authorization).toBe('Bearer erp-token-123');
    expect(JSON.stringify(run)).not.toMatch(/erp-token-123/);
    const viaQuery = await runOn(admin, await create(admin, def(request(keyCred.id))), id);
    expect(viaQuery.status).toBe('succeeded');
    expect(calls.at(-1)!.url).toMatch(/api_key=q-123/);
    expect(JSON.stringify(viaQuery)).not.toMatch(/q-123/);

    // In use: not deleted. Changing without a secret keeps it. Members cannot see the list.
    expect(
      (await h.inject({ method: 'DELETE', url: `/api/workflows/credentials/${cred.id}`, headers: { cookie: admin } })).statusCode,
    ).toBe(409);
    await h.inject({
      method: 'PUT',
      url: `/api/workflows/credentials/${cred.id}`,
      headers: { cookie: admin },
      payload: { name: 'ERP live', kind: 'bearer' },
    });
    await runOn(admin, wf, id);
    expect(calls.at(-1)!.headers.authorization).toBe('Bearer erp-token-123');
    const userId = h.ctx.repos.users.create('mia', await hashPassword('mia password 1'), 'member');
    const mia = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(userId)!)}`;
    expect((await h.inject({ method: 'GET', url: '/api/workflows/credentials', headers: { cookie: mia } })).statusCode).toBe(403);
    // Another instance secret (sessions end with it as well): unreadable, and the request says so.
    h.ctx.config.update({ security: { jwtSecret: 'another-secret-another-secret-0123456789' } });
    const store = new CredentialStore(h.ctx);
    expect(store.get(cred.id)?.readable).toBe(false);
    expect(() => store.resolve(cred.id)).toThrow(/cannot be read \(the instance secret changed\)/);
  });
});

describe('fixes from the review of 4.12.0', () => {
  const T = { id: 'trigger', kind: 'trigger' as const, name: 'Trigger', position: at(0) };
  const httpAction = (o: Partial<Extract<Action, { type: 'http_request' }>>): Action => ({
    type: 'http_request',
    method: 'GET',
    url: '',
    query: [],
    headers: [],
    bodyType: 'none',
    body: '',
    timeoutSeconds: 5,
    failOnError: true,
    responseFormat: 'auto',
    sensitive: false,
    ...o,
  });

  it('fills placeholders inside JSON strings and runs code that starts with a helper function', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false }, workflows: { httpAccess: 'all' } } });
    const cookie = await h.login();
    const { base, calls } = await api();
    const graph: WorkflowGraph = {
      nodes: [
        T,
        {
          id: 'title',
          kind: 'action',
          name: 'Title',
          action: { type: 'set_title', template: 'Rechnung "Strom"' },
          position: at(1),
        },
        {
          id: 'post',
          kind: 'action',
          name: 'Post',
          action: httpAction({
            method: 'POST',
            url: `${base}/hook`,
            bodyType: 'json',
            body: '{"text": "Neu: {{document.title}} (#{{document.id}})", "id": {{document.id}}, "title": "{{document.title}}"}',
          }),
          position: at(2),
        },
        {
          id: 'code',
          kind: 'action',
          name: 'Code',
          action: {
            type: 'run_code',
            code: 'function net(v) { return Math.round(v / 1.19) }\nreturn { net: net(119) }',
            timeoutSeconds: 5,
          },
          position: at(3),
        },
        {
          id: 'arrow',
          kind: 'action',
          name: 'Arrow',
          action: { type: 'run_code', code: 'input => ({ id: input.document.id });', timeoutSeconds: 5 },
          position: at(4),
        },
        {
          id: 'tag',
          kind: 'action',
          name: 'Tag',
          action: { type: 'add_tags', names: ['netto-{{nodes.code.net}}', 'id-{{nodes.arrow.id}}'] },
          position: at(5),
        },
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'title' },
        { from: 'title', port: 'next', to: 'post' },
        { from: 'post', port: 'next', to: 'code' },
        { from: 'code', port: 'next', to: 'arrow' },
        { from: 'arrow', port: 'next', to: 'tag' },
      ],
    };
    const wf = await create(cookie, def(graph));
    const id = await ingest(['JSON']);
    const run = await runOn(cookie, wf, id);
    expect(run.status, run.error ?? '').toBe('succeeded');
    expect(JSON.parse(calls[0].body)).toEqual({ text: `Neu: Rechnung "Strom" (#${id})`, id, title: 'Rechnung "Strom"' });
    expect(await tagsOf(id, cookie)).toEqual([`id-${id}`, 'netto-100']);
  });

  it('does not go on with a waiting run once the workflow is off or the run is cancelled', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const graph: WorkflowGraph = {
      nodes: [
        T,
        { id: 'pause', kind: 'wait', name: 'Pause', mode: 'duration', minutes: 60, until: '', position: at(1) },
        { id: 'remind', kind: 'action', name: 'Remind', action: { type: 'add_tags', names: ['erinnert'] }, position: at(2) },
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'pause' },
        { from: 'pause', port: 'next', to: 'remind' },
      ],
    };
    const wf = await create(cookie, def(graph));
    const off = await ingest(['Aus']);
    const cancelled = await ingest(['Abgebrochen']);
    const first = await runOn(cookie, wf, off);
    expect(first.status).toBe('queued');
    const second = await runOn(cookie, wf, cancelled);
    expect(second.status).toBe('queued');

    // Cancelled by hand: gone from the queue; once more is refused.
    const cancel = await h.inject({ method: 'POST', url: `/api/workflows/runs/${second.id}/cancel`, headers: { cookie } });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(h.ctx.repos.workflows.run(second.id)).toMatchObject({ status: 'skipped', error: 'Cancelled' });
    expect(
      (await h.inject({ method: 'POST', url: `/api/workflows/runs/${second.id}/cancel`, headers: { cookie } })).statusCode,
    ).toBe(409);

    // Switched off while it waits: it does not go on when its time has come.
    expect(
      (await h.inject({ method: 'PATCH', url: `/api/workflows/${wf.id}`, headers: { cookie }, payload: { enabled: false } }))
        .statusCode,
    ).toBe(200);
    h.ctx.db.prepare('UPDATE workflow_runs SET resume_at = ? WHERE id IN (?, ?)').run(Date.now() - 1000, first.id, second.id);
    await h.workflows.drain();
    expect(h.ctx.repos.workflows.run(first.id)).toMatchObject({
      status: 'skipped',
      error: expect.stringMatching(/switched off/),
    });
    expect(h.ctx.repos.workflows.run(second.id)!.status).toBe('skipped');
    expect(await tagsOf(off, cookie)).toEqual([]);
    expect(await tagsOf(cancelled, cookie)).toEqual([]);
  });

  it('"stop after match" leaves runs alone that wait already', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const waiting = await create(
      cookie,
      def(
        {
          nodes: [
            T,
            { id: 'pause', kind: 'wait', name: 'Pause', mode: 'duration', minutes: 60, until: '', position: at(1) },
            { id: 'later', kind: 'action', name: 'Later', action: { type: 'add_tags', names: ['später'] }, position: at(2) },
          ],
          edges: [
            { from: 'trigger', port: 'next', to: 'pause' },
            { from: 'pause', port: 'next', to: 'later' },
          ],
        },
        { name: 'Waits', trigger: { type: 'ocr.finished' } },
      ),
    );
    await create(cookie, {
      ...def({ nodes: [T], edges: [] }, { name: 'Stops', trigger: { type: 'ocr.finished' }, stopAfterMatch: true }),
      graph: null,
      actions: [{ type: 'add_tags', names: ['sofort'] }],
    });
    const id = await ingest(['Stopp']);
    h.ctx.events.emitSignal({
      type: 'ocr.finished',
      id,
      libraryId: local().ensureDefaultLibrary(),
      outcome: 'kept',
      details: {},
    });
    await h.workflows.drain();
    const run = h.ctx.repos.workflows.runs({ workflowId: waiting.id })[0];
    expect(run.status, run.error ?? '').toBe('queued');
    expect(run.resumeAt).toBeGreaterThan(Date.now());
    expect(await tagsOf(id, cookie)).toEqual(['sofort']);
  });

  it('does not start itself again through the OCR it asked for', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false } } });
    const cookie = await h.login();
    const wf = await create(cookie, {
      ...def({ nodes: [T], edges: [] }, { name: 'Again', trigger: { type: 'ocr.finished', outcomes: ['kept'] } }),
      graph: null,
      actions: [{ type: 'run_ocr' }],
    });
    const id = await ingest(['Schleife']);
    const lib = local().ensureDefaultLibrary();
    h.ctx.events.emitSignal({ type: 'ocr.finished', id, libraryId: lib, outcome: 'kept', details: {} });
    await h.workflows.drain();
    expect(h.ctx.repos.workflows.runs({ workflowId: wf.id }).map((r) => r.status)).toEqual(['succeeded']);
    // The OCR it queued ends: that signal belongs to its run and does not start it again.
    h.ctx.events.emitSignal({ type: 'ocr.finished', id, libraryId: lib, outcome: 'kept', details: {} });
    await h.workflows.drain();
    expect(h.ctx.repos.workflows.runs({ workflowId: wf.id })).toHaveLength(1);
    // A later OCR run that no workflow asked for starts it as before.
    h.ctx.events.emitSignal({ type: 'ocr.finished', id, libraryId: lib, outcome: 'kept', details: {} });
    await h.workflows.drain();
    expect(h.ctx.repos.workflows.runs({ workflowId: wf.id })).toHaveLength(2);
  });

  it('keeps the response of a failed sensitive request out of the outputs', async () => {
    h = await createHarness({ archive: 'builtin', config: { ocr: { enabled: false }, workflows: { httpAccess: 'all' } } });
    const cookie = await h.login();
    const { base } = await api();
    const graph: WorkflowGraph = {
      nodes: [
        T,
        {
          id: 'login',
          kind: 'action',
          name: 'Login',
          action: httpAction({ url: `${base}/fail`, sensitive: true }),
          position: at(1),
        },
        {
          id: 'note',
          kind: 'action',
          name: 'Note',
          action: { type: 'set_title', template: 'Fehler {{nodes.login.response.status}} [{{nodes.login.response.body}}]' },
          position: at(2),
        },
      ],
      edges: [
        { from: 'trigger', port: 'next', to: 'login' },
        { from: 'login', port: 'error', to: 'note' },
      ],
    };
    const wf = await create(cookie, def(graph));
    const id = await ingest(['Sensibel']);
    const run = await runOn(cookie, wf, id);
    expect(run.status, run.error ?? '').toBe('succeeded');
    const d = (await h.inject({ method: 'GET', url: `/api/documents/${id}`, headers: { cookie } })).json() as DocumentDetail;
    expect(d.title).toBe('Fehler 500 []');
    expect(JSON.stringify(run.steps)).not.toMatch(/broken/);
  });
});
