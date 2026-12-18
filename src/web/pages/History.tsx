import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import {
  ArrowDown,
  ArrowUp,
  ExternalLink,
  Eye,
  History as HistoryIcon,
  MessageSquareText,
  RefreshCw,
  RotateCcw,
  Search,
  Split,
  Undo2,
} from 'lucide-react';
import type { HistoryPage as HistoryPageData } from '@shared/api';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  LinkButton,
  Modal,
  PageHeader,
  Pagination,
  SearchInput,
  Select,
  Skeleton,
  Switch,
  useConfirm,
  useToast,
} from '../components/ui';
import { errorMessage, get, post, qs } from '../lib/api';
import { useAsync, useDebounced } from '../lib/hooks';
import { cn, formatDate, formatNumber, timeAgo } from '../lib/format';
import { useMetadata } from '../lib/metadata';
import { t } from '../lib/i18n';
import { sourceLabel } from '../lib/labels';

type Item = HistoryPageData['items'][number];
type SortKey = 'createdAt' | 'documentId' | 'title' | 'correspondent';
type Sort = { key: SortKey; order: 'asc' | 'desc' };

function SortHead({
  k,
  sort,
  onSort,
  children,
  className,
}: {
  k: SortKey;
  sort: Sort;
  onSort: (k: SortKey) => void;
  children: ReactNode;
  className?: string;
}) {
  const active = sort.key === k;
  return (
    <th
      className={cn('px-3 py-2.5 font-medium', className)}
      aria-sort={active ? (sort.order === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      <button className="inline-flex items-center gap-1 tracking-wide uppercase hover:text-fg" onClick={() => onSort(k)}>
        {children}
        {active && (sort.order === 'desc' ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />)}
      </button>
    </th>
  );
}

function DetailModal({ item, onClose }: { item: Item | null; onClose: () => void }) {
  const meta = useMetadata();
  if (!item) return null;
  const b = item.before;
  const a = item.after as Record<string, unknown>;
  const tagNames = (ids?: unknown) => (Array.isArray(ids) ? ids.map((id) => meta.tagName(Number(id))).join(', ') : '–');
  const rows: [string, string, string | null][] = [
    [t('Title'), b.title ?? '–', (a.title as string) ?? null],
    [t('Tags'), tagNames(b.tags), a.tags ? tagNames(a.tags) : null],
    [
      t('Correspondent'),
      meta.correspondentName(b.correspondent) ?? '–',
      a.correspondent !== undefined ? (meta.correspondentName(a.correspondent as number) ?? item.correspondent ?? '–') : null,
    ],
    [
      t('Document type'),
      meta.documentTypeName(b.document_type) ?? '–',
      a.document_type !== undefined ? (meta.documentTypeName(a.document_type as number) ?? item.documentType ?? '–') : null,
    ],
    [t('Date'), b.created ?? '–', (a.created as string) ?? null],
  ];
  return (
    <Modal open onClose={onClose} title={t('Document #{id}', { id: item.documentId })} size="lg">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-2 text-xs">
          <Badge>{formatDate(item.createdAt, true)}</Badge>
          <Badge tone="info">{sourceLabel(item.source)}</Badge>
          {item.model && <Badge>{item.model}</Badge>}
          {item.prompt && (
            <Badge tone="accent" title={t('Library prompt of the prompt rule the document was analysed with')}>
              <Split className="size-3" /> {item.prompt.name}
            </Badge>
          )}
          {item.totalTokens > 0 && <Badge>{t('{n} tokens', { n: formatNumber(item.totalTokens) })}</Badge>}
          {item.revertedAt && <Badge tone="warn">{t('reverted {date}', { date: formatDate(item.revertedAt, true) })}</Badge>}
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="w-32 pb-2 font-medium">{t('Field')}</th>
              <th className="pb-2 font-medium">{t('Before')}</th>
              <th className="pb-2 font-medium">{t('After')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map(([label, before, after]) => (
              <tr key={label} className="align-top">
                <td className="py-2 text-muted">{label}</td>
                <td className="py-2 pr-3 break-words">{before}</td>
                <td
                  className={cn(
                    'py-2 break-words',
                    after !== null && after !== before ? 'font-medium text-accent-text' : 'text-faint',
                  )}
                >
                  {after ?? t('unchanged')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {Boolean(item.suggestion) && (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-muted">{t('Raw AI suggestion')}</summary>
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-surface-2 p-3 text-xs">
              {JSON.stringify(item.suggestion, null, 2)}
            </pre>
          </details>
        )}
      </div>
    </Modal>
  );
}

export default function HistoryPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [, navigate] = useLocation();
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState('');
  const [correspondent, setCorrespondent] = useState('');
  const [includeReverted, setIncludeReverted] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sort, setSort] = useState<Sort>({ key: 'createdAt', order: 'desc' });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [detail, setDetail] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const q = useDebounced(search, 300);

  const filters = useAsync(
    () => get<{ tags: { id: number; name: string }[]; correspondents: string[] }>('/api/history/filters'),
    [],
  );
  const data = useAsync(
    (signal) =>
      get<HistoryPageData>(
        `/api/history${qs({ page, pageSize, search: q, tag, correspondent, sort: sort.key, order: sort.order, includeReverted: includeReverted || undefined })}`,
        signal,
      ),
    [page, pageSize, q, tag, correspondent, sort, includeReverted],
  );
  const items = useMemo(() => data.data?.items ?? [], [data.data]);
  const selectedDocs = useMemo(
    () => [...new Set(items.filter((i) => selected.has(i.id)).map((i) => i.documentId))],
    [items, selected],
  );
  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id));
  // The selection only covers rows on screen – start over when another page, filter or order is shown.
  useEffect(() => setSelected(new Set()), [page, pageSize, q, tag, correspondent, sort, includeReverted]);

  const sortBy = (key: SortKey) => setSort((s) => ({ key, order: s.key === key && s.order === 'desc' ? 'asc' : 'desc' }));

  /** Runs an action; it returns false when it did not run (confirmation cancelled) – then the selection is kept. */
  const act = async (fn: () => Promise<boolean>) => {
    setBusy(true);
    try {
      if (!(await fn())) return;
      setSelected(new Set());
      await data.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const revert = (docIds: number[]) =>
    act(async () => {
      if (
        !(await confirm({
          title: t('Undo AI changes of {n} document(s)?', { n: docIds.length }),
          message: t(
            'Title, tags, correspondent, document type, date and custom fields are restored to the values before the first AI change. The documents will not be processed automatically again.',
          ),
          confirmLabel: t('Undo changes'),
          danger: true,
        }))
      )
        return false;
      const res = await post<{ results: { documentId: number; ok: boolean; error?: string }[] }>('/api/history/revert', {
        documentIds: docIds,
      });
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length) toast.error(t('{n} could not be restored: {error}', { n: failed.length, error: failed[0].error }));
      if (res.results.length - failed.length)
        toast.success(t('{n} document(s) restored', { n: res.results.length - failed.length }));
      return true;
    });

  const reprocess = (docIds: number[]) =>
    act(async () => {
      if (
        !(await confirm({
          title: t('Process {n} document(s) again?', { n: docIds.length }),
          message: t('The documents are analyzed again with the current settings and prompt.'),
          confirmLabel: t('Process again'),
        }))
      )
        return false;
      const res = await post<{ queued: number }>('/api/processing/documents', { ids: docIds });
      toast.success(t('{n} document(s) queued', { n: res.queued }));
      return true;
    });

  const resetAll = () =>
    act(async () => {
      if (
        !(await confirm({
          title: t('Reset processing state of all documents?'),
          message: t(
            'Paperless-AI forgets which documents it has processed. With automatic processing enabled, ALL matching documents will be analyzed again (this may cost tokens). The history is kept.',
          ),
          confirmLabel: t('Reset all'),
          danger: true,
        }))
      )
        return false;
      const res = await post<{ reset: number }>('/api/history/reset', { all: true });
      toast.success(t('Processing state of {n} document(s) reset', { n: res.reset }));
      return true;
    });

  return (
    <Page wide>
      <PageHeader
        title={t('History')}
        description={t('Every change the AI made – with undo. Reverting restores the original values.')}
        actions={
          <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={resetAll} disabled={busy}>
            {t('Reset all')}
          </Button>
        }
      />
      <Card bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-2 p-4">
          <div className="relative min-w-[14rem] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <SearchInput
              className="pl-9"
              placeholder={t('Search title, correspondent, type or ID…')}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              onClear={() => {
                setSearch('');
                setPage(1);
              }}
            />
          </div>
          <Select className="w-44" value={tag} onChange={(e) => (setTag(e.target.value), setPage(1))} aria-label={t('Tag')}>
            <option value="">{t('All tags')}</option>
            {filters.data?.tags.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </Select>
          <Select
            className="w-48"
            value={correspondent}
            onChange={(e) => (setCorrespondent(e.target.value), setPage(1))}
            aria-label={t('Correspondent')}
          >
            <option value="">{t('All correspondents')}</option>
            {/* Long names (several shops in one 3.x entry, #1125) shortened; the whole name is filtered by. */}
            {filters.data?.correspondents.map((c) => (
              <option key={c} value={c} title={c.length > 80 ? c : undefined}>
                {c.length > 80 ? `${c.slice(0, 79).trimEnd()}…` : c}
              </option>
            ))}
          </Select>
          <div className="px-2">
            <Switch
              label={<span className="text-xs font-normal text-muted">{t('Show reverted')}</span>}
              checked={includeReverted}
              onChange={(v) => (setIncludeReverted(v), setPage(1))}
            />
          </div>
        </div>

        {selectedDocs.length > 0 && (
          <div className="animate-pop fixed inset-x-0 bottom-5 z-30 mx-auto flex w-fit max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-full border border-border bg-surface/90 py-2 pr-2 pl-5 text-sm shadow-pop backdrop-blur-xl lg:ml-[calc(50%+126px)] lg:-translate-x-1/2">
            <span className="mr-1 font-medium">{t('{n} document(s) selected', { n: selectedDocs.length })}</span>
            <Button
              size="sm"
              variant="danger"
              icon={<Undo2 className="size-3.5" />}
              onClick={() => revert(selectedDocs)}
              loading={busy}
            >
              {t('Undo AI changes')}
            </Button>
            <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => reprocess(selectedDocs)} disabled={busy}>
              {t('Process again')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t('Clear selection')}
            </Button>
          </div>
        )}

        {data.error && (
          <Alert tone="danger" className="m-3">
            {data.error}
          </Alert>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-sm">
            <thead className="border-y border-border bg-surface-2/70 text-left text-[11px] tracking-wide text-faint uppercase">
              <tr>
                <th className="w-10 px-3 py-2.5">
                  <input
                    type="checkbox"
                    aria-label={t('Select all')}
                    className="accent-[var(--accent)]"
                    checked={allSelected}
                    onChange={() => setSelected(allSelected ? new Set() : new Set(items.map((i) => i.id)))}
                  />
                </th>
                <SortHead k="documentId" sort={sort} onSort={sortBy} className="w-20">
                  {t('ID')}
                </SortHead>
                <SortHead k="title" sort={sort} onSort={sortBy}>
                  {t('Title')}
                </SortHead>
                <th className="px-3 py-2.5 font-medium">{t('Tags')}</th>
                <SortHead k="correspondent" sort={sort} onSort={sortBy}>
                  {t('Correspondent')}
                </SortHead>
                <SortHead k="createdAt" sort={sort} onSort={sortBy} className="w-40">
                  {t('Changed')}
                </SortHead>
                <th className="w-36 px-3 py-2.5 text-right font-medium">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.loading && !data.data
                ? Array.from({ length: 6 }, (_, i) => (
                    <tr key={i}>
                      <td colSpan={7} className="p-3">
                        <Skeleton className="h-6" />
                      </td>
                    </tr>
                  ))
                : items.map((i: Item) => (
                    <tr
                      key={i.id}
                      className={cn(
                        'group align-top transition hover:bg-surface-2/60',
                        i.revertedAt && 'opacity-60',
                        selected.has(i.id) && 'bg-accent-soft/40',
                      )}
                    >
                      <td className="px-3 py-3.5">
                        <input
                          type="checkbox"
                          className="accent-[var(--accent)]"
                          aria-label={t('Select {title}', { title: i.title })}
                          checked={selected.has(i.id)}
                          onChange={() =>
                            setSelected((s) => {
                              const n = new Set(s);
                              if (n.has(i.id)) n.delete(i.id);
                              else n.add(i.id);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td className="px-3 py-3.5 font-mono text-xs text-faint">#{i.documentId}</td>
                      <td className="max-w-[22rem] px-3 py-3.5">
                        <div className="font-medium text-fg">{i.title ?? '–'}</div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {i.documentType && <Badge tone="accent">{i.documentType}</Badge>}
                          <Badge>{sourceLabel(i.source)}</Badge>
                          {i.prompt && (
                            <Badge
                              tone="accent"
                              title={t('Analysed with the prompt “{name}” (prompt rule)', { name: i.prompt.name })}
                            >
                              <Split className="size-3" /> {i.prompt.name}
                            </Badge>
                          )}
                          {i.revertedAt && <Badge tone="warn">{t('reverted')}</Badge>}
                        </div>
                      </td>
                      <td className="max-w-[18rem] px-3 py-3.5">
                        <div className="flex flex-wrap gap-1">
                          {i.tagNames.length ? (
                            i.tagNames.map((name) => <Badge key={name}>{name}</Badge>)
                          ) : (
                            <span className="text-faint">–</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3.5">{i.correspondent ?? <span className="text-faint">–</span>}</td>
                      <td className="px-3 py-3.5 text-xs text-muted" title={formatDate(i.createdAt, true)}>
                        {timeAgo(i.createdAt)}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex justify-end gap-0.5 opacity-70 transition group-focus-within:opacity-100 group-hover:opacity-100">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('Details')}
                            title={t('Details')}
                            onClick={() => setDetail(i)}
                          >
                            <Eye className="size-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('Chat')}
                            title={t('Chat about this document')}
                            onClick={() => navigate(`/documents/${i.documentId}?tab=chat`)}
                          >
                            <MessageSquareText className="size-4" />
                          </Button>
                          <LinkButton
                            href={i.url}
                            size="sm"
                            variant="ghost"
                            aria-label={t('Open the document')}
                            title={t('Open the document')}
                          >
                            <ExternalLink className="size-4" />
                          </LinkButton>
                          {i.canRevert && (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={t('Undo')}
                              title={t('Undo AI changes')}
                              onClick={() => revert([i.documentId])}
                            >
                              <Undo2 className="size-4 text-danger" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
          {data.data && !items.length && (
            <EmptyState icon={<HistoryIcon className="size-5" />} title={t('No entries')}>
              {data.data.total ? t('No entries match your filters.') : t('Changes made by the AI will appear here.')}
            </EmptyState>
          )}
        </div>
        {data.data && data.data.filtered > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
            <Select
              className="h-8 w-28 py-0 text-xs"
              value={pageSize}
              onChange={(e) => (setPageSize(Number(e.target.value)), setPage(1))}
              aria-label={t('Page size')}
            >
              {[10, 25, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {t('{n} / page', { n })}
                </option>
              ))}
            </Select>
            <div className="flex-1">
              <Pagination page={page} pageSize={pageSize} total={data.data.filtered} onPage={setPage} />
            </div>
          </div>
        )}
      </Card>
      <DetailModal item={detail} onClose={() => setDetail(null)} />
    </Page>
  );
}
