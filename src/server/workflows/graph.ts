/**
 * Workflows as graphs (docs/standalone/workflows.md §7): nodes (trigger, if/else, switch, action)
 * joined by connections from an output (port) to the next node. A run starts at the trigger and
 * follows the connections forward, depth first; when an output leads to several nodes, they run
 * one after the other (top to bottom on the canvas). A workflow of the first version (conditions
 * and a list of actions) runs as the graph trigger → conditions → actions.
 */
import { ActionRunner, actionLabel, isFieldAction, type ActionEnv } from './actions.js';
import { compareValue, evaluateGroup } from './evaluate.js';
import { asText, renderTemplate, renderValue } from './templates.js';
import {
  GRAPH_LIMITS,
  type Action,
  type GraphEdge,
  type GraphNode,
  type WorkflowDefinition,
  type WorkflowGraph,
} from '../../shared/workflows.js';

/** Steps that only compute: they do not make a run "matched" by themselves. */
const PURE_ACTIONS = new Set<Action['type']>(['run_code', 'set_variable']);

const STEP_X = 280;

/** The graph of a workflow of the first version: trigger → conditions (if any) → actions in order. */
export function linearToGraph(def: Pick<WorkflowDefinition, 'conditions' | 'actions'>): WorkflowGraph {
  const nodes: GraphNode[] = [{ id: 'trigger', kind: 'trigger', name: 'Trigger', position: { x: 0, y: 0 } }];
  const edges: GraphEdge[] = [];
  let prev = 'trigger';
  let port = 'next';
  let x = STEP_X;
  if (def.conditions.items.length) {
    nodes.push({ id: 'conditions', kind: 'condition', name: 'Conditions', conditions: def.conditions, position: { x, y: 0 } });
    edges.push({ from: prev, port, to: 'conditions' });
    prev = 'conditions';
    port = 'true';
    x += STEP_X;
  }
  def.actions.forEach((action, i) => {
    const id = `a${i + 1}`;
    nodes.push({ id, kind: 'action', name: actionLabel(action), action, position: { x, y: 0 } });
    edges.push({ from: prev, port, to: id });
    prev = id;
    port = 'next';
    x += STEP_X;
  });
  return { nodes, edges };
}

/** The graph a workflow runs: its own, or the one of its conditions and actions. */
export function graphOf(def: Pick<WorkflowDefinition, 'conditions' | 'actions' | 'graph'>): WorkflowGraph {
  return def.graph ?? linearToGraph(def);
}

/** Replace the actions of a workflow (its list or its graph), e.g. for a dry run. */
export function mapActions<T extends Pick<WorkflowDefinition, 'actions' | 'graph'>>(
  def: T,
  fn: (a: WorkflowDefinition['actions'][number]) => WorkflowDefinition['actions'][number],
): T {
  if (!def.graph) return { ...def, actions: def.actions.map(fn) };
  return {
    ...def,
    graph: { ...def.graph, nodes: def.graph.nodes.map((n) => (n.kind === 'action' ? { ...n, action: fn(n.action) } : n)) },
  };
}

export interface GraphRunResult {
  /** False when a condition (or switch) ended the run before any action: "not matched". */
  matched: boolean;
}

/**
 * Run (or, in a dry run, plan) a graph. Throws when a step fails that has no `error` connection
 * (after recording it). `onMatch` is called once, before the first action that does more than
 * compute, or after a condition that matched (stop-after-match of the batch).
 */
export async function runGraph(
  graph: WorkflowGraph,
  env: ActionEnv,
  opts: { onMatch?: () => void } = {},
): Promise<GraphRunResult> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const outgoing = new Map<string, GraphEdge[]>();
  for (const e of graph.edges) outgoing.set(`${e.from}|${e.port}`, [...(outgoing.get(`${e.from}|${e.port}`) ?? []), e]);
  /** The nodes an output leads to, in the order they run (top to bottom, then left to right). */
  const targets = (from: string, port: string): string[] =>
    (outgoing.get(`${from}|${port}`) ?? [])
      .map((e) => byId.get(e.to))
      .filter((n): n is GraphNode => Boolean(n))
      .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
      .map((n) => n.id);

  const trigger = graph.nodes.find((n) => n.kind === 'trigger');
  if (!trigger) throw new Error('The workflow has no trigger node');
  const runner = new ActionRunner(env);
  let matched = false;
  let ranAction = false;
  let stopped = false;
  const match = () => {
    if (matched) return;
    matched = true;
    opts.onMatch?.();
  };
  const started = Date.now();
  let executed = 0;
  const stack = targets(trigger.id, 'next').reverse();
  while (stack.length) {
    const node = byId.get(stack.pop()!)!;
    if (++executed > GRAPH_LIMITS.stepsPerRun)
      throw new Error(`More than ${GRAPH_LIMITS.stepsPerRun} steps in one run - stopped`);
    if (env.signal?.aborted || Date.now() - started > GRAPH_LIMITS.runSeconds * 1000)
      throw new Error(`The run took longer than ${GRAPH_LIMITS.runSeconds / 60} minutes - stopped`);
    let port: string;
    switch (node.kind) {
      case 'trigger':
        continue;
      case 'condition': {
        // Conditions see the changes made so far.
        await runner.flush();
        const first = env.steps.length;
        const ok = await evaluateGroup(node.conditions, env);
        for (const s of env.steps.slice(first)) s.node = node.id;
        env.run.nodes[node.id] = { matched: ok };
        if (ok) match();
        else stopped = true;
        port = ok ? 'true' : 'false';
        break;
      }
      case 'switch': {
        await runner.flush();
        const begun = Date.now();
        const value = await renderValue(node.value, env);
        let hit: string | null = null;
        let error: string | null = null;
        for (const c of node.cases) {
          try {
            if (compareValue(value, c.op, await renderTemplate(c.value, env))) {
              hit = c.id;
              break;
            }
          } catch (err) {
            error = err instanceof Error ? err.message : String(err);
            break;
          }
        }
        const shown = asText(value);
        env.steps.push({
          idx: env.steps.length,
          node: node.id,
          kind: 'condition',
          name: `${node.name}: ${shown.length > 80 ? `${shown.slice(0, 80)}…` : shown}`,
          status: error ? 'failed' : hit ? 'matched' : 'not_matched',
          details: { value: shown.slice(0, 300), case: hit ?? 'default', ...(error ? { error } : {}) },
          durationMs: Date.now() - begun,
        });
        if (error) throw new Error(error);
        env.run.nodes[node.id] = { value, case: hit ?? 'default' };
        if (hit) match();
        else stopped = true;
        port = hit ? `case:${hit}` : 'default';
        break;
      }
      case 'action': {
        if (!PURE_ACTIONS.has(node.action.type)) {
          match();
          ranAction = true;
        }
        const onError = targets(node.id, 'error');
        try {
          env.run.nodes[node.id] = await runner.run(node.action, node);
          // A field change with an error path is written now: its failure takes that path.
          if (onError.length && isFieldAction(node.action.type)) await runner.flush();
          port = 'next';
        } catch (err) {
          const response = (err as { response?: unknown }).response;
          env.run.nodes[node.id] = { error: err instanceof Error ? err.message : String(err), ...(response ? { response } : {}) };
          if (!onError.length) throw err;
          port = 'error';
        }
        break;
      }
    }
    stack.push(...targets(node.id, port).reverse());
  }
  await runner.flush();
  // Nothing but computing ran because a condition said no: not matched. Otherwise the run matched.
  if (!ranAction && stopped) return { matched: false };
  match();
  return { matched: true };
}
