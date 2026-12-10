import { useEffect, useMemo, useState } from 'react';
import { Link } from 'wouter';
import { ExternalLink, Eye, Gauge, RefreshCw, Save, ScanText, Search, Settings2, Undo2, Wand2 } from 'lucide-react';
import type {
  OcrDocumentItem,
  OcrDocumentText,
  OcrFilter,
  OcrListResponse,
  OcrStatus,
  TextQuality,
  TextQualityLevel,
} from '@shared/api';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  LinkButton,
  Modal,
  PageHeader,
  Pagination,
  Select,
  Skeleton,
  Switch,
  Tabs,
  useConfirm,
  useToast,
} from '../components/ui';
import { errorMessage, get, post, qs } from '../lib/api';
import { useAsync, useDebounced, useInterval } from '../lib/hooks';
import { cn, duration, formatDate, formatNumber, timeAgo } from '../lib/format';
import { t, tr } from '../lib/i18n';

const LEVEL_TONE: Record<TextQualityLevel, 'danger' | 'warn' | 'info' | 'success'> = {
  missing: 'danger',
  poor: 'danger',
  fair: 'warn',
  good: 'success',
};
const LEVEL_LABEL: Record<TextQualityLevel, string> = {
  missing: t('No text'),
  poor: t('Poor'),
  fair: t('Fair'),
  good: t('Good'),
};
const BAR: Record<TextQualityLevel, string> = { missing: 'bg-danger', poor: 'bg-danger', fair: 'bg-warn', good: 'bg-success' };

const FILTER_TABS: { id: OcrFilter; label: string }[] = [
  { id: 'needs', label: t('Needs OCR') },
  { id: 'missing', label: t('No text') },
  { id: 'poor', label: t('Poor') },
  { id: 'fair', label: t('Fair') },
  { id: 'good', label: t('Good') },
  { id: 'done', label: t('OCR done') },
  { id: 'failed', label: t('Failed') },
  { id: 'all', label: t('All') },
];

const MODE_LABEL: Record<string, string> = {
  manual: t('manual only'),
  missing: t('automatic for documents without text'),
  poor: t('automatic for documents without or with poor text'),
  always: t('automatic for every document'),
};

function QualityCell({ item }: { item: OcrDocumentItem }) {
  const q = item.quality;
  return (
    <div className="min-w-[9rem]" title={q.reasons.join('\n') || undefined}>
      <div className="flex items-center gap-2">
        <Badge tone={LEVEL_TONE[q.level]}>{LEVEL_LABEL[q.level]}</Badge>
        <span className="text-xs text-faint tabular-nums">{q.score}/100</span>
      </div>
      <div className="mt-1.5 h-1.5 w-28 overflow-hidden rounded-full bg-surface-3">
        <div className={cn('h-full rounded-full', BAR[q.level])} style={{ width: `${Math.max(q.score, 3)}%` }} />
      </div>
      {q.reasons[0] && <div className="mt-1 max-w-[16rem] truncate text-[11px] text-faint">{q.reasons[0]}</div>}
    </div>
  );
}

function OcrCell({ item }: { item: OcrDocumentItem }) {
  if (item.job?.state === 'running') {
    return (
      <Badge tone="info">
        <RefreshCw className="size-3 animate-spin" />
        {item.job.reading
          ? item.job.pages
            ? t('Reading page {page}/{pages}', { page: item.job.page, pages: item.job.pages })
            : t('Reading…')
          : t('AI analysis…')}
      </Badge>
    );
  }
  if (item.job?.state === 'queued') return <Badge tone="info">{t('Queued')}</Badge>;
  const r = item.ocr;
  if (!r) return <span className="text-faint">–</span>;
  if (r.status === 'failed') {
    return (
      <div className="max-w-[16rem]">
        <Badge tone="danger">{t('Failed')}</Badge>
        <div className="mt-1 truncate text-[11px] text-danger" title={r.error ?? undefined}>
          {r.error}
        </div>
      </div>
    );
  }
  return (
    <div className="text-xs">
      <div className="flex flex-wrap items-center gap-1">
        {r.revertedAt ? (
          <Badge tone="warn">{t('Reverted')}</Badge>
        ) : r.keptOriginal ? (
          <Badge tone="warn" title={t('The OCR text did not score better than the existing text – the existing text is kept')}>
            {t('Original kept')}
          </Badge>
        ) : (
          <Badge tone="success">{r.writtenBack ? t('Saved') : t('Done')}</Badge>
        )}
        {r.provider && <Badge>{r.provider.toUpperCase()}</Badge>}
        {r.pdf && !r.revertedAt && (
          <Badge
            tone="info"
            title={
              r.pdf === 'version'
                ? t('The OCR text was laid into the PDF and uploaded to Paperless-ngx as a new version')
                : t('The OCR text was laid into the archive PDF')
            }
          >
            {t('Searchable PDF')}
          </Badge>
        )}
        {r.pdfError && (
          <Badge tone="warn" title={r.pdfError}>
            {t('No searchable PDF')}
          </Badge>
        )}
        {r.scoreBefore !== null && r.scoreAfter !== null && (
          <span
            className={cn('tabular-nums', r.scoreAfter > r.scoreBefore ? 'text-success' : 'text-faint')}
            title={t('Text quality before → after OCR')}
          >
            {r.scoreBefore} → {r.scoreAfter}
          </span>
        )}
      </div>
      <div className="mt-1 text-faint" title={formatDate(r.at, true)}>
        {t('{n} chars', { n: formatNumber(r.chars) })} ·{' '}
        {r.meanScore !== null ? t('{n} % conf.', { n: Math.round(r.meanScore * 100) }) : ''}
        {r.durationMs !== null ? ` · ${duration(r.durationMs)}` : ''} · {timeAgo(r.at)}
        {r.totalPages && r.pages && r.totalPages > r.pages
          ? ` · ${t('first {pages}/{total} pages', { pages: r.pages, total: r.totalPages })}`
          : ''}
      </div>
    </div>
  );
}

function QualityBadge({ quality }: { quality: TextQuality | null }) {
  if (!quality) return null;
  return <Badge tone={LEVEL_TONE[quality.level]}>{`${LEVEL_LABEL[quality.level]} · ${quality.score}/100`}</Badge>;
}

function TextModal({
  id,
  onClose,
  onRevert,
  onApply,
}: {
  id: number | null;
  onClose: () => void;
  onRevert: (id: number) => void;
  onApply: (id: number) => void;
}) {
  const data = useAsync(
    (signal) => (id ? get<OcrDocumentText>(`/api/ocr/documents/${id}`, signal) : Promise.resolve(null)),
    [id],
  );
  const d = data.data;
  const done = d?.ocr?.status === 'done' && d.ocrText !== null;
  return (
    <Modal
      open={id !== null}
      onClose={onClose}
      size="xl"
      title={d ? `#${d.id} ${d.title}` : t('Document text')}
      footer={
        d && done ? (
          d.inPaperless ? (
            <Button variant="danger" icon={<Undo2 className="size-4" />} onClick={() => onRevert(d.id)}>
              {t('Restore the text before OCR')}
            </Button>
          ) : (
            <Button variant="primary" icon={<Save className="size-4" />} onClick={() => onApply(d.id)}>
              {t('Save OCR text')}
            </Button>
          )
        ) : undefined
      }
    >
      {data.error && <Alert tone="danger">{data.error}</Alert>}
      {!d ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="space-y-4">
          {d.ocr?.keptOriginal && !d.inPaperless && (
            <Alert tone="warn" title={t('The existing text was kept')}>
              {t(
                'The OCR result did not score better ({after}/100) than the existing text ({before}/100), so it was not saved and the AI analysed the existing text. If the OCR text is better anyway, save it – the document is then analysed again.',
                { after: d.ocr.scoreAfter, before: d.ocr.scoreBefore },
              )}
            </Alert>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {[
              {
                label: d.inPaperless ? t('Before OCR') : t('Text of the document'),
                text: d.originalText,
                extra: <QualityBadge quality={d.originalQuality} />,
              },
              {
                label: d.inPaperless ? t('OCR result, now saved') : t('OCR result'),
                text: d.ocrText,
                extra: <QualityBadge quality={d.ocrQuality} />,
              },
            ].map((col) => (
              <div key={col.label} className="min-w-0">
                <div className="mb-2 flex items-center justify-between gap-2 text-xs font-medium tracking-wide text-faint uppercase">
                  <span>{col.label}</span>
                  {col.extra}
                </div>
                <pre className="max-h-[55vh] overflow-auto rounded-xl border border-border bg-surface-2 p-3 font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap">
                  {col.text?.trim() ? col.text : <span className="text-faint">{t('(no text)')}</span>}
                </pre>
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

export default function OcrPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [filter, setFilter] = useState<OcrFilter>('needs');
  const [search, setSearch] = useState('');
  const q = useDebounced(search, 300);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [detail, setDetail] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const status = useAsync((signal) => get<OcrStatus>('/api/ocr/status', signal), []);
  const list = useAsync(
    (signal) => get<OcrListResponse>(`/api/ocr/documents${qs({ filter, search: q || undefined, page, pageSize })}`, signal),
    [filter, q, page, pageSize],
  );
  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const allSelected = items.length > 0 && items.every((i) => selected.has(i.id));
  useEffect(() => setSelected(new Set()), [filter, q, page, pageSize]);

  const s = status.data;
  // What reads the documents, for the texts "… with {engine}".
  const engine = !s
    ? 'OCR'
    : s.engine === 'vision'
      ? s.provider
        ? t('the vision model {model}|after "with"', { model: s.provider })
        : t('the vision model|after "with"')
      : 'PaddleOCR';
  // Fast refresh while anything runs – the status and every listed document are checked, so a
  // moment between two jobs never looks like "idle".
  const working = Boolean((s && (s.queue > 0 || s.active || s.analysis.running)) || items.some((i) => i.job));
  // Live progress while something is running; otherwise refresh now and then.
  useInterval(
    () => {
      void status.reload();
      void list.reload();
    },
    working ? 2000 : 30_000,
  );

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      await Promise.all([status.reload(), list.reload()]);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const run = (body: { ids?: number[]; filter?: OcrFilter }, count: number) =>
    act(async () => {
      const writeBack = s?.writeBack ?? true;
      let analyze = true;
      const ok = await confirm({
        title: t('Read {n} document(s) with OCR?', { n: count }),
        message: (
          <div className="space-y-4">
            <p>
              {writeBack
                ? t('The documents are read with {engine} and their text is replaced (can be reverted).', { engine })
                : t('The documents are read with {engine}.', { engine })}
            </p>
            <AnalyzeChoice onChange={(v) => (analyze = v)} />
          </div>
        ),
        confirmLabel: t('Start OCR'),
      });
      if (!ok) return;
      const res = await post<{ queued: number }>('/api/ocr/run', analyze ? body : { ...body, analyze: false });
      setSelected(new Set());
      toast.success(t('{n} document(s) queued for OCR', { n: res.queued }));
    });

  const apply = (id: number) =>
    act(async () => {
      const ok = await confirm({
        title: t('Save the OCR text?'),
        message: t(
          'The text of the document is replaced with the OCR result (the current text is kept for undo), and the AI analyses the document again.',
        ),
        confirmLabel: t('Save OCR text'),
      });
      if (!ok) return;
      await post(`/api/ocr/documents/${id}/apply`);
      setDetail(null);
      toast.success(t('OCR text saved – the document is analysed again'));
    });

  const revert = (id: number) =>
    act(async () => {
      const ok = await confirm({
        title: t('Restore the text before OCR?'),
        message: t(
          'The text from before the OCR is restored and a searchable PDF made of it is removed (the archive PDF, or the version in Paperless-ngx). Title, tags etc. set by the AI stay – undo them in the history if needed.',
        ),
        confirmLabel: t('Revert'),
        danger: true,
      });
      if (!ok) return;
      await post(`/api/ocr/documents/${id}/revert`);
      setDetail(null);
      toast.success(t('OCR text reverted'));
    });

  const counts = list.data?.counts;
  const disabled = s && !s.enabled;

  return (
    <Page wide>
      <PageHeader
        title="OCR"
        description={t(
          'Find documents whose text is missing or garbled and read them again with {engine}. Afterwards the AI names and tags them.',
          {
            engine,
          },
        )}
        actions={
          <>
            <Button
              variant="ghost"
              icon={<RefreshCw className={cn('size-4', s?.analysis.running && 'animate-spin')} />}
              onClick={() => act(() => post('/api/ocr/assess', { full: true }).then(() => undefined))}
              disabled={busy || s?.analysis.running}
            >
              {t('Re-check text quality')}
            </Button>
            <Button
              variant="primary"
              icon={<Wand2 className="size-4" />}
              disabled={busy || disabled || !counts?.needs}
              onClick={() => run({ filter: 'needs' }, counts?.needs ?? 0)}
            >
              {t('OCR all that need it')}
              {counts?.needs ? ` (${formatNumber(counts.needs)})` : ''}
            </Button>
          </>
        }
      />

      {s && !s.available && (
        <Alert tone="danger" className="mb-4" title={t('OCR is not available')}>
          {s.engine === 'vision'
            ? t('The libraries for the page images (sharp, @hyzyla/pdfium) are not installed in this installation.')
            : t('The OCR libraries (onnxruntime-node, sharp, @hyzyla/pdfium) are not installed in this installation.')}
        </Alert>
      )}
      {disabled && (
        <Alert
          tone="warn"
          className="mb-4"
          title={t('OCR is disabled')}
          action={
            <Link href="/settings?tab=ocr" className="self-center text-sm font-medium text-accent-text hover:underline">
              {t('Enable in settings')}
            </Link>
          }
        >
          {t('The text quality is still checked, but no document is read until OCR is enabled.')}
        </Alert>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Card className="sm:col-span-2" bodyClassName="flex h-full flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4 text-sm">
          <span className="flex items-center gap-2">
            <Settings2 className="size-4 text-faint" />{' '}
            {tr('Mode: {mode}', { mode: <b className="font-medium">{s ? (MODE_LABEL[s.mode] ?? s.mode) : '…'}</b> })}
          </span>
          <span>
            {tr('Text of the document: {value}', {
              value: <b className="font-medium">{s?.writeBack ? t('replaced (with undo)') : t('unchanged')}</b>,
            })}
          </span>
          <span>
            {tr('Searchable PDF: {value}', { value: <b className="font-medium">{s?.searchablePdf ? t('yes') : t('no')}</b> })}
          </span>
          {s?.api.enabled && (
            <span title={t('Files other applications (Paperless-ngx …) sent to the OCR API server')}>
              OCR API: <b className="font-medium">{t('{n} files in 24 h', { n: s.api.readToday })}</b>
              {s.api.lastAt ? <span className="text-faint"> · {t('last {time}', { time: timeAgo(s.api.lastAt) })}</span> : null}
            </span>
          )}
          {s?.engine === 'vision' ? (
            <span>{tr('Vision model: {model}', { model: <b className="font-medium">{s.provider ?? '…'}</b> })}</span>
          ) : (
            <>
              <span title={s?.model.note ?? undefined}>
                {tr('Model: {model}', { model: <b className="font-medium">{s ? s.model.label : '…'}</b> })}
                {s?.model.note && <span className="text-warn"> ({t('fallback')})</span>}
              </span>
              <span>
                {tr('Device: {device}', {
                  device: <b className="font-medium">{s?.provider ? s.provider.toUpperCase() : t('loaded on first use')}</b>,
                })}
              </span>
            </>
          )}
          <Link href="/settings?tab=ocr" className="ml-auto text-xs text-accent-text hover:underline">
            {t('OCR settings')}
          </Link>
        </Card>
        <Card bodyClassName="flex h-full items-center px-5 py-4 text-sm">
          {s?.active ? (
            <div>
              <div className="flex items-center gap-2 font-medium">
                <ScanText className="size-4 animate-pulse text-accent" />{' '}
                {s.active.documentId === null ? t('Reading for the OCR API') : t('Reading #{id}', { id: s.active.documentId })}
                {s.active.pages ? ` – ${t('page {page}/{pages}', { page: s.active.page, pages: s.active.pages })}` : ''}
              </div>
              <div className="mt-0.5 truncate text-xs text-muted">{s.active.title}</div>
              {s.queue > 0 && <div className="mt-1 text-xs text-faint">{t('{n} more queued', { n: s.queue })}</div>}
            </div>
          ) : s?.analysis.running ? (
            <div className="flex items-center gap-2">
              <Gauge className="size-4 text-accent" />{' '}
              {t('Checking text quality {progress}', {
                progress: s.analysis.total ? `${s.analysis.done}/${s.analysis.total}` : '…',
              })}
            </div>
          ) : s?.queue ? (
            <div>{t('{n} document(s) queued (processing paused or busy)', { n: s.queue })}</div>
          ) : (
            <div className="text-muted">
              {t('Idle')}
              {s?.analysis.lastAt ? ` · ${t('quality checked {time}', { time: timeAgo(s.analysis.lastAt) })}` : ''}
              {s?.analysis.error && <div className="mt-1 text-xs text-danger">{s.analysis.error}</div>}
            </div>
          )}
        </Card>
      </div>

      <Card bodyClassName="p-0">
        <div className="flex flex-wrap items-center gap-3 p-4">
          <Tabs
            id="ocr-filter"
            value={filter}
            onChange={(v) => (setFilter(v), setPage(1))}
            tabs={FILTER_TABS.map((tab) => ({
              id: tab.id,
              label: `${tab.label}${counts ? ` ${formatNumber(counts[tab.id])}` : ''}`,
            }))}
          />
          <div className="relative min-w-[14rem] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
            <Input
              className="pl-9"
              placeholder={t('Search title or ID…')}
              value={search}
              onChange={(e) => (setSearch(e.target.value), setPage(1))}
            />
          </div>
        </div>

        {selected.size > 0 && (
          <div className="animate-pop fixed inset-x-0 bottom-5 z-30 mx-auto flex w-fit max-w-[calc(100vw-2rem)] flex-wrap items-center gap-2 rounded-full border border-border bg-surface/90 py-2 pr-2 pl-5 text-sm shadow-pop backdrop-blur-xl lg:ml-[calc(50%+126px)] lg:-translate-x-1/2">
            <span className="mr-1 font-medium">{t('{n} document(s) selected', { n: selected.size })}</span>
            <Button
              size="sm"
              variant="primary"
              icon={<ScanText className="size-3.5" />}
              onClick={() => run({ ids: [...selected] }, selected.size)}
              loading={busy}
              disabled={disabled}
            >
              {t('Run OCR')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t('Clear selection')}
            </Button>
          </div>
        )}

        {list.error && (
          <Alert tone="danger" className="m-3">
            {list.error}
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
                <th className="w-20 px-3 py-2.5 font-medium">ID</th>
                <th className="px-3 py-2.5 font-medium">{t('Title')}</th>
                <th className="px-3 py-2.5 font-medium">{t('Text quality')}</th>
                <th className="px-3 py-2.5 font-medium">OCR</th>
                <th className="w-36 px-3 py-2.5 text-right font-medium">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {list.loading && !list.data
                ? Array.from({ length: 6 }, (_, i) => (
                    <tr key={i}>
                      <td colSpan={6} className="p-3">
                        <Skeleton className="h-6" />
                      </td>
                    </tr>
                  ))
                : items.map((i) => (
                    <tr
                      key={i.id}
                      className={cn(
                        'group align-top transition hover:bg-surface-2/60',
                        selected.has(i.id) && 'bg-accent-soft/40',
                      )}
                    >
                      <td className="px-3 py-3.5">
                        <input
                          type="checkbox"
                          className="accent-[var(--accent)]"
                          aria-label={t('Select {name}', { name: i.title })}
                          checked={selected.has(i.id)}
                          onChange={() =>
                            setSelected((cur) => {
                              const n = new Set(cur);
                              if (n.has(i.id)) n.delete(i.id);
                              else n.add(i.id);
                              return n;
                            })
                          }
                        />
                      </td>
                      <td className="px-3 py-3.5 font-mono text-xs text-faint">#{i.id}</td>
                      <td className="max-w-[24rem] px-3 py-3.5">
                        <div className="truncate font-medium text-fg">{i.title || '–'}</div>
                        <div className="mt-0.5 text-xs text-faint">
                          {i.created ? formatDate(i.created) : ''}
                          {i.pages ? ` · ${i.pages === 1 ? t('{n} page', { n: i.pages }) : t('{n} pages', { n: i.pages })}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-3.5">
                        <QualityCell item={i} />
                      </td>
                      <td className="px-3 py-3.5">
                        <OcrCell item={i} />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex justify-end gap-0.5 opacity-70 transition group-focus-within:opacity-100 group-hover:opacity-100">
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('Show text')}
                            title={t('Compare the texts')}
                            onClick={() => setDetail(i.id)}
                          >
                            <Eye className="size-4" />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label={t('Run OCR')}
                            title={t('Read with OCR')}
                            disabled={disabled || Boolean(i.job)}
                            onClick={() => run({ ids: [i.id] }, 1)}
                          >
                            <ScanText className="size-4" />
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
                        </div>
                      </td>
                    </tr>
                  ))}
            </tbody>
          </table>
          {list.data && !items.length && (
            <EmptyState
              icon={<ScanText className="size-5" />}
              title={list.data.counts.all ? t('No documents in this view') : t('No documents checked yet')}
            >
              {list.data.counts.all
                ? filter === 'needs'
                  ? t('Every document has usable text. 🎉')
                  : t('Try another filter.')
                : s?.analysis.running
                  ? t('The text quality of your documents is being checked…')
                  : t('Click “Re-check text quality” to look at all documents.')}
            </EmptyState>
          )}
        </div>
        {list.data && list.data.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
            <Select
              className="h-8 w-28 py-0 text-xs"
              value={pageSize}
              onChange={(e) => (setPageSize(Number(e.target.value)), setPage(1))}
              aria-label={t('Page size')}
            >
              {[25, 50, 100, 200].map((n) => (
                <option key={n} value={n}>
                  {t('{n} / page', { n })}
                </option>
              ))}
            </Select>
            <div className="flex-1">
              <Pagination page={page} pageSize={pageSize} total={list.data.total} onPage={setPage} />
            </div>
          </div>
        )}
      </Card>
      <TextModal id={detail} onClose={() => setDetail(null)} onRevert={revert} onApply={apply} />
    </Page>
  );
}

/** In the confirmation of an OCR run: afterwards the AI analysis, or only the text. */
function AnalyzeChoice({ onChange }: { onChange: (analyze: boolean) => void }) {
  const [analyze, setAnalyze] = useState(true);
  return (
    <Switch
      checked={analyze}
      onChange={(v) => {
        setAnalyze(v);
        onChange(v);
      }}
      label={t('Then run the AI analysis')}
      description={t('Title, tags, correspondent and the other metadata. Off: only the text is read, the metadata stay as they are.')}
    />
  );
}
