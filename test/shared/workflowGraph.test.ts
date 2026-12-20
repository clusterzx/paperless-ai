import { describe, expect, it } from 'vitest';
import { graphProblems, graphToList, listToGraph, workflowActions, type WorkflowGraph } from '../../src/shared/workflows.js';
import { linearToGraph } from '../../src/server/workflows/graph.js';
import { parsePath } from '../../src/server/workflows/templates.js';
import { compareValue } from '../../src/server/workflows/evaluate.js';
import { workflowDefinitionSchema } from '../../src/server/workflows/schema.js';

const at = { x: 0, y: 0 };
const graph = (edges: WorkflowGraph['edges'], extra: WorkflowGraph['nodes'] = []): WorkflowGraph => ({
  nodes: [
    { id: 'trigger', kind: 'trigger', name: 'Trigger', position: at },
    { id: 'check', kind: 'condition', name: 'Check', conditions: { op: 'all', items: [] }, position: at },
    { id: 'tag', kind: 'action', name: 'Tag', action: { type: 'add_tags', names: ['x'] }, position: at },
    ...extra,
  ],
  edges,
});

describe('workflow graphs', () => {
  it('turns a workflow of conditions and actions into trigger → conditions → actions', () => {
    const g = linearToGraph({
      conditions: { op: 'all', items: [{ type: 'text', contains: 'Rechnung' }] },
      actions: [{ type: 'add_tags', names: ['a'] }, { type: 'assign_asn' }],
    });
    expect(g.nodes.map((n) => n.id)).toEqual(['trigger', 'conditions', 'a1', 'a2']);
    expect(g.edges).toEqual([
      { from: 'trigger', port: 'next', to: 'conditions' },
      { from: 'conditions', port: 'true', to: 'a1' },
      { from: 'a1', port: 'next', to: 'a2' },
    ]);
    expect(graphProblems(g)).toEqual([]);
    // Without conditions the trigger leads straight to the first action.
    expect(linearToGraph({ conditions: { op: 'all', items: [] }, actions: [{ type: 'assign_asn' }] }).edges).toEqual([
      { from: 'trigger', port: 'next', to: 'a1' },
    ]);
  });

  it('shows a graph without branches as a list again, and nothing else', () => {
    const list = {
      conditions: { op: 'any' as const, items: [{ type: 'text' as const, contains: 'Rechnung' }] },
      actions: [{ type: 'add_tags' as const, names: ['a'] }, { type: 'assign_asn' as const }],
    };
    const g = listToGraph(list, (a) => a.type, { trigger: 'Auslöser', conditions: 'Bedingungen' });
    expect(g.nodes.map((n) => n.name)).toEqual(['Auslöser', 'Bedingungen', 'add_tags', 'assign_asn']);
    expect(graphToList(g)).toEqual(list);
    expect(graphToList({ nodes: [g.nodes[0]], edges: [] })).toEqual({ conditions: { op: 'all', items: [] }, actions: [] });
    // A "no" branch, an error path, a node without connection or two conditions: no list.
    const no = { ...g, edges: [...g.edges, { from: 'conditions', port: 'false', to: 'a2' }] };
    expect(graphToList(no)).toBeNull();
    expect(graphToList({ ...g, edges: [...g.edges.slice(0, 2), { from: 'a1', port: 'error', to: 'a2' }] })).toBeNull();
    expect(graphToList({ ...g, edges: g.edges.slice(0, 2) })).toBeNull();
    const twice = listToGraph({ ...list, actions: [] }, (a) => a.type);
    twice.nodes.push({ id: 'more', kind: 'condition', name: 'More', conditions: list.conditions, position: at });
    twice.edges.push({ from: 'conditions', port: 'true', to: 'more' });
    expect(graphToList(twice)).toBeNull();
  });

  it('finds what is wrong with a graph', () => {
    expect(
      graphProblems(
        graph([
          { from: 'trigger', port: 'next', to: 'check' },
          { from: 'check', port: 'true', to: 'tag' },
        ]),
      ),
    ).toEqual([]);
    expect(graphProblems(graph([{ from: 'check', port: 'next', to: 'tag' }]))[0]).toMatch(/has no output “next”/);
    expect(graphProblems(graph([{ from: 'check', port: 'true', to: 'nowhere' }]))[0]).toMatch(/does not exist/);
    expect(graphProblems(graph([{ from: 'tag', port: 'next', to: 'trigger' }]))[0]).toMatch(/into the trigger/);
    expect(
      graphProblems(
        graph([
          { from: 'check', port: 'true', to: 'tag' },
          { from: 'tag', port: 'next', to: 'check' },
        ]),
      )[0],
    ).toMatch(/loop/);
    expect(graphProblems(graph([], [{ id: 'Bad-Id', kind: 'trigger', name: 'Two', position: at }]))).toEqual(
      expect.arrayContaining([expect.stringMatching(/must start with a letter/), expect.stringMatching(/exactly one trigger/)]),
    );
    const sw = graph(
      [{ from: 'sw', port: 'case:paid', to: 'tag' }],
      [
        { id: 'sw', kind: 'switch', name: 'Status', value: '{{vars.s}}', cases: [{ id: 'paid', op: 'equals', value: 'paid' }] },
      ].map((n) => ({ ...n, position: at })) as WorkflowGraph['nodes'],
    );
    expect(graphProblems(sw)).toEqual([]);
    expect(graphProblems({ ...sw, edges: [{ from: 'sw', port: 'case:open', to: 'tag' }] })[0]).toMatch(/no output “case:open”/);
  });

  it('validates definitions with graphs', () => {
    const base = { name: 'G', trigger: { type: 'manual' } };
    const ok = graph([{ from: 'trigger', port: 'next', to: 'tag' }]);
    expect(workflowDefinitionSchema.safeParse({ ...base, graph: ok }).success).toBe(true);
    const both = workflowDefinitionSchema.safeParse({ ...base, graph: ok, actions: [{ type: 'assign_asn' }] });
    expect(both.success).toBe(false);
    const before = workflowDefinitionSchema.safeParse({ ...base, trigger: { type: 'analysis.before' }, graph: ok });
    expect(before.success).toBe(false);
    const loop = workflowDefinitionSchema.safeParse({
      ...base,
      graph: graph([
        { from: 'check', port: 'true', to: 'tag' },
        { from: 'tag', port: 'next', to: 'check' },
      ]),
    });
    expect(loop.success).toBe(false);
    const trash = graph(
      [],
      [{ id: 'bin', kind: 'action', name: 'Bin', action: { type: 'move_to_trash', confirm: false }, position: at }],
    );
    expect(workflowDefinitionSchema.safeParse({ ...base, graph: trash }).success).toBe(false);
    expect(workflowActions({ actions: [], graph: ok }).map((a) => a.type)).toEqual(['add_tags']);
    // Headers that the request sets itself cannot be given.
    const host = workflowDefinitionSchema.safeParse({
      ...base,
      actions: [{ type: 'http_request', url: 'https://x.example', headers: [{ name: 'Host', value: 'internal' }] }],
    });
    expect(host.success).toBe(false);
  });

  it('reads paths of placeholders', () => {
    expect(parsePath('nodes.lookup.body.items[0].name')).toEqual(['nodes', 'lookup', 'body', 'items', 0, 'name']);
    expect(parsePath('document.custom_fields["Betrag netto"]')).toEqual(['document', 'custom_fields', 'Betrag netto']);
    expect(parsePath("vars['a.b']")).toEqual(['vars', 'a.b']);
    expect(parsePath('nodes..x')).toBeNull();
    expect(parsePath('a + b')).toBeNull();
  });

  it('compares values as text or numbers', () => {
    expect(compareValue('Paid', 'equals', 'paid')).toBe(true);
    expect(compareValue(200, 'equals', '200')).toBe(true);
    expect(compareValue('EUR84,20', 'gt', '50')).toBe(true);
    expect(compareValue('2026-03-01', 'lt', '2026-04-01')).toBe(true);
    expect(compareValue('abc', 'gt', 'x')).toBe(false);
    expect(compareValue([], 'empty', '')).toBe(true);
    expect(compareValue({ a: 1 }, 'not_empty', '')).toBe(true);
    expect(compareValue('Rechnung Nr. 42', 'matches', 'nr\\.\\s*\\d+')).toBe(true);
    expect(compareValue('Stadtwerke', 'starts_with', 'stadt')).toBe(true);
  });
});
