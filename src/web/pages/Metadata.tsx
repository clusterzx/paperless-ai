import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { ArrowDown, ArrowUp, ArrowUpDown, Combine, Copy, Pencil, Plus, Sparkles, Tags, Trash2 } from 'lucide-react';
import type { MetadataItem, MetadataKindParam, SimilarMetadataGroup } from '@shared/api';
import { Page } from '../components/Layout';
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
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  Tabs,
  tabPanelProps,
  useConfirm,
  useToast,
} from '../components/ui';
import { del, errorMessage, get, patch, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { cn, formatNumber } from '../lib/format';
import { loadMetadata } from '../lib/metadata';
import { tagColor } from '../lib/tagColor';
import { locale, t } from '../lib/i18n';

/** create/rename/none/count/merge: whole sentences per kind – in German the words change with the kind (Neuer Tag, Neues Feld). */
const KINDS: {
  id: MetadataKindParam;
  label: string;
  filter: string;
  create: string;
  rename: string;
  none: string;
  count: (n: string) => string;
  merge: (n: number) => string;
}[] = [
  {
    id: 'tags',
    label: t('Tags'),
    filter: 'tags',
    create: t('New tag'),
    rename: t('Rename tag'),
    none: t('No tags yet'),
    count: (n) => t('{n} tags', { n }),
    merge: (n) => t('Merge {n} tags', { n }),
  },
  {
    id: 'correspondents',
    label: t('Correspondents'),
    filter: 'correspondent',
    create: t('New correspondent'),
    rename: t('Rename correspondent'),
    none: t('No correspondents yet'),
    count: (n) => t('{n} correspondents', { n }),
    merge: (n) => t('Merge {n} correspondents', { n }),
  },
  {
    id: 'document-types',
    label: t('Document types'),
    filter: 'documentType',
    create: t('New document type'),
    rename: t('Rename document type'),
    none: t('No document types yet'),
    count: (n) => t('{n} document types', { n }),
    merge: (n) => t('Merge {n} document types', { n }),
  },
  {
    id: 'custom-fields',
    label: t('Custom fields'),
    filter: '',
    create: t('New custom field'),
    rename: t('Rename custom field'),
    none: t('No custom fields yet'),
    count: (n) => t('{n} custom fields', { n }),
    merge: (n) => t('Merge {n} custom fields', { n }),
  },
];
const FIELD_TYPES = ['string', 'longtext', 'integer', 'float', 'monetary', 'date', 'boolean', 'url', 'select', 'documentlink'];

type SortKey = 'name' | 'count';
type Sort = { key: SortKey; order: 'asc' | 'desc' };
const SORT_STORE = 'pai-metadata-sort';
const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });

/** The sort chosen last (kept in this browser); A–Z by default. */
function storedSort(): Sort {
  try {
    const v = JSON.parse(localStorage.getItem(SORT_STORE) ?? 'null') as Sort | null;
    if (v && (v.key === 'name' || v.key === 'count') && (v.order === 'asc' || v.order === 'desc')) return v;
  } catch {
    // no storage (private window): the default
  }
  return { key: 'name', order: 'asc' };
}

function SortButton({
  k,
  sort,
  onSort,
  children,
}: {
  k: SortKey;
  sort: Sort;
  onSort: (k: SortKey) => void;
  children: ReactNode;
}) {
  const active = sort.key === k;
  const direction = sort.order === 'asc' ? ` (${t('ascending')})` : ` (${t('descending')})`;
  return (
    <button
      type="button"
      onClick={() => onSort(k)}
      aria-label={`${t('Sort by {column}', { column: k === 'name' ? t('name') : t('number of documents') })}${active ? direction : ''}`}
      className={cn('inline-flex items-center gap-1 tracking-wide uppercase hover:text-fg', active && 'text-fg')}
    >
      {children}
      {!active ? (
        <ArrowUpDown className="size-3 opacity-50" />
      ) : sort.order === 'desc' ? (
        <ArrowDown className="size-3" />
      ) : (
        <ArrowUp className="size-3" />
      )}
    </button>
  );
}

function EditModal({
  kind,
  item,
  onClose,
  onSaved,
}: {
  kind: (typeof KINDS)[number];
  item: MetadataItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(item?.name ?? '');
  // Until one is picked: the colour the tag is shown in (its own, or one by its name, #1116).
  const [picked, setPicked] = useState<string | null>(item?.color ?? null);
  const color = picked ?? tagColor(name.trim() || item?.name || '', null);
  const [dataType, setDataType] = useState('string');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      if (item) await patch(`/api/${kind.id}/${item.id}`, { name: name.trim(), ...(kind.id === 'tags' ? { color } : {}) });
      else
        await post(`/api/${kind.id}`, {
          name: name.trim(),
          ...(kind.id === 'tags' ? { color } : {}),
          ...(kind.id === 'custom-fields' ? { dataType } : {}),
        });
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={item ? kind.rename : kind.create}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={save}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={t('Name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        {kind.id === 'tags' && (
          <Field label={t('Colour')}>
            <Input type="color" value={color} onChange={(e) => setPicked(e.target.value)} className="h-10 w-20 p-1" />
          </Field>
        )}
        {kind.id === 'custom-fields' && !item && (
          <Field label={t('Type')}>
            <Select value={dataType} onChange={(e) => setDataType(e.target.value)}>
              {FIELD_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

function MergeModal({
  kind,
  items,
  onClose,
  onDone,
}: {
  kind: (typeof KINDS)[number];
  items: MetadataItem[];
  onClose: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [target, setTarget] = useState(items[0]?.id ?? 0);
  const [busy, setBusy] = useState(false);
  const merge = async () => {
    setBusy(true);
    try {
      const res = await post<{ documents: number }>(`/api/${kind.id}/merge`, {
        sourceIds: items.map((i) => i.id).filter((i) => i !== target),
        targetId: target,
      });
      toast.success(t('Merged – {n} document(s) changed', { n: formatNumber(res.documents) }));
      onDone();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={kind.merge(items.length)}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} onClick={merge}>
            {t('Merge')}
          </Button>
        </>
      }
    >
      <Field label={t('Keep')} hint={t('The documents of the others get this one instead; the others are deleted.')}>
        <Select value={target} onChange={(e) => setTarget(Number(e.target.value))}>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name} ({formatNumber(i.document_count)})
            </option>
          ))}
        </Select>
      </Field>
    </Modal>
  );
}

const REASON_LABEL: Record<SimilarMetadataGroup['reason'], string> = {
  same: t('Same name'),
  extends: t('One name continues the other – please check'),
  spelling: t('Similar spelling'),
  ai: t('Suggested by the AI'),
};

/** One group of a batch merge (#1143): what was merged into what, and how it went. */
interface MergeReportEntry {
  names: string[];
  target: string;
  targetId: number;
  documents: number;
  status: 'merged' | 'failed' | 'skipped';
  error?: string;
}

interface MergeReport {
  at: number;
  entries: MergeReportEntry[];
}

/** The last report of a kind stays in this browser for a week, to check the result later. */
const REPORT_DAYS = 7;
const reportKey = (kind: string) => `pai-duplicates-report-${kind}`;

function storedReport(kind: string): MergeReport | null {
  try {
    const r = JSON.parse(localStorage.getItem(reportKey(kind)) ?? 'null') as MergeReport | null;
    return r && Array.isArray(r.entries) && Date.now() - r.at < REPORT_DAYS * 86_400_000 ? r : null;
  } catch {
    return null;
  }
}

function storeReport(kind: string, report: MergeReport | null): void {
  try {
    if (report) localStorage.setItem(reportKey(kind), JSON.stringify(report));
    else localStorage.removeItem(reportKey(kind));
  } catch {
    /* private window: the report is shown until the page is left */
  }
}

/** The report of the last batch merge: per group the names, the target and its documents, or the error. */
function MergeReportView({ kind, report, onHide }: { kind: (typeof KINDS)[number]; report: MergeReport; onHide: () => void }) {
  const merged = report.entries.filter((e) => e.status === 'merged');
  const documents = merged.reduce((sum, e) => sum + e.documents, 0);
  const failed = report.entries.filter((e) => e.status !== 'merged').length;
  return (
    <section className="border-b border-border bg-surface-2/40 px-5 py-3" aria-label={t('Report of the last merge')}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-fg">
          {t('Last merge, {date}', { date: new Date(report.at).toLocaleString(locale) })}
        </h3>
        <span className="text-xs text-muted">
          {t('{groups} group(s) merged, {n} document(s) changed', { groups: merged.length, n: formatNumber(documents) })}
          {failed > 0 && ` · ${t('{n} not merged', { n: failed })}`}
        </span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onHide}>
          {t('Hide report')}
        </Button>
      </div>
      <ul className="mt-2 space-y-1 text-sm">
        {report.entries.map((e, i) => (
          <li key={i} className="flex flex-wrap items-baseline gap-x-2">
            <span className={cn(e.status === 'merged' ? 'text-fg' : 'text-muted')}>
              {e.names.join(', ')} → <strong>{e.target}</strong>
            </span>
            {e.status === 'merged' ? (
              <>
                <span className="text-xs text-muted">{t('{n} document(s) changed', { n: formatNumber(e.documents) })}</span>
                {kind.filter && (
                  <Link className="text-xs text-accent-text hover:underline" href={`/documents?${kind.filter}=${e.targetId}`}>
                    {t('Show its documents')}
                  </Link>
                )}
              </>
            ) : (
              <span className="text-xs text-danger">{e.status === 'skipped' ? t('Skipped: {reason}', { reason: e.error ?? '' }) : t('Failed: {error}', { error: e.error ?? '' })}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Suggestions for objects that mean the same: merge them under one name, or mark them as different. */
function DuplicatesPanel({
  kind,
  items,
  onChanged,
  onClose,
}: {
  kind: (typeof KINDS)[number];
  items: MetadataItem[];
  onChanged: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [groups, setGroups] = useState<SimilarMetadataGroup[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Suggestions ticked for a batch (#1143), by their key. */
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [report, setReport] = useState<MergeReport | null>(() => storedReport(kind.id));
  const keyOf = (g: SimilarMetadataGroup) => g.ids.join(',');
  const count = (id: number) => items.find((i) => i.id === id)?.document_count ?? 0;
  const load = async () => {
    setError(null);
    try {
      const res = await get<{ groups: SimilarMetadataGroup[] }>(`/api/${kind.id}/similar`);
      setGroups(res.groups);
      setNames(Object.fromEntries(res.groups.map((g) => [keyOf(g), g.suggested])));
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind.id]);

  const mergeOne = async (g: SimilarMetadataGroup) => {
    const name = (names[keyOf(g)] ?? g.suggested).trim();
    const keepName = g.names[0];
    const res = await post<{ documents: number }>(`/api/${kind.id}/merge`, {
      targetId: g.keepId,
      sourceIds: g.ids.slice(1),
      ...(name && name !== keepName ? { name } : {}),
    });
    return res.documents;
  };
  /** Suggestions can overlap ("to check" ones span certain groups): after a merge they are computed anew; the AI's stay while their objects exist. */
  const refresh = async (merged: SimilarMetadataGroup[]) => {
    const gone = new Set(merged.flatMap((g) => g.ids.slice(1)));
    const ai = (groups ?? []).filter(
      (g) => g.reason === 'ai' && !merged.some((m) => keyOf(m) === keyOf(g)) && !g.ids.some((i) => gone.has(i)),
    );
    try {
      const res = await get<{ groups: SimilarMetadataGroup[] }>(`/api/${kind.id}/similar`);
      setGroups([...res.groups, ...ai]);
      setNames((n) => ({ ...Object.fromEntries(res.groups.map((g) => [keyOf(g), g.suggested])), ...n }));
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const obvious = (groups ?? []).filter((g) => g.reason === 'same' || g.reason === 'spelling');
  const merge = async (g: SimilarMetadataGroup) => {
    setBusy(keyOf(g));
    try {
      const n = await mergeOne(g);
      toast.success(
        t('Merged into “{name}” – {n} document(s) changed', { name: names[keyOf(g)] || g.suggested, n: formatNumber(n) }),
      );
      onChanged();
      await refresh([g]);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const nameOf = (g: SimilarMetadataGroup) => (names[keyOf(g)] ?? g.suggested).trim();
  /**
   * Merge several groups one after the other (#1143). A group that fails does not stop the others;
   * a group whose names went into an earlier one of the batch is skipped. The report stays.
   */
  const mergeGroups = async (list: SimilarMetadataGroup[], title: string, message?: ReactNode) => {
    const shown = list.slice(0, 30);
    if (
      !(await confirm({
        title,
        message: (
          <div className="space-y-2">
            {message && <p>{message}</p>}
            <ul className="max-h-64 space-y-0.5 overflow-auto text-sm">
              {shown.map((g) => (
                <li key={keyOf(g)}>
                  {g.names.join(', ')} → <strong>{nameOf(g)}</strong>
                </li>
              ))}
            </ul>
            {list.length > shown.length && <p className="text-xs text-muted">{t('and {n} more', { n: list.length - shown.length })}</p>}
          </div>
        ),
        confirmLabel: t('Merge'),
      }))
    )
      return;
    setBusy('all');
    const entries: MergeReportEntry[] = [];
    const gone = new Set<number>();
    const done: SimilarMetadataGroup[] = [];
    for (const g of list) {
      const entry = { names: g.names, target: nameOf(g), targetId: g.keepId, documents: 0 };
      if (g.ids.some((id) => gone.has(id))) {
        entries.push({ ...entry, status: 'skipped', error: t('its names were merged in another group of this batch') });
        continue;
      }
      try {
        entries.push({ ...entry, status: 'merged', documents: await mergeOne(g) });
        g.ids.slice(1).forEach((id) => gone.add(id));
        done.push(g);
      } catch (err) {
        entries.push({ ...entry, status: 'failed', error: errorMessage(err) });
      }
    }
    const next = { at: Date.now(), entries };
    setReport(next);
    storeReport(kind.id, next);
    const merged = entries.filter((e) => e.status === 'merged');
    const docs = merged.reduce((sum, e) => sum + e.documents, 0);
    if (merged.length === entries.length) toast.success(t('{groups} group(s) merged, {n} document(s) changed', { groups: merged.length, n: formatNumber(docs) }));
    else toast.error(t('{ok} of {all} group(s) merged, see the report', { ok: merged.length, all: entries.length }));
    setChecked(new Set());
    setBusy(null);
    onChanged();
    await refresh(done);
  };
  /** Only the obvious ones (same name, spelling): continuations and the AI's are checked by a person. */
  const mergeAll = () =>
    mergeGroups(
      obvious,
      t('Merge {n} obvious group(s)?', { n: obvious.length }),
      t('Same names apart from case, punctuation or legal form, typos and plurals, each under the name shown. Suggestions to check stay.'),
    );
  const selection = (groups ?? []).filter((g) => checked.has(keyOf(g)));
  const mergeSelected = () => mergeGroups(selection, t('Merge {n} selected group(s)?', { n: selection.length }));
  const dismissSelected = async () => {
    setBusy('dismiss');
    try {
      for (const g of selection) await post(`/api/${kind.id}/similar/dismiss`, { ids: g.ids });
      const keys = new Set(selection.map(keyOf));
      setGroups((list) => (list ?? []).filter((x) => !keys.has(keyOf(x))));
      toast.success(t('{n} suggestion(s) marked as not the same', { n: selection.length }));
      setChecked(new Set());
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };
  const toggle = (g: SimilarMetadataGroup) =>
    setChecked((c) => {
      const next = new Set(c);
      if (next.has(keyOf(g))) next.delete(keyOf(g));
      else next.add(keyOf(g));
      return next;
    });
  const allChecked = Boolean(groups?.length) && (groups ?? []).every((g) => checked.has(keyOf(g)));
  const dismiss = async (g: SimilarMetadataGroup) => {
    try {
      await post(`/api/${kind.id}/similar/dismiss`, { ids: g.ids });
      setGroups((list) => (list ?? []).filter((x) => keyOf(x) !== keyOf(g)));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const askAi = async () => {
    setBusy('ai');
    try {
      const res = await post<{ groups: SimilarMetadataGroup[]; tokens: number }>(`/api/${kind.id}/similar/ai`, {});
      const known = new Set((groups ?? []).map(keyOf));
      const fresh = res.groups.filter((g) => !known.has(keyOf(g)));
      setGroups((list) => [...(list ?? []), ...fresh]);
      setNames((n) => ({ ...n, ...Object.fromEntries(fresh.map((g) => [keyOf(g), g.suggested])) }));
      toast.success(
        fresh.length
          ? t('The AI found {n} more group(s) ({tokens} tokens)', { n: fresh.length, tokens: formatNumber(res.tokens) })
          : t('The AI found nothing more ({tokens} tokens)', { tokens: formatNumber(res.tokens) }),
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      className="mb-5"
      title={
        <div className="flex items-center gap-2">
          <Copy className="size-4" /> {t('Possible duplicates')}
        </div>
      }
      description={t(
        'Same name apart from case, punctuation or legal form (GmbH, AG …), one name continuing the other, typos and plurals. Nothing changes until you merge.',
      )}
      actions={
        <>
          <Button
            size="sm"
            icon={<Sparkles className="size-4" />}
            loading={busy === 'ai'}
            disabled={Boolean(busy) && busy !== 'ai'}
            onClick={() => void askAi()}
            title={t('Only the names are sent to the AI')}
          >
            {t('Ask the AI for more')}
          </Button>
          {obvious.length > 1 && (
            <Button
              size="sm"
              variant="primary"
              icon={<Combine className="size-4" />}
              loading={busy === 'all'}
              disabled={Boolean(busy) && busy !== 'all'}
              onClick={() => void mergeAll()}
            >
              {t('Merge obvious ({n})', { n: obvious.length })}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t('Close')}
          </Button>
        </>
      }
      bodyClassName="p-0"
    >
      {error && <Alert tone="danger">{error}</Alert>}
      {report && (
        <MergeReportView
          kind={kind}
          report={report}
          onHide={() => {
            setReport(null);
            storeReport(kind.id, null);
          }}
        />
      )}
      {groups && groups.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-2.5">
          <label className="flex items-center gap-2 text-sm text-muted">
            <input
              type="checkbox"
              checked={allChecked}
              onChange={() => setChecked(allChecked ? new Set() : new Set(groups.map(keyOf)))}
            />
            {t('Select all ({n})', { n: groups.length })}
          </label>
          <Button
            size="sm"
            variant="primary"
            className="ml-auto"
            icon={<Combine className="size-4" />}
            loading={busy === 'all' && selection.length > 0}
            disabled={!selection.length || Boolean(busy) || selection.some((g) => !nameOf(g))}
            onClick={() => void mergeSelected()}
          >
            {t('Merge selected ({n})', { n: selection.length })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            loading={busy === 'dismiss'}
            disabled={!selection.length || Boolean(busy)}
            onClick={() => void dismissSelected()}
          >
            {t('Not the same ({n})', { n: selection.length })}
          </Button>
        </div>
      )}
      {!groups ? (
        <Skeleton className="m-5 h-24" />
      ) : groups.length === 0 ? (
        <EmptyState title={t('No duplicates found')}>
          <p className="text-sm text-muted">{t('The AI may still find some – it knows that “1&1” and “1und1” are the same.')}</p>
        </EmptyState>
      ) : (
        <ul className="divide-y divide-border">
          {groups.map((g) => (
            <li key={keyOf(g)} className={cn('space-y-2 px-5 py-3', checked.has(keyOf(g)) && 'bg-accent/5')}>
              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="checkbox"
                  className="mr-1"
                  checked={checked.has(keyOf(g))}
                  onChange={() => toggle(g)}
                  aria-label={t('Select {names}', { names: g.names.join(', ') })}
                />
                {g.ids.map((id, i) => (
                  <Badge key={id}>
                    {g.names[i]} · {formatNumber(count(id))}
                  </Badge>
                ))}
                <span className="text-xs text-muted">{REASON_LABEL[g.reason]}</span>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Field label={t('Merge as')} className="min-w-56 flex-1">
                  <Input
                    list={`names-${keyOf(g)}`}
                    value={names[keyOf(g)] ?? g.suggested}
                    onChange={(e) => setNames({ ...names, [keyOf(g)]: e.target.value })}
                    aria-label={t('Name for {names}', { names: g.names.join(', ') })}
                  />
                  <datalist id={`names-${keyOf(g)}`}>
                    {g.names.map((n) => (
                      <option key={n} value={n} />
                    ))}
                  </datalist>
                </Field>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Combine className="size-4" />}
                  loading={busy === keyOf(g)}
                  disabled={Boolean(busy) || !(names[keyOf(g)] ?? g.suggested).trim()}
                  onClick={() => void merge(g)}
                >
                  {t('Merge')}
                </Button>
                <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void dismiss(g)}>
                  {t('Not the same')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function MetadataPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const search = useSearch();
  const [, navigate] = useLocation();
  const kindId = (new URLSearchParams(search).get('kind') as MetadataKindParam | null) ?? 'tags';
  const kind = KINDS.find((k) => k.id === kindId) ?? KINDS[0];
  const [find, setFind] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [edit, setEdit] = useState<MetadataItem | null | 'new'>(null);
  const [merging, setMerging] = useState(false);
  const [duplicates, setDuplicates] = useState(false);
  const data = useAsync((signal) => get<MetadataItem[]>(`/api/${kind.id}`, signal), [kind.id]);
  const [sort, setSort] = useState<Sort>(storedSort);
  const onSort = (key: SortKey) => {
    // The same column again: the other direction; another column: A–Z, or the most used first.
    const next: Sort =
      sort.key === key ? { key, order: sort.order === 'asc' ? 'desc' : 'asc' } : { key, order: key === 'count' ? 'desc' : 'asc' };
    setSort(next);
    try {
      localStorage.setItem(SORT_STORE, JSON.stringify(next));
    } catch {
      // not kept – fine
    }
  };
  const items = useMemo(() => {
    const dir = sort.order === 'asc' ? 1 : -1;
    const byName = (a: MetadataItem, b: MetadataItem) => collator.compare(a.name, b.name);
    return (data.data ?? [])
      .filter((i) => !find || i.name.toLowerCase().includes(find.toLowerCase()))
      .sort((a, b) =>
        sort.key === 'count' ? ((a.document_count ?? 0) - (b.document_count ?? 0)) * dir || byName(a, b) : byName(a, b) * dir,
      );
  }, [data.data, find, sort]);
  const allShown = items.length > 0 && items.every((i) => selected.has(i.id));
  const reload = () => {
    setSelected(new Set());
    void data.reload();
    void loadMetadata(true);
  };
  const remove = async (item: MetadataItem) => {
    if (
      !(await confirm({
        title: t('Delete “{name}”?', { name: item.name }),
        message: item.document_count
          ? t('It is removed from {n} document(s).', { n: formatNumber(item.document_count) })
          : t('No document uses it.'),
        confirmLabel: t('Delete'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/${kind.id}/${item.id}`);
      reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const selectedItems = (data.data ?? []).filter((i) => selected.has(i.id));
  return (
    <Page>
      <PageHeader title={t('Tags & metadata')} description={t('Rename, merge and clean up what the AI and you have created.')} />
      <Tabs
        id="metadata"
        value={kind.id}
        onChange={(k) => {
          setSelected(new Set());
          navigate(`/metadata?kind=${k}`, { replace: true });
        }}
        tabs={KINDS.map((k) => ({ id: k.id, label: k.label }))}
      />
      <div className="mt-5" {...tabPanelProps('metadata', kind.id)}>
        {duplicates && kind.id !== 'custom-fields' && (
          <DuplicatesPanel
            key={kind.id}
            kind={kind}
            items={data.data ?? []}
            onChanged={reload}
            onClose={() => setDuplicates(false)}
          />
        )}
        <Card
          bodyClassName="p-0"
          title={
            <div className="flex items-center gap-2">
              <Tags className="size-4" /> {kind.count(formatNumber(data.data?.length ?? 0))}
            </div>
          }
          actions={
            <>
              <SearchInput
                value={find}
                onChange={(e) => setFind(e.target.value)}
                onClear={() => setFind('')}
                placeholder={t('Find…')}
                boxClassName="w-48"
                className="h-8 text-sm"
                aria-label={t('Find')}
              />
              {selected.size > 1 && (
                <Button size="sm" icon={<Combine className="size-4" />} onClick={() => setMerging(true)}>
                  {t('Merge {n}', { n: selected.size })}
                </Button>
              )}
              {kind.id !== 'custom-fields' && !duplicates && (
                <Button size="sm" icon={<Copy className="size-4" />} onClick={() => setDuplicates(true)}>
                  {t('Find duplicates')}
                </Button>
              )}
              <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEdit('new')}>
                {t('New')}
              </Button>
            </>
          }
        >
          {data.error && <Alert tone="danger">{data.error}</Alert>}
          {!data.data ? (
            <Skeleton className="m-5 h-40" />
          ) : items.length === 0 ? (
            <EmptyState title={find ? t('Nothing found') : kind.none} />
          ) : (
            <>
              <div className="flex items-center gap-3 border-b border-border px-5 py-2 text-xs font-medium text-muted">
                <input
                  type="checkbox"
                  aria-label={t('Select all shown')}
                  checked={allShown}
                  ref={(el) => {
                    if (el) el.indeterminate = !allShown && items.some((i) => selected.has(i.id));
                  }}
                  onChange={(e) => setSelected(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())}
                />
                <div className="min-w-0 flex-1">
                  <SortButton k="name" sort={sort} onSort={onSort}>
                    {t('Name')}
                  </SortButton>
                </div>
                <SortButton k="count" sort={sort} onSort={onSort}>
                  {t('Documents')}
                </SortButton>
                <span className="w-[4.75rem] shrink-0" aria-hidden />
              </div>
              <ul className="divide-y divide-border">
                {items.map((i) => (
                  <li key={i.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                    <input
                      type="checkbox"
                      aria-label={t('Select {name}', { name: i.name })}
                      checked={selected.has(i.id)}
                      onChange={(e) =>
                        setSelected((s) => {
                          const n = new Set(s);
                          if (e.target.checked) n.add(i.id);
                          else n.delete(i.id);
                          return n;
                        })
                      }
                    />
                    {kind.id === 'tags' && <span className="size-3 shrink-0 rounded-full" style={{ background: tagColor(i.name, i.color) }} />}
                    <span className="min-w-0 flex-1 truncate font-medium">{i.name}</span>
                    {i.data_type && <Badge>{i.data_type}</Badge>}
                    {kind.filter ? (
                      <Link
                        href={`/documents?${kind.filter}=${i.id}`}
                        className="text-xs text-muted tabular-nums hover:text-fg hover:underline"
                      >
                        {t('{n} documents', { n: formatNumber(i.document_count) })}
                      </Link>
                    ) : (
                      <span className="text-xs text-muted tabular-nums">
                        {t('{n} documents', { n: formatNumber(i.document_count) })}
                      </span>
                    )}
                    <IconButton label={t('Rename')} onClick={() => setEdit(i)}>
                      <Pencil className="size-4" />
                    </IconButton>
                    <IconButton danger label={t('Delete')} onClick={() => remove(i)}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>
      </div>
      {edit && <EditModal kind={kind} item={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={reload} />}
      {merging && <MergeModal kind={kind} items={selectedItems} onClose={() => setMerging(false)} onDone={reload} />}
    </Page>
  );
}
