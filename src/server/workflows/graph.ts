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
  listToGraph,
  type Action,
  type GraphEdge,
  type GraphNode,
  type RunStep,
  type WorkflowDefinition,
  type WorkflowGraph,
} from '../../shared/workflows.js';

/** Steps that only compute: they do not make a run "matched" by themselves. */
const PURE_ACTIONS = new Set<Action['type']>(['run_code', 'set_variable']);

/** The graph of a workflow of the first version: trigger → conditions (if any) → actions in order. */
export function linearToGraph(def: Pick<WorkflowDefinition, 'conditions' | 'actions'>): WorkflowGraph {
  // Node names are the labels of the actions: the run log reads as before.
  return listToGraph(def, actionLabel);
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

/** Where a waiting run goes on: the steps still to run and what the run collected. */
export interface GraphState extends Record<string, unknown> {
  stack: string[];
  matched: boolean;
  ranAction: boolean;
  stopped: boolean;
  nodes: Record<string, unknown>;
  vars: Record<string, unknown>;
  http: number;
}

export interface GraphRunResult {
  /** False when a condition (or switch) ended the run before any action: "not matched". */
  matched: boolean;
  /** The run waits (a wait step) until then; `state` is where it goes on. */
  wait?: { until: number; state: GraphState };
}

/** The time a wait step waits for: a date (midnight, local time) or a date and time. */
export function waitTarget(text: string): number {
  const s = text.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return new Date(`${s}T00:00:00`).getTime();
  return Date.parse(s);
}

/**
 * Run (or, in a dry run, plan) a graph. Throws when a step fails that has no `error` connection
 * (after recording it). `onMatch` is called once, before the first action that does more than
 * compute, or after a condition that matched (stop-after-match of the batch).
 */
export async function runGraph(
  graph: WorkflowGraph,
  env: ActionEnv,
  opts: { onMatch?: () => void; resume?: GraphState | null } = {},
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
  const resume = opts.resume ?? null;
  let matched = resume?.matched ?? false;
  let ranAction = resume?.ranAction ?? false;
  let stopped = resume?.stopped ?? false;
  if (resume) {
    env.run.nodes = resume.nodes;
    env.run.vars = resume.vars;
    env.counters.http = resume.http;
  }
  const match = () => {
    if (matched) return;
    matched = true;
    opts.onMatch?.();
  };
  const started = Date.now();
  let executed = 0;

  /** Run the nodes of a stack until it is empty; returns where to go on when a step waits. */
  const walk = async (stack: string[], inLoop: boolean): Promise<{ until: number; stack: string[] } | null> => {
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
            const response = (err as { response?: { status?: number } }).response;
            // A sensitive response stays out of the outputs here as well: only its status.
            const sensitive = node.action.type === 'http_request' && node.action.sensitive;
            env.run.nodes[node.id] = {
              error: err instanceof Error ? err.message : String(err),
              ...(response ? { response: sensitive ? { status: response.status } : response } : {}),
            };
            if (!onError.length) throw err;
            port = 'error';
          }
          break;
        }
        case 'loop': {
          await runner.flush();
          const begun = Date.now();
          const value = await renderValue(node.items, env);
          const list = Array.isArray(value) ? value : value === null || value === undefined || value === '' ? [] : null;
          if (list === null) {
            const message = `“${clip(asText(value))}” is not a list`;
            env.steps.push({
              idx: env.steps.length,
              node: node.id,
              kind: 'action',
              name: node.name,
              status: 'failed',
              details: { error: message },
              durationMs: 0,
            });
            throw new Error(`${node.name}: ${message}`);
          }
          const items = list.slice(0, node.max);
          const loopStep: RunStep = {
            idx: env.steps.length,
            node: node.id,
            kind: 'action',
            name: `${node.name}: ${items.length} element(s)`,
            status: env.dryRun ? 'planned' : 'done',
            details: { count: list.length, ...(list.length > items.length ? { cut: items.length } : {}) },
            durationMs: 0,
          };
          env.steps.push(loopStep);
          const outer = env.run.loop;
          for (let i = 0; i < items.length; i++) {
            env.run.loop = { item: items[i], index: i, count: items.length };
            env.run.nodes[node.id] = { item: items[i], index: i, count: items.length };
            if (await walk(targets(node.id, 'each').reverse(), true))
              throw new Error('Waiting is not possible inside “for each”');
          }
          await runner.flush();
          env.run.loop = outer;
          env.run.nodes[node.id] = { count: items.length, items };
          loopStep.durationMs = Date.now() - begun;
          port = 'done';
          break;
        }
        case 'wait': {
          await runner.flush();
          const text = node.mode === 'until' ? await renderTemplate(node.until, env) : '';
          const target = node.mode === 'duration' ? Date.now() + node.minutes * 60_000 : waitTarget(text);
          if (!Number.isFinite(target)) {
            const message = `“${clip(text)}” is not a date`;
            env.steps.push({
              idx: env.steps.length,
              node: node.id,
              kind: 'action',
              name: node.name,
              status: 'failed',
              details: { error: message },
              durationMs: 0,
            });
            throw new Error(`${node.name}: ${message}`);
          }
          const until = Math.min(target, Date.now() + GRAPH_LIMITS.waitDays * 86_400_000);
          const at = new Date(until).toISOString();
          env.steps.push({
            idx: env.steps.length,
            node: node.id,
            kind: 'action',
            name: `${node.name}: ${at}`,
            status: env.dryRun ? 'planned' : 'done',
            details: { until: at },
            durationMs: 0,
          });
          env.run.nodes[node.id] = { until: at };
          // A test does not wait; a time in the past does not either.
          if (env.dryRun || until <= Date.now()) {
            port = 'next';
            break;
          }
          if (inLoop) throw new Error('Waiting is not possible inside “for each”');
          return { until, stack: [...stack, ...targets(node.id, 'next').reverse()] };
        }
      }
      stack.push(...targets(node.id, port).reverse());
    }
    return null;
  };

  const waiting = await walk(resume ? [...resume.stack] : targets(trigger.id, 'next').reverse(), false);
  await runner.flush();
  if (waiting) {
    return {
      matched,
      wait: {
        until: waiting.until,
        state: {
          stack: waiting.stack,
          matched,
          ranAction,
          stopped,
          nodes: env.run.nodes,
          vars: env.run.vars,
          http: env.counters.http,
        },
      },
    };
  }
  // Nothing but computing ran because a condition said no: not matched. Otherwise the run matched.
  if (!ranAction && stopped) return { matched: false };
  match();
  return { matched: true };
}

const clip = (s: string) => (s.length > 80 ? `${s.slice(0, 80)}…` : s);
