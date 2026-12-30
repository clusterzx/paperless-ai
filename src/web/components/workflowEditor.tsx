/**
 * Editor of a workflow: When (trigger) / If (conditions, nested groups) / Then (actions) as a list,
 * or the canvas of a graph (workflowCanvas.tsx); dry run against a document, and the run log
 * (docs/standalone/workflows.md §10).
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  FlaskConical,
  LayoutList,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Undo2,
  Workflow as WorkflowIcon,
  X,
} from 'lucide-react';
import type { LibraryInfo, PromptLibrary } from '@shared/api';
import type { PromptRulesInfo } from '@shared/promptRules';
import {
  graphToList,
  listToGraph,
  IRREVERSIBLE_ACTIONS,
  workflowActions,
  type Action,
  type ActionType,
  type DryRunResult,
  type RunStep,
  type Workflow,
  type WorkflowCredential,
  type WorkflowDefinition,
  type WorkflowRun,
} from '@shared/workflows';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  Select,
  Skeleton,
  Switch,
  useConfirm,
  useToast,
} from './ui';
import { DocumentPicker } from './DocumentPicker';
import { emptyGraph, WorkflowCanvas, type CanvasRun } from './workflowCanvas';
import { during } from '../lib/activity';
import { del, errorMessage, get, post, put } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { cn, formatDate, timeAgo } from '../lib/format';
import { useMetadata } from '../lib/metadata';
import { useSession } from '../lib/session';
import { t } from '../lib/i18n';
import { statusLabel } from '../lib/labels';

import {
  ACTION_LABELS,
  ActionEditor,
  GroupEditor,
  TriggerEditor,
  TRIGGER_LABELS,
  triggerSummary,
  newAction,
  useDirectory,
  type EditorData,
} from './workflowForms';

export { TRIGGER_LABELS, triggerSummary };
// ---------------------------------------------------------------- the editor

function Column({ title, children, step }: { title: string; step: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 space-y-3 rounded-2xl border border-border bg-surface p-4 shadow-card">
      <div className="flex items-baseline gap-2">
        <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-semibold text-accent">{step}</span>
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
      </div>
      {children}
    </section>
  );
}

export function blankWorkflow(libraryId: number | null): WorkflowDefinition {
  return {
    name: '',
    enabled: true,
    libraryId,
    trigger: { type: 'document.added' },
    conditions: { op: 'all', items: [] },
    actions: [],
    stopAfterMatch: false,
    allowedLibraries: [],
    graph: null,
  };
}

export function WorkflowEditor({
  initial,
  template,
  onSaved,
  onDeleted,
}: {
  initial: Workflow | null;
  /** A new workflow from a template. */
  template?: WorkflowDefinition | null;
  onSaved: (w: Workflow) => void;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const meta = useMetadata();
  const { session } = useSession();
  const admin = session?.user?.role === 'admin';
  const builtin = Boolean(session?.archive?.capabilities.libraries);
  const libraries = useAsync(
    (signal) => (builtin ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [builtin],
  );
  const ownLibraries = (libraries.data ?? []).filter((l) => admin || l.role === 'owner');
  const [wf, setWf] = useState<WorkflowDefinition>(() =>
    initial
      ? {
          name: initial.name,
          enabled: initial.enabled,
          libraryId: initial.libraryId,
          trigger: initial.trigger,
          conditions: initial.conditions,
          actions: initial.actions,
          stopAfterMatch: initial.stopAfterMatch,
          allowedLibraries: initial.allowedLibraries,
          graph: initial.graph ?? null,
        }
      : // New workflows start on the canvas, with the trigger (or a template).
        (template ?? { ...blankWorkflow(null), graph: emptyGraph() }),
  );
  const [view, setView] = useState<'list' | 'canvas'>(() => (!initial || initial.graph ? 'canvas' : 'list'));
  const [shownRun, setShownRun] = useState<CanvasRun | null>(null);
  const [focusNode, setFocusNode] = useState<{ id: string } | null>(null);
  const [token, setToken] = useState(initial?.trigger.type === 'webhook.incoming' ? initial.trigger.token : '');
  // Owners (not admins) create workflows of their library – the first one they own by default.
  useEffect(() => {
    if (!initial && !admin && wf.libraryId === null && ownLibraries.length)
      setWf((w) => ({ ...w, libraryId: ownLibraries[0].id }));
  }, [initial, admin, wf.libraryId, ownLibraries]);
  const prompts = useAsync((signal) => get<PromptLibrary>('/api/prompts', signal).then((l) => l.prompts), []);
  const ruleInfo = useAsync((signal) => get<PromptRulesInfo>('/api/prompt-rules', signal).catch(() => null), []);
  const directory = useDirectory(wf.libraryId ?? ownLibraries[0]?.id ?? null, admin);
  const [adding, setAdding] = useState<ActionType>('add_tags');
  const [saving, setSaving] = useState(false);
  const [dry, setDry] = useState(false);
  const locked = Boolean(initial?.locked);
  /** The caller may change (and so test changes of) this workflow: administrators only. */
  const editable = !locked && admin;
  const others = useAsync((signal) => get<Workflow[]>('/api/workflows', signal).catch(() => [] as Workflow[]), []);
  const credentials = useAsync(
    (signal) => (admin ? get<WorkflowCredential[]>('/api/workflows/credentials', signal).catch(() => []) : Promise.resolve([])),
    [admin],
  );
  const data: EditorData = {
    libraries: libraries.data ?? [],
    prompts: prompts.data ?? [],
    ruleInfo: ruleInfo.data ?? null,
    directory: directory.data ?? { users: [], groups: [] },
    workflows: (others.data ?? []).filter((w) => w.id !== initial?.id),
    credentials: credentials.data ?? [],
  };
  const analysisOnly = wf.trigger.type === 'analysis.before';
  const actionTypes = (Object.keys(ACTION_LABELS) as ActionType[]).filter(
    (type) => (!analysisOnly || type === 'analyze' || type === 'skip_analysis') && (builtin || type !== 'move_to_library'),
  );

  const setAction = (i: number, a: Action) =>
    setWf((w) => {
      const actions = w.actions.map((x, j) => (j === i ? a : x));
      // A target library must be among the allowed ones.
      const allowed = [
        ...new Set([
          ...w.allowedLibraries.filter((l) => actions.some((x) => x.type === 'move_to_library' && x.libraryId === l)),
          ...actions.flatMap((x) => (x.type === 'move_to_library' && x.libraryId ? [x.libraryId] : [])),
        ]),
      ];
      return { ...w, actions, allowedLibraries: allowed };
    });
  const move = (i: number, d: -1 | 1) =>
    setWf((w) => {
      const actions = [...w.actions];
      [actions[i], actions[i + d]] = [actions[i + d], actions[i]];
      return { ...w, actions };
    });

  /** List → canvas: the list becomes the graph trigger → conditions → actions. */
  const toCanvas = () => {
    const graph = listToGraph(wf, (a) => ACTION_LABELS[a.type], { trigger: t('Trigger'), conditions: t('Conditions') });
    setWf({ ...wf, graph, conditions: { op: 'all', items: [] }, actions: [] });
    setView('canvas');
  };
  /** Canvas → list: only a graph without branches. */
  const asList = wf.graph ? graphToList(wf.graph) : null;
  const toList = () => {
    if (!wf.graph || !asList) return;
    setWf({ ...wf, ...asList, graph: null });
    setShownRun(null);
    setView('list');
  };
  const canvasPossible = wf.trigger.type !== 'analysis.before';

  const save = async () => {
    setSaving(true);
    try {
      const saved =
        initial && initial.id > 0
          ? await put<Workflow>(`/api/workflows/${initial.id}`, wf)
          : await post<Workflow>('/api/workflows', wf);
      toast.success(t('Workflow saved'));
      onSaved(saved);
    } catch (err) {
      // "graph/nodes/3/action/names …": named after the step, whose settings open.
      const message = errorMessage(err);
      const m = /graph\/nodes\/(\d+)\S*\s+(.*)$/s.exec(message);
      const node = m && wf.graph ? wf.graph.nodes[Number(m[1])] : undefined;
      if (node && m) {
        toast.error(`${node.name}: ${m[2]}`);
        setFocusNode({ id: node.id });
      } else toast.error(message);
    } finally {
      setSaving(false);
    }
  };
  const renewToken = async () => {
    if (!initial) return;
    if (
      !(await confirm({
        title: t('New address for the webhook?'),
        message: t('The current address stops working at once.'),
        confirmLabel: t('New address'),
      }))
    )
      return;
    try {
      const saved = await post<Workflow>(`/api/workflows/${initial.id}/webhook-token`, {});
      if (saved.trigger.type === 'webhook.incoming') {
        setToken(saved.trigger.token);
        setWf((w) => ({ ...w, trigger: saved.trigger }));
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const remove = async () => {
    if (
      !initial ||
      !(await confirm({
        title: t('Delete “{name}”?', { name: initial.name }),
        message: t('Its run log is kept for a while.'),
        confirmLabel: t('Delete'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/workflows/${initial.id}`);
      onDeleted();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <datalist id="wf-custom-fields">
        {meta.customFields.map((f) => (
          <option key={f.id} value={f.name} />
        ))}
      </datalist>
      {locked && (
        <Alert tone="info">{t('This rule comes from the environment variable PROMPT_RULES and cannot be changed here.')}</Alert>
      )}
      {initial?.suspendedReason && (
        <Alert tone="warn" title={t('Suspended')}>
          {t('{reason} – saving it again (as an owner) resumes it.', { reason: initial.suspendedReason })}
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-[1fr_14rem]">
        <Field label={t('Name')}>
          <Input
            value={wf.name}
            maxLength={200}
            placeholder={t('e.g. Invoices of the utility company')}
            onChange={(e) => setWf({ ...wf, name: e.target.value })}
          />
        </Field>
        {builtin && (
          <Field label={t('Library')}>
            <Select
              value={wf.libraryId ?? ''}
              onChange={(e) => setWf({ ...wf, libraryId: e.target.value ? Number(e.target.value) : null })}
            >
              {admin && <option value="">{t('All libraries (global)')}</option>}
              {ownLibraries.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>

      {(canvasPossible || view === 'canvas') && (
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={t('View')} className="inline-flex rounded-xl border border-border bg-surface p-0.5">
            <button
              type="button"
              aria-pressed={view === 'canvas'}
              disabled={!canvasPossible}
              onClick={() => view === 'list' && toCanvas()}
              className={cn(
                'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm',
                view === 'canvas' ? 'bg-accent-soft text-fg' : 'text-muted hover:text-fg',
              )}
            >
              <WorkflowIcon className="size-4" /> {t('Canvas')}
            </button>
            <button
              type="button"
              aria-pressed={view === 'list'}
              disabled={view === 'canvas' && !asList}
              title={view === 'canvas' && !asList ? t('Only a workflow without branches can be shown as a list.') : undefined}
              onClick={() => view === 'canvas' && toList()}
              className={cn(
                'flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm disabled:opacity-50',
                view === 'list' ? 'bg-accent-soft text-fg' : 'text-muted hover:text-fg',
              )}
            >
              <LayoutList className="size-4" /> {t('List')}
            </button>
          </div>
          {view === 'canvas' && (
            <span className="text-xs text-faint">{t('Click a step to set it up; drag from an output to connect steps.')}</span>
          )}
        </div>
      )}

      {view === 'canvas' && wf.graph ? (
        <WorkflowCanvas
          wf={wf}
          setWf={setWf}
          data={data}
          readOnly={!editable}
          actionTypes={actionTypes}
          trigger={{ token, canRenew: editable && Boolean(initial && initial.id > 0), onRenew: () => void renewToken() }}
          run={shownRun}
          onClearRun={() => setShownRun(null)}
          focus={focusNode}
          toolbar={
            <>
              <Button size="sm" icon={<FlaskConical className="size-3.5" />} onClick={() => setDry(true)}>
                {t('Test')}
              </Button>
              {initial && initial.id > 0 && <RunPicker workflowId={initial.id} onPick={setShownRun} />}
            </>
          }
        />
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_minmax(0,1.2fr)]">
          <Column step="1" title={t('When')}>
            <TriggerEditor
              wf={wf}
              setWf={setWf}
              token={token}
              canRenew={editable && Boolean(initial && initial.id > 0)}
              onRenew={() => void renewToken()}
            />
          </Column>

          {
            <>
              <Column step="2" title={t('If')}>
                <GroupEditor group={wf.conditions} data={data} onChange={(conditions) => setWf({ ...wf, conditions })} />
              </Column>

              <Column step="3" title={t('Then')}>
                {wf.actions.length === 0 && <p className="text-xs text-faint">{t('No action yet.')}</p>}
                <ol className="space-y-2">
                  {wf.actions.map((a, i) => (
                    <li key={i} className="rounded-xl bg-surface-2 p-2.5 ring-1 ring-border">
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <span className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-fg">
                          {i + 1}. {ACTION_LABELS[a.type]}
                          <span
                            className="font-mono text-[11px] font-normal text-faint"
                            title={t('The output of this step in later steps')}
                          >
                            {`{{nodes.a${i + 1}}}`}
                          </span>
                          {IRREVERSIBLE_ACTIONS.includes(a.type) && (
                            <Badge tone="warn" title={t('What this step sends cannot be undone')}>
                              {t('cannot be undone')}
                            </Badge>
                          )}
                        </span>
                        <span className="flex">
                          <IconButton label={t('Move up')} disabled={i === 0} onClick={() => move(i, -1)}>
                            <ArrowUp className="size-3.5" />
                          </IconButton>
                          <IconButton label={t('Move down')} disabled={i === wf.actions.length - 1} onClick={() => move(i, 1)}>
                            <ArrowDown className="size-3.5" />
                          </IconButton>
                          <IconButton
                            label={t('Remove action {name}', { name: ACTION_LABELS[a.type] })}
                            onClick={() => setWf((w) => ({ ...w, actions: w.actions.filter((_, j) => j !== i) }))}
                          >
                            <X className="size-3.5" />
                          </IconButton>
                        </span>
                      </div>
                      <ActionEditor a={a} id={`a${i + 1}`} wf={wf} data={data} onChange={(x) => setAction(i, x)} />
                    </li>
                  ))}
                </ol>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    aria-label={t('Action to add')}
                    className="w-52"
                    value={actionTypes.includes(adding) ? adding : actionTypes[0]}
                    onChange={(e) => setAdding(e.target.value as ActionType)}
                  >
                    {actionTypes.map((type) => (
                      <option key={type} value={type}>
                        {ACTION_LABELS[type]}
                      </option>
                    ))}
                  </Select>
                  <Button
                    size="sm"
                    icon={<Plus className="size-3.5" />}
                    onClick={() =>
                      setWf((w) => ({
                        ...w,
                        actions: [...w.actions, newAction(actionTypes.includes(adding) ? adding : actionTypes[0])],
                      }))
                    }
                  >
                    {t('Add action')}
                  </Button>
                </div>
              </Column>
            </>
          }
        </div>
      )}

      <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4">
        <div className="flex gap-2">
          {initial && initial.id > 0 && editable && (
            <Button variant="destructive" icon={<Trash2 className="size-4" />} onClick={remove}>
              {t('Delete')}
            </Button>
          )}
        </div>
        <div className="flex gap-2">
          <Button icon={<FlaskConical className="size-4" />} onClick={() => setDry(true)}>
            {t('Test with a document')}
          </Button>
          {editable && (
            <Button variant="primary" loading={saving} disabled={!wf.name.trim()} onClick={() => void save()}>
              {t('Save workflow')}
            </Button>
          )}
        </div>
      </div>
      {dry && (
        <DryRunModal
          wf={wf}
          admin={admin}
          savedId={initial && !editable ? initial.id : undefined}
          onClose={() => setDry(false)}
          onResult={(r) => setShownRun({ label: t('Test'), steps: r.steps, outputs: r.outputs })}
        />
      )}
    </div>
  );
}

/** Show a past run of the workflow on the canvas. */
function RunPicker({ workflowId, onPick }: { workflowId: number; onPick: (run: CanvasRun) => void }) {
  const toast = useToast();
  const runs = useAsync(
    (signal) => get<WorkflowRun[]>(`/api/workflows/runs?workflowId=${workflowId}&limit=20`, signal),
    [workflowId],
  );
  const pick = async (id: number) => {
    try {
      const run = await get<WorkflowRun>(`/api/workflows/runs/${id}`);
      onPick({ label: t('Run #{id} · {status}', { id, status: statusLabel(run.status) }), steps: run.steps ?? [] });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  if (!runs.data?.length) return null;
  return (
    <Select
      aria-label={t('Show a past run')}
      className="h-8 w-56 text-xs"
      value=""
      onChange={(e) => e.target.value && void pick(Number(e.target.value))}
    >
      <option value="">{t('Show a past run …')}</option>
      {runs.data.map((r) => (
        <option key={r.id} value={r.id}>
          #{r.id} · {statusLabel(r.status)} · {timeAgo(r.finishedAt ?? r.queuedAt)}
        </option>
      ))}
    </Select>
  );
}

// ---------------------------------------------------------------- dry run

function StepList({ steps }: { steps: RunStep[] }) {
  if (!steps.length) return <p className="text-xs text-faint">{t('No steps.')}</p>;
  return (
    <ol className="space-y-1.5" aria-label={t('Steps')}>
      {steps.map((s) => (
        <li key={s.idx} className="rounded-lg bg-surface-2 px-3 py-2 text-sm ring-1 ring-border">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              tone={
                s.status === 'matched' || s.status === 'done'
                  ? 'success'
                  : s.status === 'planned'
                    ? 'info'
                    : s.status === 'failed'
                      ? 'danger'
                      : 'neutral'
              }
            >
              {statusLabel(s.status)}
            </Badge>
            <span className="text-fg">{s.name}</span>
            {s.details.irreversible === true && (
              <Badge tone="warn" title={t('What this step sends cannot be undone')}>
                {t('cannot be undone')}
              </Badge>
            )}
            {s.durationMs !== null && s.durationMs > 50 && <span className="text-xs text-faint">{s.durationMs} ms</span>}
          </div>
          {Object.keys(s.details).some((k) => k !== 'irreversible') && (
            <div className="mt-1 font-mono text-[11px] break-all text-muted">
              {Object.entries(s.details)
                .filter(([k]) => k !== 'irreversible')
                .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
                .join(' · ')}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

/** `savedId`: the caller cannot change the workflow – the saved version is tested. */
function DryRunModal({
  wf,
  admin,
  savedId,
  onClose,
  onResult,
}: {
  wf: WorkflowDefinition;
  admin: boolean;
  savedId?: number;
  onClose: () => void;
  /** The result, for the canvas. */
  onResult?: (r: DryRunResult) => void;
}) {
  const meta = useMetadata();
  const [doc, setDoc] = useState<number | null>(null);
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [liveHttp, setLiveHttp] = useState(false);
  const sends = workflowActions(wf).some((a) => a.type === 'http_request' && a.method !== 'GET' && a.method !== 'HEAD');
  const run = async (id: number) => {
    setDoc(id);
    setBusy(true);
    setError(null);
    try {
      const body =
        savedId !== undefined
          ? { documentId: id, workflowId: savedId, liveHttp: liveHttp || undefined }
          : { documentId: id, workflow: { ...wf, name: wf.name || 'Test' }, liveHttp: liveHttp || undefined };
      const r = await during('think', t('Testing the workflow…'), post<DryRunResult>('/api/workflows/dry-run', body));
      setResult(r);
      onResult?.(r);
    } catch (err) {
      setError(errorMessage(err));
      setResult(null);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="xl" title={t('Test with a document')}>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="h-[55vh] min-h-0">
          <DocumentPicker selected={doc} onSelect={(id) => void run(id)} meta={meta} pageSize={8} />
        </div>
        <div className="min-w-0 space-y-3">
          <p className="text-xs text-muted">
            {t('Nothing is changed. AI questions are really asked (and cached for this version of the document).')}{' '}
            {t('An analysis is really made, and what it would change is shown.')}{' '}
            {t('Code runs and HTTP requests that only read (GET, HEAD) are sent.')}
          </p>
          {admin && sends && (
            <Switch
              checked={liveHttp}
              onChange={setLiveHttp}
              label={t('Also send the other HTTP requests')}
              description={t(
                'POST, PUT, PATCH and DELETE really reach the other service - what they change there cannot be undone.',
              )}
            />
          )}
          {error && <Alert tone="danger">{error}</Alert>}
          {busy ? (
            <Skeleton className="h-40" />
          ) : result ? (
            <>
              <Alert
                tone={result.matched ? 'success' : 'info'}
                title={result.matched ? t('The workflow applies') : t('The workflow does not apply')}
              >
                {result.tokens ? t('{n} tokens used by the AI.', { n: result.tokens }) : undefined}
              </Alert>
              <StepList steps={result.steps} />
              {result.changes.length > 0 && (
                <div>
                  <h3 className="mb-1 text-sm font-semibold">{t('Changes')}</h3>
                  <ul className="space-y-0.5 text-sm">
                    {result.changes.map((c, i) => (
                      <li key={i}>
                        <span className="text-muted">{c.field}:</span>{' '}
                        <span className="text-faint line-through">{show(c.before)}</span> → <span>{show(c.after)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {result.matched && !result.changes.length && !result.steps.some((s) => s.status === 'failed') && (
                <p className="text-sm text-muted">{t('No field of the document would change.')}</p>
              )}
              {result.outputs && Object.keys(result.outputs).length > 0 && (
                <details>
                  <summary className="cursor-pointer text-sm font-semibold">{t('Outputs of the steps')}</summary>
                  <pre className="mt-1 max-h-72 overflow-auto rounded-lg bg-surface-2 p-2 font-mono text-[11px] text-muted">
                    {JSON.stringify({ nodes: result.outputs, vars: result.vars ?? {} }, null, 2)}
                  </pre>
                </details>
              )}
            </>
          ) : (
            <EmptyState icon={<FlaskConical className="size-6" />} title={t('Pick a document')} />
          )}
        </div>
      </div>
    </Modal>
  );
}

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '–';
  if (Array.isArray(v)) return v.join(', ') || '–';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

// ---------------------------------------------------------------- run log

const STATUS_TONE: Record<WorkflowRun['status'], 'success' | 'danger' | 'neutral' | 'info' | 'warn'> = {
  succeeded: 'success',
  failed: 'danger',
  skipped: 'warn',
  not_matched: 'neutral',
  queued: 'info',
  running: 'info',
};

export function RunLog({ workflowId, documentId }: { workflowId?: number; documentId?: number }) {
  const toast = useToast();
  const query = useMemo(
    () =>
      new URLSearchParams({
        ...(workflowId ? { workflowId: String(workflowId) } : {}),
        ...(documentId ? { documentId: String(documentId) } : {}),
        limit: '100',
      }).toString(),
    [workflowId, documentId],
  );
  const runs = useAsync((signal) => get<WorkflowRun[]>(`/api/workflows/runs?${query}`, signal), [query]);
  const [open, setOpen] = useState<number | null>(null);
  const detail = useAsync(
    (signal) => (open ? get<WorkflowRun>(`/api/workflows/runs/${open}`, signal) : Promise.resolve(null)),
    [open],
  );
  const act = async (url: string, done: string) => {
    try {
      await post(url, {});
      toast.success(done);
      await runs.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  if (runs.error) return <Alert tone="danger">{runs.error}</Alert>;
  if (!runs.data) return <Skeleton className="h-32" />;
  if (!runs.data.length) return <EmptyState icon={<Play className="size-6" />} title={t('No runs yet')} />;
  return (
    <Card bodyClassName="p-0">
      <ul className="divide-y divide-border">
        {runs.data.map((r) => (
          <li key={r.id} className="px-4 py-2.5">
            <button
              type="button"
              className="flex w-full flex-wrap items-center gap-2 text-left"
              onClick={() => setOpen(open === r.id ? null : r.id)}
              aria-expanded={open === r.id}
            >
              {r.status === 'queued' && r.resumeAt ? (
                <Badge tone="info" title={formatDate(r.resumeAt, true)}>
                  {t('waits until {time}', { time: formatDate(r.resumeAt, true) })}
                </Badge>
              ) : (
                <Badge tone={STATUS_TONE[r.status]}>{statusLabel(r.status)}</Badge>
              )}
              <span className="text-sm text-fg">
                {workflowId ? (r.documentId ? t('Document #{id}', { id: r.documentId }) : '–') : r.workflowName}
              </span>
              <span className="text-xs text-muted">
                {TRIGGER_LABELS[r.trigger] ?? r.trigger} · {formatDate(r.queuedAt, true)} · {timeAgo(r.queuedAt)}
              </span>
              {r.error && <span className="w-full truncate text-xs text-danger">{r.error}</span>}
            </button>
            {open === r.id && (
              <div className="mt-3 space-y-3">
                {detail.data ? <StepList steps={detail.data.steps ?? []} /> : <Skeleton className="h-16" />}
                <div className="flex gap-2">
                  {r.documentId && (
                    <a className="text-sm text-accent hover:underline" href={`/documents/${r.documentId}`}>
                      {t('Open the document')}
                    </a>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<RotateCcw className="size-3.5" />}
                    onClick={() => void act(`/api/workflows/runs/${r.id}/rerun`, t('Queued again'))}
                  >
                    {t('Run again')}
                  </Button>
                  {r.status === 'queued' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<X className="size-3.5" />}
                      onClick={() => void act(`/api/workflows/runs/${r.id}/cancel`, t('Run cancelled'))}
                    >
                      {r.resumeAt ? t('Stop waiting') : t('Cancel')}
                    </Button>
                  )}
                  {r.status === 'succeeded' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Undo2 className="size-3.5" />}
                      onClick={() => void act(`/api/workflows/runs/${r.id}/undo`, t('Changes undone'))}
                    >
                      {t('Undo its changes')}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Start a workflow by hand for documents (document page, bulk action). */
export function RunWorkflowModal({ documentIds, onClose }: { documentIds: number[]; onClose: () => void }) {
  const toast = useToast();
  const list = useAsync((signal) => get<Workflow[]>('/api/workflows', signal), []);
  const [busy, setBusy] = useState<number | null>(null);
  const runnable = (list.data ?? []).filter(
    (w) => w.id > 0 && w.enabled && !w.suspendedReason && w.trigger.type !== 'analysis.before',
  );
  const run = async (w: Workflow) => {
    setBusy(w.id);
    try {
      const r = await post<{ queued: number[]; skipped: { id: number; error: string }[] }>(`/api/workflows/${w.id}/run`, {
        documentIds,
      });
      if (r.skipped.length) toast.error(t('{n} skipped: {error}', { n: r.skipped.length, error: r.skipped[0].error }));
      if (r.queued.length) toast.success(t('“{name}” started for {n} document(s)', { name: w.name, n: r.queued.length }));
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={
        documentIds.length === 1
          ? t('Run a workflow for {n} document', { n: documentIds.length })
          : t('Run a workflow for {n} documents', { n: documentIds.length })
      }
    >
      {list.error && <Alert tone="danger">{list.error}</Alert>}
      {!list.data ? (
        <Skeleton className="h-24" />
      ) : runnable.length === 0 ? (
        <EmptyState icon={<Play className="size-6" />} title={t('No workflow to run')} />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {runnable.map((w) => (
            <li key={w.id} className="flex items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-fg">{w.name}</div>
                <div className="text-xs text-muted">{triggerSummary(w.trigger)}</div>
              </div>
              <Button size="sm" icon={<Play className="size-3.5" />} loading={busy === w.id} onClick={() => void run(w)}>
                {t('Run')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-muted">{t('The conditions of the workflow are checked for each document as usual.')}</p>
    </Modal>
  );
}
