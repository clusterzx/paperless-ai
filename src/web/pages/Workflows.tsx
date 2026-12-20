/**
 * Workflows: the list (order, on/off, last runs, warnings) and the editor with dry run and run log.
 * /workflows, /workflows/new, /workflows/:id
 */
import { useState } from 'react';
import { Link, useLocation, useParams, useSearch } from 'wouter';
import { AlertTriangle, ArrowDown, ArrowUp, LayoutTemplate, Plus, Workflow as WorkflowIcon } from 'lucide-react';
import type { LibraryInfo } from '@shared/api';
import type { Workflow } from '@shared/workflows';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  IconButton,
  Modal,
  PageHeader,
  Skeleton,
  Switch,
  Tabs,
  tabPanelProps,
  useToast,
} from '../components/ui';
import { RunLog, triggerSummary, TRIGGER_LABELS, WorkflowEditor } from '../components/workflowEditor';
import { workflowTemplates } from '../lib/workflowTemplates';
import { errorMessage, get, patch, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { cn, timeAgo } from '../lib/format';
import { useSession } from '../lib/session';
import { t } from '../lib/i18n';
import { statusLabel } from '../lib/labels';

/** The templates to start a workflow from. */
function TemplateGallery({ onClose }: { onClose: () => void }) {
  const [, navigate] = useLocation();
  const templates = workflowTemplates(t);
  return (
    <Modal open onClose={onClose} size="xl" title={t('Start from a template')}>
      <ul className="grid gap-3 sm:grid-cols-2">
        {templates.map((tpl) => (
          <li key={tpl.id} className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-4">
            <h3 className="font-semibold text-fg">{tpl.title}</h3>
            <p className="flex-1 text-sm text-muted">{tpl.description}</p>
            <div className="flex flex-wrap gap-1">
              {tpl.features.map((f) => (
                <Badge key={f}>{f}</Badge>
              ))}
            </div>
            <div>
              <Button size="sm" variant="primary" onClick={() => navigate(`/workflows/new?template=${tpl.id}`)}>
                {t('Use this template')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function WorkflowList() {
  const toast = useToast();
  const [gallery, setGallery] = useState(false);
  const { session } = useSession();
  const admin = session?.user?.role === 'admin';
  const builtin = Boolean(session?.archive?.capabilities.libraries);
  const list = useAsync((signal) => get<Workflow[]>('/api/workflows', signal), []);
  const libraries = useAsync(
    (signal) => (builtin ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [builtin],
  );
  const libName = (id: number | null) => (id === null ? null : (libraries.data?.find((l) => l.id === id)?.name ?? `#${id}`));
  // Only administrators build workflows (they can call other services and run code).
  const canEdit = (w: Workflow) => !w.locked && admin;
  const workflows = list.data ?? [];

  const toggle = async (w: Workflow, enabled: boolean) => {
    try {
      await patch(`/api/workflows/${w.id}`, { enabled });
      await list.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const move = async (i: number, d: -1 | 1) => {
    const ids = workflows.filter((w) => w.id > 0).map((w) => w.id);
    const a = ids.indexOf(workflows[i].id);
    const b = ids.indexOf(workflows[i + d].id);
    [ids[a], ids[b]] = [ids[b], ids[a]];
    try {
      await post('/api/workflows/order', { ids });
      await list.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <Page>
      <PageHeader
        title={t('Workflows')}
        description={t(
          'When something happens, if the document matches, then do something – with the AI where it helps. Every run is logged; a test shows what would change.',
        )}
        actions={
          admin && (
            <div className="flex flex-wrap gap-2">
              <Button icon={<LayoutTemplate className="size-4" />} onClick={() => setGallery(true)}>
                {t('From a template')}
              </Button>
              <Link href="/workflows/new">
                <Button variant="primary" icon={<Plus className="size-4" />}>
                  {t('New workflow')}
                </Button>
              </Link>
            </div>
          )
        }
      />
      {gallery && <TemplateGallery onClose={() => setGallery(false)} />}
      {list.error && <Alert tone="danger">{list.error}</Alert>}
      {!list.data ? (
        <Skeleton className="h-48 rounded-2xl" />
      ) : workflows.length === 0 ? (
        <EmptyState icon={<WorkflowIcon className="size-6" />} title={t('No workflows yet')}>
          {t('Prompt rules are workflows that run before the analysis – they appear here as well.')}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
          {workflows.map((w, i) => (
            <li key={w.id} className={cn('flex flex-wrap items-center gap-3 px-4 py-3', !w.enabled && 'opacity-70')}>
              <div className="flex flex-col">
                <IconButton
                  label={t('Move {name} up', { name: w.name })}
                  disabled={!canEdit(w) || i === 0 || workflows[i - 1].id < 0}
                  onClick={() => void move(i, -1)}
                >
                  <ArrowUp className="size-3.5" />
                </IconButton>
                <IconButton
                  label={t('Move {name} down', { name: w.name })}
                  disabled={!canEdit(w) || i === workflows.length - 1}
                  onClick={() => void move(i, 1)}
                >
                  <ArrowDown className="size-3.5" />
                </IconButton>
              </div>
              <Link href={`/workflows/${w.id}`} className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-fg hover:underline">{w.name}</span>
                  {w.locked && <Badge>PROMPT_RULES</Badge>}
                  {builtin && (
                    <Badge tone={w.libraryId === null ? 'accent' : 'neutral'}>{libName(w.libraryId) ?? t('all libraries')}</Badge>
                  )}
                  {w.suspendedReason && (
                    <Badge tone="warn" title={w.suspendedReason}>
                      <AlertTriangle className="mr-1 size-3" /> {t('suspended')}
                    </Badge>
                  )}
                  {w.stats?.rateLimited && <Badge tone="warn">{t('rate limited')}</Badge>}
                  {Boolean(w.stats?.failed7d) && <Badge tone="danger">{t('{n} failed', { n: w.stats!.failed7d })}</Badge>}
                </div>
                <div className="text-xs text-muted">
                  {triggerSummary(w.trigger)} ·{' '}
                  {w.conditions.items.length === 1
                    ? t('{n} condition', { n: w.conditions.items.length })
                    : t('{n} conditions', { n: w.conditions.items.length })}{' '}
                  ·{' '}
                  {w.actions.length === 1 ? t('{n} action', { n: w.actions.length }) : t('{n} actions', { n: w.actions.length })}
                  {w.stats
                    ? ` · ${w.stats.runs7d === 1 ? t('{n} run in 7 days', { n: w.stats.runs7d }) : t('{n} runs in 7 days', { n: w.stats.runs7d })}`
                    : ''}
                  {w.stats?.lastRun
                    ? ` · ${t('last {when} ({status})', { when: timeAgo(w.stats.lastRun.at), status: statusLabel(w.stats.lastRun.status) })}`
                    : ''}
                </div>
              </Link>
              {canEdit(w) && (
                <Switch
                  checked={w.enabled}
                  onChange={(v) => void toggle(w, v)}
                  label={<span className="sr-only">{t('Enabled')}</span>}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-faint">
        {t('Triggers: {list}. Workflows of the same trigger run in the order of this list.', {
          list: Object.values(TRIGGER_LABELS).join(' · '),
        })}
      </p>
    </Page>
  );
}

function WorkflowPage({ id }: { id: string }) {
  const [, navigate] = useLocation();
  const isNew = id === 'new';
  const search = useSearch();
  const templateId = new URLSearchParams(search).get('template');
  const template =
    isNew && templateId
      ? (workflowTemplates(t)
          .find((x) => x.id === templateId)
          ?.build() ?? null)
      : null;
  const wf = useAsync((signal) => (isNew ? Promise.resolve(null) : get<Workflow>(`/api/workflows/${id}`, signal)), [id]);
  const [tab, setTab] = useState<'edit' | 'runs'>('edit');
  const locked = useAsync(
    (signal) =>
      !isNew && Number(id) < 0
        ? get<Workflow[]>('/api/workflows', signal).then((l) => l.find((w) => w.id === Number(id)) ?? null)
        : Promise.resolve(null),
    [id],
  );
  const initial = Number(id) < 0 ? locked.data : wf.data;
  return (
    <Page wide>
      <PageHeader
        title={isNew ? t('New workflow') : (initial?.name ?? t('Workflow'))}
        eyebrow={<Link href="/workflows">{t('Workflows')}</Link>}
      />
      {wf.error && Number(id) > 0 && <Alert tone="danger">{wf.error}</Alert>}
      {!isNew && (
        <Tabs
          id="workflow"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'edit', label: t('Workflow') },
            { id: 'runs', label: t('Runs') },
          ]}
        />
      )}
      <div className="mt-5" {...tabPanelProps('workflow', tab)}>
        {!isNew && !initial ? (
          <Skeleton className="h-96 rounded-2xl" />
        ) : tab === 'edit' || isNew ? (
          <WorkflowEditor
            key={initial?.id ?? `new-${templateId ?? ''}`}
            initial={initial ?? null}
            template={template}
            onSaved={(w) => (isNew ? navigate(`/workflows/${w.id}`) : void wf.reload())}
            onDeleted={() => navigate('/workflows')}
          />
        ) : (
          <RunLog workflowId={Number(id)} />
        )}
      </div>
    </Page>
  );
}

export default function WorkflowsPage() {
  const params = useParams<{ id?: string }>();
  return params.id ? <WorkflowPage id={params.id} /> : <WorkflowList />;
}
