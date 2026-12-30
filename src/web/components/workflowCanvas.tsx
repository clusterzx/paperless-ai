/**
 * The canvas of a workflow (docs/standalone/workflows.md §10): its steps as nodes joined by
 * connections, like a node editor (React Flow). A click on a node opens its settings at the side;
 * "+" at a free output adds the next step there. A test or a past run shows on the nodes what
 * happened and what each step gave.
 */
import '@xyflow/react/dist/base.css';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  getBezierPath,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChangeset,
  type EdgeProps,
  type Node,
  type NodeChangeset,
  type NodeProps,
} from '@xyflow/react';
import {
  Bell,
  Braces,
  CalendarPlus,
  CheckCircle2,
  Copy,
  FileType2,
  FolderTree,
  GitBranch,
  Globe,
  Hash,
  History,
  Library,
  Mail,
  Plus,
  PlayCircle,
  Repeat,
  ScanText,
  Timer,
  Search,
  SkipForward,
  Sparkles,
  Split,
  Tag,
  TextCursorInput,
  Trash2,
  Type,
  UserRound,
  Variable,
  Webhook,
  X,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  graphProblems,
  IRREVERSIBLE_ACTIONS,
  reachable,
  portsOf,
  VALUE_OPS,
  workflowActions,
  type Action,
  type ActionType,
  type GraphEdge,
  type GraphNode,
  type RunStep,
  type SwitchCase,
  type TriggerType,
  type ValueOp,
  type WorkflowDefinition,
  type WorkflowGraph,
} from '@shared/workflows';
import { Badge, Button, IconButton, Input, NumberInput, Select, useToast } from './ui';
import {
  ACTION_LABELS,
  ActionEditor,
  GroupEditor,
  TriggerEditor,
  VALUE_OP_LABELS,
  newAction,
  triggerSummary,
  type EditorData,
} from './workflowForms';
import { copyText } from '../lib/clipboard';
import { useMetadata } from '../lib/metadata';
import { cn } from '../lib/format';
import { t } from '../lib/i18n';

// ---------------------------------------------------------------- what the nodes are

type Tone = 'trigger' | 'logic' | 'document' | 'ai' | 'notify' | 'data' | 'danger';

const TONES: Record<Tone, { icon: string; soft: string; mini: string }> = {
  trigger: { icon: 'text-warn', soft: 'bg-warn-soft', mini: 'var(--warn)' },
  logic: { icon: 'text-info', soft: 'bg-info-soft', mini: 'var(--info)' },
  document: { icon: 'text-accent-text', soft: 'bg-accent-soft', mini: 'var(--accent)' },
  ai: { icon: 'text-accent-2', soft: 'bg-info-soft', mini: 'var(--accent-2)' },
  notify: { icon: 'text-success', soft: 'bg-success-soft', mini: 'var(--success)' },
  data: { icon: 'text-fg', soft: 'bg-surface-3', mini: 'var(--muted)' },
  danger: { icon: 'text-danger', soft: 'bg-danger-soft', mini: 'var(--danger)' },
};

const ACTION_LOOK: Record<ActionType, { icon: LucideIcon; tone: Tone }> = {
  set_title: { icon: Type, tone: 'document' },
  add_tags: { icon: Tag, tone: 'document' },
  remove_tags: { icon: Tag, tone: 'document' },
  set_correspondent: { icon: UserRound, tone: 'document' },
  set_document_type: { icon: FileType2, tone: 'document' },
  set_storage_path: { icon: FolderTree, tone: 'document' },
  set_custom_field: { icon: TextCursorInput, tone: 'document' },
  assign_asn: { icon: Hash, tone: 'document' },
  set_owner: { icon: UserRound, tone: 'document' },
  move_to_library: { icon: Library, tone: 'document' },
  analyze: { icon: Sparkles, tone: 'ai' },
  skip_analysis: { icon: SkipForward, tone: 'ai' },
  run_ocr: { icon: ScanText, tone: 'ai' },
  ai_extract: { icon: Sparkles, tone: 'ai' },
  add_calendar_event: { icon: CalendarPlus, tone: 'notify' },
  notify_email: { icon: Mail, tone: 'notify' },
  notify_webhook: { icon: Webhook, tone: 'notify' },
  notify_inapp: { icon: Bell, tone: 'notify' },
  move_to_trash: { icon: Trash2, tone: 'danger' },
  http_request: { icon: Globe, tone: 'data' },
  run_code: { icon: Braces, tone: 'data' },
  set_variable: { icon: Variable, tone: 'data' },
  run_workflow: { icon: PlayCircle, tone: 'logic' },
};

function lookOf(node: GraphNode): { icon: LucideIcon; tone: Tone } {
  if (node.kind === 'trigger') return { icon: Zap, tone: 'trigger' };
  if (node.kind === 'condition') return { icon: GitBranch, tone: 'logic' };
  if (node.kind === 'switch') return { icon: Split, tone: 'logic' };
  if (node.kind === 'loop') return { icon: Repeat, tone: 'logic' };
  if (node.kind === 'wait') return { icon: Timer, tone: 'logic' };
  return ACTION_LOOK[node.action.type];
}

const clip = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The name shown: the trigger is always "Trigger" (in the language of the interface). */
const nameOf = (node: GraphNode) => (node.kind === 'trigger' ? t('Trigger') : node.name);

/** One line under the node: what it does. */
function subtitleOf(node: GraphNode, wf: WorkflowDefinition, workflowName?: (id: number) => string | undefined): string {
  switch (node.kind) {
    case 'trigger':
      return triggerSummary(wf.trigger);
    case 'condition':
      return node.conditions.items.length
        ? t('{n} condition(s)', { n: node.conditions.items.length })
        : t('No condition: always yes');
    case 'switch':
      return node.value ? clip(node.value) : t('No value yet');
    case 'action': {
      const a = node.action;
      if (a.type === 'http_request') return clip(`${a.method} ${a.url.replace(/^https?:\/\//, '')}`);
      if (a.type === 'add_tags' || a.type === 'remove_tags') return clip(a.names.join(', ') || '-');
      if (a.type === 'set_title') return clip(a.template);
      if (a.type === 'set_variable') return clip(a.values.map((v) => v.name).join(', '));
      if (a.type === 'run_workflow') return workflowName?.(a.workflowId) ?? '';
      return node.name === ACTION_LABELS[a.type] ? '' : ACTION_LABELS[a.type];
    }
    case 'loop':
      return node.items ? clip(node.items) : t('No list yet');
    case 'wait':
      return node.mode === 'duration' ? durationText(node.minutes) : clip(node.until || '-');
  }
}

/** "90 min", "2 h", "3 days". */
function durationText(minutes: number): string {
  if (minutes % 1440 === 0) return t('{n} day(s)', { n: minutes / 1440 });
  if (minutes % 60 === 0) return t('{n} h', { n: minutes / 60 });
  return t('{n} min', { n: minutes });
}

/** The label of an output. */
function portLabel(node: GraphNode, port: string): string {
  if (node.kind === 'condition') return port === 'true' ? t('yes') : t('no');
  if (node.kind === 'switch') {
    if (port === 'default') return t('otherwise');
    const c = node.cases.find((x) => `case:${x.id}` === port);
    return c ? clip(`${VALUE_OP_LABELS[c.op]} ${c.value}`.trim(), 18) : port;
  }
  if (node.kind === 'loop') return port === 'each' ? t('each element') : t('done');
  if (port === 'error') return t('error');
  return '';
}

// ---------------------------------------------------------------- what a run did

export interface CanvasRun {
  label: string;
  steps: RunStep[];
  /** Outputs of the nodes (a test); a past run has the ones kept in its steps. */
  outputs?: Record<string, unknown>;
}

type NodeState = 'ok' | 'failed' | 'no' | 'planned';

function stateOf(run: CanvasRun, node: GraphNode): NodeState | null {
  const steps = run.steps.filter((s) => s.node === node.id);
  const output = run.outputs?.[node.id] as { matched?: boolean; case?: string; error?: string } | undefined;
  if (!steps.length && output === undefined) return null;
  if (steps.some((s) => s.status === 'failed') || output?.error) return 'failed';
  if (node.kind === 'condition' && output?.matched === false) return 'no';
  if (node.kind === 'switch' && (output?.case === 'default' || steps.some((s) => s.status === 'not_matched'))) return 'no';
  if (steps.every((s) => s.status === 'planned')) return 'planned';
  return 'ok';
}

function outputOf(run: CanvasRun, nodeId: string): unknown {
  if (run.outputs && nodeId in run.outputs) return run.outputs[nodeId];
  const step = [...run.steps].reverse().find((s) => s.node === nodeId && 'output' in s.details);
  return step?.details.output;
}

// ---------------------------------------------------------------- nodes and edges on the canvas

interface NodeData extends Record<string, unknown> {
  node: GraphNode;
  subtitle: string;
  state: NodeState | null;
  /** A run is shown and this node did not run in it. */
  idle: boolean;
  connected: string[];
}
type FlowNode = Node<NodeData, 'wf'>;
type FlowEdge = Edge<{ error: boolean }, 'wf'>;

const CanvasContext = createContext<{ readOnly: boolean; onAdd: (from: string, port: string) => void }>({
  readOnly: true,
  onAdd: () => undefined,
});

const SIZE = 84;

function WfNode({ data, selected }: NodeProps<FlowNode>) {
  const { readOnly, onAdd } = useContext(CanvasContext);
  const { node, state, idle } = data;
  const look = lookOf(node);
  const tone = TONES[look.tone];
  const Icon = look.icon;
  const ports = portsOf(node);
  const right = ports.filter((p) => p !== 'error');
  const height = Math.max(SIZE, right.length * 30 + 12);
  const irreversible = node.kind === 'action' && IRREVERSIBLE_ACTIONS.includes(node.action.type);
  return (
    // As wide as the name below, so that "fit to view" keeps the names in sight.
    <div className={cn('flex w-44 flex-col items-center', idle && 'opacity-45')}>
      <div
        style={{ height }}
        className={cn(
          'relative grid w-[84px] place-items-center border-2 bg-surface shadow-card transition-[border-color,box-shadow]',
          node.kind === 'trigger' ? 'rounded-l-[42px] rounded-r-2xl' : 'rounded-2xl',
          selected ? 'border-accent ring-4 ring-accent/20' : 'border-border-strong',
          state === 'failed' && 'border-danger',
          state === 'ok' && !selected && 'border-success',
        )}
      >
        {node.kind !== 'trigger' && <Handle type="target" position={Position.Left} isConnectable={!readOnly} />}
        <span className={cn('grid size-12 place-items-center rounded-xl', tone.soft)}>
          <Icon className={cn('size-6', tone.icon)} aria-hidden />
        </span>
        {state && (
          <span className="absolute -top-2.5 -right-2.5 rounded-full bg-surface">
            {state === 'failed' ? (
              <XCircle className="size-5 text-danger" aria-label={t('failed')} />
            ) : state === 'no' ? (
              <XCircle className="size-5 text-faint" aria-label={t('no')} />
            ) : (
              <CheckCircle2 className={cn('size-5', state === 'planned' ? 'text-info' : 'text-success')} aria-label={t('ran')} />
            )}
          </span>
        )}
        {irreversible && (
          <span
            className="absolute -top-2 -left-2 size-3.5 rounded-full border-2 border-surface bg-warn"
            title={t('What this step sends cannot be undone')}
          />
        )}
        {right.map((port, i) => {
          const top = `${((i + 1) / (right.length + 1)) * 100}%`;
          const label = portLabel(node, port);
          const free = !data.connected.includes(port);
          return (
            <div key={port}>
              <Handle id={port} type="source" position={Position.Right} style={{ top }} isConnectable={!readOnly} />
              {label && (
                <span
                  className="pointer-events-none absolute left-full ml-2.5 -translate-y-1/2 rounded bg-surface/80 px-1 text-[10px] whitespace-nowrap text-muted"
                  style={{ top }}
                >
                  {label}
                </span>
              )}
              {free && !readOnly && (
                <button
                  type="button"
                  aria-label={t('Add a step after {name}', { name: label ? `${nameOf(node)} (${label})` : nameOf(node) })}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAdd(node.id, port);
                  }}
                  className="nodrag nopan absolute flex -translate-y-1/2 items-center"
                  style={{ top, left: `calc(100% + ${label ? 14 + label.length * 5.5 : 10}px)` }}
                >
                  <span className="h-px w-5 bg-border-strong" />
                  <span className="grid size-5 place-items-center rounded-md border border-border-strong bg-surface text-muted hover:border-accent hover:text-accent">
                    <Plus className="size-3" />
                  </span>
                </button>
              )}
            </div>
          );
        })}
        {ports.includes('error') && (
          // The error output: on the right, below the main one (its connections are dashed red).
          <>
            <Handle
              id="error"
              type="source"
              position={Position.Right}
              className="wf-error"
              style={{ top: '82%' }}
              isConnectable={!readOnly}
            />
            {data.connected.includes('error') && (
              <span
                className="pointer-events-none absolute left-full ml-2.5 -translate-y-1/2 rounded bg-surface/80 px-1 text-[10px] text-danger"
                style={{ top: '82%' }}
              >
                {t('error')}
              </span>
            )}
          </>
        )}
      </div>
      <div className="mt-2.5 w-44 text-center text-xs leading-tight font-medium text-fg">{clip(nameOf(node), 60)}</div>
      {data.subtitle && <div className="mt-0.5 w-44 truncate text-center text-[11px] text-faint">{data.subtitle}</div>}
    </div>
  );
}

function WfEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
  markerEnd,
}: EdgeProps<FlowEdge>) {
  const { readOnly } = useContext(CanvasContext);
  const { deleteElements } = useReactFlow();
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke: selected ? 'var(--accent)' : data?.error ? 'var(--danger)' : 'var(--border-strong)',
          strokeWidth: 2,
          strokeDasharray: data?.error ? '6 4' : undefined,
        }}
      />
      {selected && !readOnly && (
        <EdgeLabelRenderer>
          <button
            type="button"
            aria-label={t('Remove the connection')}
            className="nodrag nopan pointer-events-auto absolute grid size-6 place-items-center rounded-full border border-border bg-surface text-muted shadow hover:text-danger"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            onClick={() => void deleteElements({ edges: [{ id }] })}
          >
            <X className="size-3.5" />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const NODE_TYPES = { wf: WfNode };
const EDGE_TYPES = { wf: WfEdge };

const edgeId = (e: GraphEdge) => `${e.from}|${e.port}|${e.to}`;

// ---------------------------------------------------------------- adding steps

interface PaletteItem {
  key: string;
  label: string;
  group: string;
  icon: LucideIcon;
  tone: Tone;
  make: () =>
    { kind: 'condition' } | { kind: 'switch' } | { kind: 'loop' } | { kind: 'wait' } | { kind: 'action'; action: Action };
}

function paletteItems(actionTypes: ActionType[]): PaletteItem[] {
  const groupOf = (type: ActionType) => {
    const tone = ACTION_LOOK[type].tone;
    if (tone === 'logic') return t('Logic');
    if (tone === 'document' || tone === 'danger') return t('Change the document');
    if (tone === 'ai') return t('AI and OCR');
    if (tone === 'notify') return t('Notify');
    return t('Data and code');
  };
  return [
    {
      key: 'condition',
      label: t('If / else'),
      group: t('Logic'),
      icon: GitBranch,
      tone: 'logic',
      make: () => ({ kind: 'condition' }),
    },
    {
      key: 'switch',
      label: t('Branch by value'),
      group: t('Logic'),
      icon: Split,
      tone: 'logic',
      make: () => ({ kind: 'switch' }),
    },
    { key: 'loop', label: t('For each element'), group: t('Logic'), icon: Repeat, tone: 'logic', make: () => ({ kind: 'loop' }) },
    { key: 'wait', label: t('Wait'), group: t('Logic'), icon: Timer, tone: 'logic', make: () => ({ kind: 'wait' }) },
    ...actionTypes.map((type): PaletteItem => ({
      key: type,
      label: ACTION_LABELS[type],
      group: groupOf(type),
      icon: ACTION_LOOK[type].icon,
      tone: ACTION_LOOK[type].tone,
      make: () => ({ kind: 'action', action: newAction(type) }),
    })),
  ];
}

function Palette({ items, onPick, onClose }: { items: PaletteItem[]; onPick: (item: PaletteItem) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const shown = items.filter((i) => i.label.toLowerCase().includes(q.trim().toLowerCase()));
  const groups = [...new Set(shown.map((i) => i.group))];
  return (
    <aside aria-label={t('Add a step')} className="flex h-full w-80 flex-col border-l border-border bg-surface shadow-lg">
      <div className="flex items-center justify-between gap-2 border-b border-border p-3">
        <h3 className="text-sm font-semibold">{t('Add a step')}</h3>
        <IconButton label={t('Close')} onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="relative p-3">
        <Search className="pointer-events-none absolute top-1/2 left-5.5 size-4 -translate-y-1/2 text-faint" />
        <Input
          autoFocus
          aria-label={t('Search steps')}
          className="pl-8"
          placeholder={t('Search…')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {groups.map((g) => (
          <div key={g} className="mb-2">
            <div className="px-2 py-1 text-[11px] font-semibold tracking-wide text-faint uppercase">{g}</div>
            {shown
              .filter((i) => i.group === g)
              .map((i) => {
                const Icon = i.icon;
                return (
                  <button
                    key={i.key}
                    type="button"
                    onClick={() => onPick(i)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-fg hover:bg-surface-2"
                  >
                    <span className={cn('grid size-7 place-items-center rounded-lg', TONES[i.tone].soft)}>
                      <Icon className={cn('size-4', TONES[i.tone].icon)} />
                    </span>
                    {i.label}
                  </button>
                );
              })}
          </div>
        ))}
        {!shown.length && <p className="px-2 text-sm text-faint">{t('Nothing found.')}</p>}
      </div>
    </aside>
  );
}

// ---------------------------------------------------------------- the settings of a node

function SwitchEditor({ node, onChange }: { node: Extract<GraphNode, { kind: 'switch' }>; onChange: (n: GraphNode) => void }) {
  const setCase = (i: number, c: Partial<SwitchCase>) =>
    onChange({ ...node, cases: node.cases.map((x, j) => (j === i ? { ...x, ...c } : x)) });
  const nextId = () => {
    for (let n = 1; ; n++) if (!node.cases.some((c) => c.id === `c${n}`)) return `c${n}`;
  };
  return (
    <div className="space-y-3">
      <label className="block space-y-1">
        <span className="text-sm font-medium">{t('Value')}</span>
        <Input
          className="font-mono text-xs"
          placeholder="{{nodes.lookup.body.status}}"
          value={node.value}
          onChange={(e) => onChange({ ...node, value: e.target.value })}
        />
      </label>
      <div className="space-y-1.5">
        <span className="text-sm font-medium">{t('Cases (the first that matches)')}</span>
        {node.cases.map((c, i) => (
          <div key={c.id} className="grid grid-cols-[9rem_1fr_auto] items-center gap-1.5">
            <Select
              aria-label={t('Case {n}: comparison', { n: i + 1 })}
              value={c.op}
              onChange={(e) => setCase(i, { op: e.target.value as ValueOp })}
            >
              {VALUE_OPS.map((op) => (
                <option key={op} value={op}>
                  {VALUE_OP_LABELS[op]}
                </option>
              ))}
            </Select>
            <Input
              aria-label={t('Case {n}: value', { n: i + 1 })}
              value={c.value}
              onChange={(e) => setCase(i, { value: e.target.value })}
            />
            <IconButton
              label={t('Remove case {n}', { n: i + 1 })}
              onClick={() => onChange({ ...node, cases: node.cases.filter((_, j) => j !== i) })}
            >
              <X className="size-3.5" />
            </IconButton>
          </div>
        ))}
        <Button
          size="sm"
          variant="ghost"
          icon={<Plus className="size-3.5" />}
          onClick={() => onChange({ ...node, cases: [...node.cases, { id: nextId(), op: 'equals', value: '' }] })}
        >
          {t('Add case')}
        </Button>
        <p className="text-xs text-faint">{t('Each case has its own output; none matching: “otherwise”.')}</p>
      </div>
    </div>
  );
}

function LoopEditor({ node, onChange }: { node: Extract<GraphNode, { kind: 'loop' }>; onChange: (n: GraphNode) => void }) {
  return (
    <div className="space-y-3">
      <label className="block space-y-1">
        <span className="text-sm font-medium">{t('List')}</span>
        <Input
          className="font-mono text-xs"
          placeholder="{{nodes.http1.body.items}}"
          value={node.items}
          onChange={(e) => onChange({ ...node, items: e.target.value })}
        />
        <span className="block text-xs text-faint">
          {t('A placeholder that gives a list: the output of an HTTP request or code, {example} …', {
            example: '{{document.tags}}',
          })}
        </span>
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-medium">{t('At most this many elements')}</span>
        <NumberInput min={1} max={500} value={node.max} onChange={(max) => onChange({ ...node, max })} />
      </label>
      <p className="text-xs text-faint">
        {t(
          'The steps after “each element” run once per element and read it as {item} ({index} counts from 0). Then the run goes on at “done”.',
          {
            item: '{{loop.item}}',
            index: '{{loop.index}}',
          },
        )}
      </p>
    </div>
  );
}

function WaitEditor({ node, onChange }: { node: Extract<GraphNode, { kind: 'wait' }>; onChange: (n: GraphNode) => void }) {
  return (
    <div className="space-y-3">
      <Select
        aria-label={t('Wait')}
        value={node.mode}
        onChange={(e) => onChange({ ...node, mode: e.target.value as 'duration' })}
      >
        <option value="duration">{t('for some time')}</option>
        <option value="until">{t('until a date')}</option>
      </Select>
      {node.mode === 'duration' ? (
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t('Minutes')}</span>
          <NumberInput min={1} max={43200} value={node.minutes} onChange={(minutes) => onChange({ ...node, minutes })} />
          <span className="block text-xs text-faint">{durationText(node.minutes)}</span>
        </label>
      ) : (
        <label className="block space-y-1">
          <span className="text-sm font-medium">{t('Date or date and time')}</span>
          <Input
            className="font-mono text-xs"
            placeholder="{{document.custom_fields.Fälligkeit}}"
            value={node.until}
            onChange={(e) => onChange({ ...node, until: e.target.value })}
          />
          <span className="block text-xs text-faint">
            {t('e.g. {example}; a date in the past does not wait.', { example: '2027-01-31, 2027-01-31T09:00' })}
          </span>
        </label>
      )}
      <p className="text-xs text-faint">
        {t('The run is kept and goes on later, also after a restart (at most 30 days). A test does not wait.')}
      </p>
    </div>
  );
}

/** What a trigger gives (`{{trigger.…}}`). */
const TRIGGER_DATA: Partial<Record<TriggerType, string[]>> = {
  'document.added': ['channel', 'mailFrom', 'mailSubject', 'folder', 'filename'],
  'document.updated': ['fields'],
  'date.reached': ['date'],
  'ocr.finished': ['outcome', 'scoreBefore', 'scoreAfter', 'chars', 'pages', 'error'],
  'analysis.failed': ['reason', 'attempts', 'maxAttempts', 'final'],
  'webhook.incoming': ['body', 'query', 'headers'],
  'workflow.called': ['input', 'from.workflow', 'from.runId'],
};

/** Placeholders a node can use: the document, the trigger, earlier steps and variables (a click copies). */
function Placeholders({
  wf,
  graph,
  nodeId,
  run,
}: {
  wf: WorkflowDefinition;
  graph: WorkflowGraph;
  nodeId: string;
  run: CanvasRun | null;
}) {
  const toast = useToast();
  const meta = useMetadata();
  const before = useMemo(() => {
    const seen = new Set<string>();
    const queue = [nodeId];
    while (queue.length) {
      const id = queue.shift()!;
      for (const e of graph.edges) {
        if (e.to !== id || seen.has(e.from)) continue;
        seen.add(e.from);
        queue.push(e.from);
      }
    }
    return graph.nodes.filter((n) => seen.has(n.id) && n.kind !== 'trigger');
  }, [graph, nodeId]);
  const groups: { title: string; items: string[] }[] = [
    {
      title: t('Document'),
      items: [
        'title',
        'correspondent',
        'document_type',
        'tags',
        'created',
        'asn',
        'library',
        'url',
        'content',
        ...meta.customFields
          .slice(0, 20)
          .map((f) => (/^[\w$-]+$/.test(f.name) ? `custom_fields.${f.name}` : `custom_fields["${f.name}"]`)),
      ].map((k) => `{{document.${k}}}`),
    },
    { title: t('Trigger'), items: (TRIGGER_DATA[wf.trigger.type] ?? []).map((k) => `{{trigger.${k}}}`) },
    {
      title: t('Earlier steps'),
      items: before.flatMap((n) => {
        const out = run ? outputOf(run, n.id) : undefined;
        const keys = out && typeof out === 'object' && !Array.isArray(out) ? Object.keys(out).slice(0, 8) : [];
        const body = (out as { body?: unknown } | undefined)?.body;
        const bodyKeys =
          body && typeof body === 'object' && !Array.isArray(body)
            ? Object.keys(body)
                .slice(0, 8)
                .map((k) => `body.${k}`)
            : [];
        return [
          `{{nodes.${n.id}}}`,
          ...[...keys.filter((k) => k !== 'body' || !bodyKeys.length), ...bodyKeys].map((k) => `{{nodes.${n.id}.${k}}}`),
        ];
      }),
    },
    {
      title: t('For each element'),
      items: graph.nodes.some((n) => n.kind === 'loop' && reachable(graph, n.id, 'each').has(nodeId))
        ? ['{{loop.item}}', '{{loop.index}}', '{{loop.count}}']
        : [],
    },
    {
      title: t('Variables'),
      items: before.flatMap((n) =>
        n.kind === 'action' && n.action.type === 'set_variable' ? n.action.values.map((v) => `{{vars.${v.name}}}`) : [],
      ),
    },
  ].filter((g) => g.items.length);
  const copy = (s: string) =>
    void copyText(s).then(
      () => toast.success(t('Copied: {text}', { text: s })),
      () => toast.error(t('Copying failed')),
    );
  return (
    <details className="rounded-xl border border-border">
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{t('Placeholders')}</summary>
      <div className="space-y-2 px-3 pb-3">
        <p className="text-xs text-faint">
          {t('A click copies; paste it into a field above. Run a test to see the outputs of earlier steps.')}
        </p>
        {groups.map((g) => (
          <div key={g.title}>
            <div className="mb-1 text-[11px] font-semibold tracking-wide text-faint uppercase">{g.title}</div>
            <div className="flex flex-wrap gap-1">
              {g.items.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => copy(p)}
                  className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-muted ring-1 ring-border hover:text-fg"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function NodePanel({
  node,
  wf,
  setWf,
  graph,
  data,
  run,
  readOnly,
  trigger,
  onChange,
  onRemove,
  onClose,
}: {
  node: GraphNode;
  wf: WorkflowDefinition;
  setWf: (w: WorkflowDefinition) => void;
  graph: WorkflowGraph;
  data: EditorData;
  run: CanvasRun | null;
  readOnly: boolean;
  trigger: { token: string; canRenew: boolean; onRenew: () => void };
  onChange: (n: GraphNode) => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const look = lookOf(node);
  const Icon = look.icon;
  const steps = run?.steps.filter((s) => s.node === node.id) ?? [];
  const output = run ? outputOf(run, node.id) : undefined;
  const ref = `{{nodes.${node.id}}}`;
  return (
    <aside
      aria-label={t('Settings of the step')}
      className="flex h-full w-[min(30rem,100%)] flex-col border-l border-border bg-surface shadow-lg"
    >
      <div className="flex items-start gap-2.5 border-b border-border p-3">
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', TONES[look.tone].soft)}>
          <Icon className={cn('size-5', TONES[look.tone].icon)} />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          {node.kind === 'trigger' ? (
            <h3 className="py-1.5 text-sm font-semibold">{t('Trigger')}</h3>
          ) : (
            <Input
              aria-label={t('Name of the step')}
              value={node.name}
              readOnly={readOnly}
              onChange={(e) => onChange({ ...node, name: e.target.value })}
            />
          )}
          {node.kind !== 'trigger' && (
            <button
              type="button"
              className="flex items-center gap-1 font-mono text-[11px] text-faint hover:text-fg"
              title={t('Its output in later steps')}
              onClick={() =>
                void copyText(ref).then(
                  () => toast.success(t('Copied: {text}', { text: ref })),
                  () => toast.error(t('Copying failed')),
                )
              }
            >
              {ref} <Copy className="size-3" />
            </button>
          )}
        </div>
        <IconButton label={t('Close')} onClick={onClose}>
          <X className="size-4" />
        </IconButton>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {node.kind === 'action' && IRREVERSIBLE_ACTIONS.includes(node.action.type) && (
          <Badge tone="warn">{t('What this step sends cannot be undone')}</Badge>
        )}
        {node.kind === 'trigger' && (
          <TriggerEditor
            wf={wf}
            setWf={setWf}
            token={trigger.token}
            canRenew={trigger.canRenew}
            onRenew={trigger.onRenew}
            exclude={['analysis.before']}
          />
        )}
        {node.kind === 'condition' && (
          <div className="space-y-2">
            <GroupEditor group={node.conditions} data={data} onChange={(conditions) => onChange({ ...node, conditions })} />
            <p className="text-xs text-faint">{t('Output “yes” when they apply, “no” otherwise.')}</p>
          </div>
        )}
        {node.kind === 'switch' && <SwitchEditor node={node} onChange={onChange} />}
        {node.kind === 'loop' && <LoopEditor node={node} onChange={onChange} />}
        {node.kind === 'wait' && <WaitEditor node={node} onChange={onChange} />}
        {node.kind === 'action' && (
          <ActionEditor a={node.action} id={node.id} wf={wf} data={data} onChange={(action) => onChange({ ...node, action })} />
        )}
        {node.kind !== 'trigger' && <Placeholders wf={wf} graph={graph} nodeId={node.id} run={run} />}
        {run && (
          <div className="space-y-1.5 rounded-xl border border-border p-3">
            <div className="flex items-center gap-1.5 text-sm font-medium">
              <History className="size-4 text-faint" /> {run.label}
            </div>
            {!steps.length && output === undefined ? (
              <p className="text-xs text-faint">{t('This step did not run.')}</p>
            ) : (
              <>
                {steps.map((s) => (
                  <div key={s.idx} className="text-xs">
                    <span className={cn('font-medium', s.status === 'failed' ? 'text-danger' : 'text-fg')}>{s.name}</span>
                    {typeof s.details.error === 'string' && <div className="text-danger">{s.details.error}</div>}
                  </div>
                ))}
                {output !== undefined && (
                  <pre className="max-h-64 overflow-auto rounded-lg bg-surface-2 p-2 font-mono text-[11px] text-muted">
                    {JSON.stringify(output, null, 2)}
                  </pre>
                )}
              </>
            )}
          </div>
        )}
      </div>
      {node.kind !== 'trigger' && !readOnly && (
        <div className="border-t border-border p-3">
          <Button variant="destructive" size="sm" icon={<Trash2 className="size-3.5" />} onClick={onRemove}>
            {t('Remove the step')}
          </Button>
        </div>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- the canvas

export interface WorkflowCanvasProps {
  wf: WorkflowDefinition;
  setWf: (w: WorkflowDefinition) => void;
  data: EditorData;
  readOnly: boolean;
  actionTypes: ActionType[];
  trigger: { token: string; canRenew: boolean; onRenew: () => void };
  /** A test or a past run shown on the nodes. */
  run: CanvasRun | null;
  onClearRun: () => void;
  /** Extra buttons in the toolbar (test, past runs). */
  toolbar?: ReactNode;
  /** Open the settings of this node (e.g. the one a save refused). */
  focus?: { id: string } | null;
}

/** A free id for a new node: `http1`, `if2` … */
function freeId(graph: WorkflowGraph, base: string): string {
  for (let n = 1; ; n++) if (!graph.nodes.some((x) => x.id === `${base}${n}`)) return `${base}${n}`;
}

const ID_BASE: Partial<Record<ActionType, string>> = {
  http_request: 'http',
  run_code: 'code',
  set_variable: 'set',
  ai_extract: 'ai',
  notify_email: 'mail',
};

function reaches(graph: WorkflowGraph, from: string, to: string): boolean {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length) {
    const id = queue.shift()!;
    if (id === to) return true;
    for (const e of graph.edges) {
      if (e.from !== id || seen.has(e.to)) continue;
      seen.add(e.to);
      queue.push(e.to);
    }
  }
  return false;
}

function Canvas({ wf, setWf, data, readOnly, actionTypes, trigger, run, onClearRun, toolbar, focus }: WorkflowCanvasProps) {
  const graph = wf.graph!;
  const flow = useReactFlow();
  const [selected, setSelected] = useState<string | null>(null);
  const [focused, setFocused] = useState(focus);
  if (focus !== focused) {
    // A new request to show a node (state from props, without an effect).
    setFocused(focus);
    if (focus) setSelected(focus.id);
  }
  const [palette, setPalette] = useState<{ from: string; port: string } | null | false>(false);
  const items = useMemo(() => paletteItems(actionTypes), [actionTypes]);
  const problems = useMemo(() => graphProblems(graph), [graph]);

  const setGraph = (g: WorkflowGraph) => {
    // A target library of "move to a library" must be among the allowed ones.
    const targets = workflowActions({ actions: [], graph: g }).flatMap((a) =>
      a.type === 'move_to_library' && a.libraryId ? [a.libraryId] : [],
    );
    setWf({ ...wf, graph: g, allowedLibraries: [...new Set(targets)] });
  };

  // The nodes as the graph describes them (data, position, selection).
  const derived = useMemo(
    (): FlowNode[] =>
      graph.nodes.map((n) => {
        const state = run ? stateOf(run, n) : null;
        return {
          id: n.id,
          type: 'wf',
          position: n.position,
          selected: n.id === selected,
          deletable: !readOnly && n.kind !== 'trigger',
          data: {
            node: n,
            subtitle: subtitleOf(n, wf, (id) => data.workflows.find((w) => w.id === id)?.name),
            state,
            idle: Boolean(run) && state === null && n.kind !== 'trigger',
            connected: graph.edges.filter((e) => e.from === n.id).map((e) => e.port),
          },
        };
      }),
    [graph, run, selected, readOnly, wf, data.workflows],
  );
  // The nodes React Flow works with: what it measured and the position while dragging stay here, so a
  // node is never drawn unmeasured (hidden) and dragging does not change the whole workflow each frame.
  const [nodes, setNodes] = useState<FlowNode[]>(derived);
  const [shown, setShown] = useState(derived);
  if (derived !== shown) {
    setShown(derived);
    const current = new Map(nodes.map((n) => [n.id, n]));
    setNodes(
      derived.map((d) => {
        const l = current.get(d.id);
        return l ? { ...d, measured: l.measured, dragging: l.dragging, position: l.dragging ? l.position : d.position } : d;
      }),
    );
  }
  const edges = useMemo(
    (): FlowEdge[] =>
      graph.edges.map((e) => ({
        id: edgeId(e),
        type: 'wf',
        source: e.from,
        sourceHandle: e.port,
        target: e.to,
        deletable: !readOnly,
        data: { error: e.port === 'error' },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: e.port === 'error' ? 'var(--danger)' : 'var(--border-strong)',
        },
      })),
    [graph, readOnly],
  );

  const onNodesChange = (changes: NodeChangeset<FlowNode>) => {
    const next = changes.applyTo(nodes);
    setNodes(next);
    let g = graph;
    const moved = new Set<string>();
    for (const c of changes.toArray()) {
      if (c.type === 'position' && c.dragging !== true) moved.add(c.id);
      else if (c.type === 'remove') {
        if (g.nodes.find((n) => n.id === c.id)?.kind === 'trigger') continue;
        g = { nodes: g.nodes.filter((n) => n.id !== c.id), edges: g.edges.filter((e) => e.from !== c.id && e.to !== c.id) };
        if (selected === c.id) setSelected(null);
      } else if (c.type === 'select') {
        if (c.selected) setSelected(c.id);
        else if (selected === c.id) setSelected(null);
      }
    }
    // A move is written into the workflow once it ends (drop, or a step with the arrow keys).
    if (moved.size) {
      const at = new Map(next.filter((n) => moved.has(n.id)).map((n) => [n.id, n.position]));
      g = {
        ...g,
        nodes: g.nodes.map((n) => {
          const p = at.get(n.id);
          return p ? { ...n, position: { x: Math.round(p.x), y: Math.round(p.y) } } : n;
        }),
      };
    }
    if (g !== graph) setGraph(g);
  };
  const onEdgesChange = (changes: EdgeChangeset<FlowEdge>) => {
    const removed = new Set(
      changes
        .toArray()
        .filter((c) => c.type === 'remove')
        .map((c) => c.id),
    );
    if (removed.size) setGraph({ ...graph, edges: graph.edges.filter((e) => !removed.has(edgeId(e))) });
  };
  const valid = (c: Connection | FlowEdge) => {
    const source = 'source' in c ? c.source : null;
    const target = 'target' in c ? c.target : null;
    if (!source || !target || source === target) return false;
    if (graph.nodes.find((n) => n.id === target)?.kind === 'trigger') return false;
    // A workflow runs forward only: no connection that closes a loop.
    return !reaches(graph, target, source);
  };
  const onConnect = (c: Connection) => {
    if (!valid(c)) return;
    const e: GraphEdge = { from: c.source, port: c.sourceHandle ?? 'next', to: c.target };
    if (graph.edges.some((x) => edgeId(x) === edgeId(e))) return;
    setGraph({ ...graph, edges: [...graph.edges, e] });
  };

  const add = (item: PaletteItem, from: { from: string; port: string } | null) => {
    const made = item.make();
    const base =
      made.kind === 'action'
        ? (ID_BASE[made.action.type] ?? 'step')
        : made.kind === 'condition'
          ? 'if'
          : made.kind === 'loop'
            ? 'each'
            : made.kind;
    const id = freeId(graph, base);
    const source = from ? graph.nodes.find((n) => n.id === from.from) : undefined;
    let position: { x: number; y: number };
    if (source) {
      const right = portsOf(source).filter((p) => p !== 'error');
      const i = Math.max(0, right.indexOf(from!.port));
      position =
        from!.port === 'error'
          ? { x: source.position.x + 260, y: source.position.y + 180 }
          : { x: source.position.x + 260, y: source.position.y + (i - (right.length - 1) / 2) * 150 };
    } else {
      const box = document.querySelector('.wf-canvas')?.getBoundingClientRect();
      const p = box
        ? flow.screenToFlowPosition({ x: box.left + box.width / 2 - 140, y: box.top + box.height / 2 - 60 })
        : { x: 300, y: 0 };
      position = { x: Math.round(p.x), y: Math.round(p.y) };
    }
    // Not on top of another node.
    while (graph.nodes.some((n) => Math.abs(n.position.x - position.x) < 120 && Math.abs(n.position.y - position.y) < 120))
      position = { ...position, y: position.y + 150 };
    const node: GraphNode =
      made.kind === 'condition'
        ? { id, kind: 'condition', name: t('If / else'), conditions: { op: 'all', items: [] }, position }
        : made.kind === 'switch'
          ? {
              id,
              kind: 'switch',
              name: t('Branch by value'),
              value: '',
              cases: [{ id: 'c1', op: 'equals', value: '' }],
              position,
            }
          : made.kind === 'loop'
            ? { id, kind: 'loop', name: t('For each element'), items: '', max: 100, position }
            : made.kind === 'wait'
              ? { id, kind: 'wait', name: t('Wait'), mode: 'duration', minutes: 60, until: '', position }
              : { id, kind: 'action', name: ACTION_LABELS[made.action.type], action: made.action, position };
    setGraph({
      nodes: [...graph.nodes, node],
      edges: from ? [...graph.edges, { from: from.from, port: from.port, to: id }] : graph.edges,
    });
    setPalette(false);
    setSelected(id);
    // The new step comes into view (once it is drawn, next to the opened settings).
    setTimeout(() => void flow.fitView({ padding: 0.25, maxZoom: 1, duration: 250 }), 60);
  };

  const context = useMemo(
    () => ({
      readOnly,
      onAdd: (from: string, port: string) => {
        setSelected(null);
        setPalette({ from, port });
      },
    }),
    [readOnly],
  );
  const selectedNode = graph.nodes.find((n) => n.id === selected) ?? null;
  const updateNode = (n: GraphNode) => setGraph({ ...graph, nodes: graph.nodes.map((x) => (x.id === n.id ? n : x)) });
  const removeNode = (id: string) => {
    setGraph({ nodes: graph.nodes.filter((n) => n.id !== id), edges: graph.edges.filter((e) => e.from !== id && e.to !== id) });
    setSelected(null);
  };

  return (
    <CanvasContext.Provider value={context}>
      <div className="wf-canvas relative flex h-[72vh] min-h-[520px] overflow-hidden rounded-2xl border border-border bg-canvas">
        <div className="relative min-w-0 flex-1">
          <ReactFlow<FlowNode, FlowEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            isValidConnection={valid}
            onPaneClick={() => (setSelected(null), setPalette(false))}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            deleteKeyCode={readOnly ? null : ['Backspace', 'Delete']}
            fitView
            fitViewOptions={{ padding: 0.3, maxZoom: 1 }}
            minZoom={0.2}
            maxZoom={1.75}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={22} size={1.4} color="var(--border-strong)" />
            <Controls showInteractive={false} />
            <MiniMap
              pannable
              zoomable
              style={{ width: 140, height: 90 }}
              nodeColor={(n) => TONES[lookOf((n.data as NodeData).node).tone].mini}
              maskColor="rgb(0 0 0 / 0.08)"
            />
            <Panel position="top-left" className="flex flex-wrap items-center gap-2">
              {!readOnly && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Plus className="size-3.5" />}
                  onClick={() => (setSelected(null), setPalette(null))}
                >
                  {t('Add a step')}
                </Button>
              )}
              {toolbar}
              {run && (
                <span className="flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 text-xs text-muted shadow-sm">
                  <History className="size-3.5" /> {run.label}
                  <IconButton label={t('Hide the run')} onClick={onClearRun}>
                    <X className="size-3" />
                  </IconButton>
                </span>
              )}
            </Panel>
            {problems.length > 0 && (
              <Panel position="bottom-center">
                <div className="rounded-lg border border-danger/40 bg-danger-soft px-3 py-1.5 text-xs text-danger shadow">
                  {problems[0]}
                </div>
              </Panel>
            )}
          </ReactFlow>
        </div>
        {palette !== false && <Palette items={items} onPick={(i) => add(i, palette)} onClose={() => setPalette(false)} />}
        {palette === false && selectedNode && (
          <NodePanel
            node={selectedNode}
            wf={wf}
            setWf={setWf}
            graph={graph}
            data={data}
            run={run}
            readOnly={readOnly}
            trigger={trigger}
            onChange={updateNode}
            onRemove={() => removeNode(selectedNode.id)}
            onClose={() => setSelected(null)}
          />
        )}
      </div>
    </CanvasContext.Provider>
  );
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

/** A new graph: only the trigger. */
export function emptyGraph(): WorkflowGraph {
  return { nodes: [{ id: 'trigger', kind: 'trigger', name: t('Trigger'), position: { x: 0, y: 0 } }], edges: [] };
}
