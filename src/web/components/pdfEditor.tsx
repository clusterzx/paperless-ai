/**
 * Editing the PDF of a document (built-in archive): turn, remove and reorder pages (a new version),
 * split into new documents, merge several into one.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Merge, RotateCcw, RotateCw, Scissors, Sparkles, Trash2, Undo2 } from 'lucide-react';
import type { DocumentDetail, SplitSuggestion } from '@shared/api';
import { Alert, Badge, Button, Field, IconButton, Input, Modal, useToast } from './ui';
import { del, errorMessage, post } from '../lib/api';
import { cn } from '../lib/format';
import { t } from '../lib/i18n';

/** Whether a document has a PDF that can be edited (a PDF, or an archived PDF of an Office document or e-mail). */
export const editablePdf = (d: DocumentDetail) =>
  d.library_id != null && (d.mime_type === 'application/pdf' || Boolean(d.has_archive));

interface PageItem {
  page: number;
  rotate: number;
  removed: boolean;
}

/** The text of the pages after an edit (#1216). */
type TextState = 'kept' | 'reading' | 'missing';

function tellText(toast: ReturnType<typeof useToast>, text: TextState) {
  if (text === 'reading') toast.info(t('The text is not in the PDF and is being read again with OCR.'));
  if (text === 'missing')
    toast.error(
      t(
        'The result has no text: it is not in the PDF, and OCR cannot read it now. The original or the version before still has it.',
      ),
    );
}

export function PageEditorModal({ doc, onClose, onSaved }: { doc: DocumentDetail; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const total = doc.page_count ?? 1;
  const initial = useMemo(
    () => Array.from({ length: total }, (_, i): PageItem => ({ page: i + 1, rotate: 0, removed: false })),
    [total],
  );
  const [items, setItems] = useState(initial);
  const [busy, setBusy] = useState(false);
  const kept = items.filter((p) => !p.removed);
  const changed = JSON.stringify(items) !== JSON.stringify(initial);
  const update = (i: number, p: Partial<PageItem>) => setItems((list) => list.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const move = (i: number, d: -1 | 1) =>
    setItems((list) => {
      const next = [...list];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });
  const save = async () => {
    setBusy(true);
    try {
      const res = await post<{ comment: string; text: TextState }>(`/api/documents/${doc.id}/pages`, {
        pages: kept.map((p) => ({ page: p.page, rotate: p.rotate })),
      });
      toast.success(t('Saved as a new version: {comment}', { comment: res.comment }));
      tellText(toast, res.text);
      onSaved();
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
      size="xl"
      title={t('Edit pages')}
      footer={
        <>
          <span className="mr-auto text-xs text-muted">
            {t('{kept} of {total} page(s) · saved as a new version – the current one stays under Versions', {
              kept: kept.length,
              total,
            })}
          </span>
          <Button variant="ghost" icon={<Undo2 className="size-4" />} disabled={!changed} onClick={() => setItems(initial)}>
            {t('Reset')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!changed || !kept.length} onClick={() => void save()}>
            {t('Save')}
          </Button>
        </>
      }
    >
      {!kept.length && <Alert tone="warn">{t('At least one page must remain.')}</Alert>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {items.map((p, i) => (
          <li
            key={p.page}
            className={cn(
              'rounded-xl border p-2',
              p.removed ? 'border-danger/40 bg-danger-soft/40 opacity-60' : 'border-border bg-surface',
            )}
            aria-label={t('Page {page}', { page: p.page })}
          >
            <div className="flex aspect-[3/4] items-center justify-center overflow-hidden rounded-lg bg-surface-2">
              <img
                src={`/api/documents/${doc.id}/pages/${p.page}/image?v=${doc.current_version ?? 1}`}
                alt={t('Page {page}', { page: p.page })}
                loading="lazy"
                className="max-h-full max-w-full transition-transform"
                style={{ transform: `rotate(${p.rotate}deg)` }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between gap-1">
              <span className="text-xs text-muted">{p.page}</span>
              <div className="flex">
                <IconButton label={t('Move page {page} back', { page: p.page })} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowLeft className="size-3.5" />
                </IconButton>
                <IconButton
                  label={t('Move page {page} on', { page: p.page })}
                  disabled={i === items.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowRight className="size-3.5" />
                </IconButton>
                <IconButton
                  label={t('Turn page {page} left', { page: p.page })}
                  onClick={() => update(i, { rotate: (p.rotate + 270) % 360 })}
                >
                  <RotateCcw className="size-3.5" />
                </IconButton>
                <IconButton
                  label={t('Turn page {page} right', { page: p.page })}
                  onClick={() => update(i, { rotate: (p.rotate + 90) % 360 })}
                >
                  <RotateCw className="size-3.5" />
                </IconButton>
                <IconButton
                  label={p.removed ? t('Keep page {page}', { page: p.page }) : t('Remove page {page}', { page: p.page })}
                  onClick={() => update(i, { removed: !p.removed })}
                >
                  {p.removed ? <Undo2 className="size-3.5" /> : <Trash2 className="size-3.5" />}
                </IconButton>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

/** Below this the user should look twice at where a suggested document starts. */
const UNSURE_BELOW = 0.75;

const partsText = (s: SplitSuggestion) =>
  s.documents.map((d) => (d.from === d.to ? `${d.from}` : `${d.from}-${d.to}`)).join(', ');

interface Part {
  from: number;
  to: number;
  title: string;
  unsure: boolean;
}

/** The parts as page ranges with the suggested titles; null while the text is no valid list of parts. */
function groupsOf(parts: string, total: number, s: SplitSuggestion | null): Part[] | null {
  const groups: Part[] = [];
  for (const raw of parts.split(',')) {
    if (!raw.trim()) continue;
    const m = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(raw.trim());
    const from = Number(m?.[1]);
    const to = Number(m?.[2] ?? m?.[1]);
    if (!m || from < 1 || to > total || from > to) return null;
    if (groups.some((g) => from <= g.to && to >= g.from)) return null;
    // Changed by hand, a part keeps the suggested title only while it still has the same pages.
    const d = s?.documents.find((x) => x.from === from && x.to === to);
    groups.push({ from, to, title: d?.title ?? '', unsure: d !== undefined && (d.confidence ?? 0) < UNSURE_BELOW });
  }
  return groups;
}

/** A document already made of a part. */
interface Created {
  from: number;
  to: number;
  pages: number;
  id: number;
  title: string;
  text: TextState;
}

/**
 * Split a PDF part by part or all at once. What happens to the new documents and to the original is
 * asked at the end, when it is clear what came out.
 */
export function SplitModal({
  doc,
  autoSuggest = false,
  onClose,
  onDone,
}: {
  doc: DocumentDetail;
  /** Ask the AI right away (a stack opened from the inbox). */
  autoSuggest?: boolean;
  onClose: () => void;
  onDone: (ids: number[]) => void;
}) {
  const toast = useToast();
  const total = doc.page_count ?? 1;
  // A stack starts as one document: "1, 2-41" would look like a result before the AI has answered.
  const whole = total > 1 ? `1-${total}` : '1';
  const [parts, setParts] = useState(total > 1 && !autoSuggest && !doc.stack ? `1, 2-${total}` : whole);
  const [suggestion, setSuggestion] = useState<SplitSuggestion | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  /** Pages that go into no new document. */
  const [removed, setRemoved] = useState<ReadonlySet<number>>(new Set());
  const [created, setCreated] = useState<Created[]>([]);
  const [busy, setBusy] = useState(false);
  /** Page shown large. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [finishing, setFinishing] = useState(false);
  // The large page starts at its top; back in the list, the page shown last is in view again.
  const content = useRef<HTMLDivElement>(null);
  const lastZoom = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (zoom !== null) {
      lastZoom.current = zoom;
      content.current?.scrollIntoView({ block: 'start' });
    } else if (lastZoom.current !== null)
      content.current?.querySelector(`[data-page="${lastZoom.current}"]`)?.scrollIntoView({ block: 'center' });
  }, [zoom, finishing]);
  /** Null: not chosen yet. */
  const [analyzeChoice, setAnalyze] = useState<boolean | null>(null);
  const [deleteOriginal, setDeleteOriginal] = useState(false);

  // Documents the AI told apart do not belong together: they get nothing of the stack's metadata,
  // which the analysis would keep, but an analysis of their own.
  const stack = suggestion !== null || Boolean(doc.stack);
  const analyze = analyzeChoice ?? stack;
  // While the AI looks for the documents, nothing is divided yet.
  const shownParts = suggesting ? whole : parts;
  const groups = groupsOf(shownParts, total, suggesting ? null : suggestion);
  const createdOf = (g: Part, list = created) => list.find((c) => c.from === g.from && c.to === g.to);
  // A part that was split off must stay as it is, or its pages would end up in two documents.
  const valid = groups !== null && created.every((c) => groups.some((g) => createdOf(g) === c));
  const pagesOf = (g: Part) => Array.from({ length: g.to - g.from + 1 }, (_, k) => g.from + k).filter((p) => !removed.has(p));
  const open = groups?.filter((g) => !createdOf(g) && pagesOf(g).length > 0) ?? [];
  const wholeFile = groups?.length === 1 && pagesOf(groups[0]).length === total;
  const canSplit = valid && !wholeFile && !busy && !suggesting;
  const nameOf = (g: Part) =>
    suggesting ? t('The AI is looking for the documents…') : g.title || t('Document {n}', { n: (groups?.indexOf(g) ?? 0) + 1 });
  const zoomed = zoom === null ? undefined : groups?.find((g) => zoom >= g.from && zoom <= g.to);
  const pagesLeft = total - created.reduce((n, c) => n + c.pages, 0);
  const pageImage = (page: number, width: number) =>
    `/api/documents/${doc.id}/pages/${page}/image?width=${width}&v=${doc.current_version ?? 1}`;

  const suggest = async () => {
    setSuggesting(true);
    try {
      const res = await post<SplitSuggestion>(`/api/documents/${doc.id}/split/suggest`);
      setSuggestion(res);
      setParts(partsText(res));
      setRemoved((old) => new Set([...old, ...res.blank]));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSuggesting(false);
    }
  };
  const asked = useRef(false);
  useEffect(() => {
    if (!autoSuggest || asked.current) return;
    asked.current = true;
    void suggest();
  });
  const toggleRemoved = (page: number) =>
    setRemoved((old) => {
      const next = new Set(old);
      if (!next.delete(page)) next.add(page);
      return next;
    });
  /** The part right before this one, when both can still become one document. */
  const joinable = (g: Part) => (createdOf(g) ? undefined : groups?.find((x) => x.to + 1 === g.from && !createdOf(x)));
  /** Put other parts in the place of some; what the user decided on needs no second look. */
  const replaceParts = (old: Part[], next: { from: number; to: number; title: string }[]) => {
    if (!groups) return;
    const list = groups.flatMap((g) => (g === old[0] ? next : old.includes(g) ? [] : [g]));
    setParts(list.map((g) => (g.from === g.to ? `${g.from}` : `${g.from}-${g.to}`)).join(', '));
    setSuggestion(
      (s) =>
        s && {
          ...s,
          documents: [
            ...s.documents.filter((d) => old.every((g) => d.to < g.from || d.from > g.to)),
            ...next.map((g) => ({ ...g, confidence: 1 })),
          ],
        },
    );
  };
  const join = (before: Part, g: Part) =>
    replaceParts([before, g], [{ from: before.from, to: g.to, title: before.title || g.title }]);
  /** A new document starts at this page. */
  const cut = (g: Part, page: number) =>
    replaceParts(
      [g],
      [
        { from: g.from, to: page - 1, title: g.title },
        { from: page, to: g.to, title: '' },
      ],
    );
  /** One request per document: if one fails, it is clear which ones are there. */
  const split = async (list: Part[]) => {
    if (!groups) return;
    setBusy(true);
    let done = created;
    try {
      for (const g of list) {
        const pages = pagesOf(g);
        const title = g.title || `${doc.title} (${groups.indexOf(g) + 1}/${groups.length})`;
        const res = await post<{ documents: number[]; text: TextState }>(`/api/documents/${doc.id}/split`, {
          parts: [pages],
          titles: [title],
          inherit: !stack,
        });
        done = [...done, { from: g.from, to: g.to, pages: pages.length, id: res.documents[0], title, text: res.text }];
        setCreated(done);
      }
      const next = groups.filter((g) => !createdOf(g, done) && pagesOf(g).length > 0);
      if (!next.length) {
        setZoom(null);
        setFinishing(true);
      } else if (zoom !== null) {
        // On with the next document, else with one skipped before.
        setZoom(pagesOf(next.find((g) => g.from > zoom) ?? next[0])[0]);
      }
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const finish = async () => {
    setBusy(true);
    const ids = created.map((c) => c.id);
    try {
      if (analyze) await post('/api/processing/documents', { ids });
      if (doc.stack) await post(`/api/documents/${doc.id}/split/done`);
      if (deleteOriginal) await del(`/api/documents/${doc.id}`);
      toast.success(t('{n} new document(s)', { n: ids.length }));
      // Said once for all of them, the worst first.
      tellText(toast, (['missing', 'reading'] as const).find((s) => created.some((c) => c.text === s)) ?? 'kept');
      onDone(ids);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  // Escape, the cross and a click beside the dialog: first back from the large page; with documents
  // made already, the questions of the end come before the dialog closes.
  const close = () => {
    if (busy) return;
    if (zoom !== null) setZoom(null);
    else if (created.length && !finishing) setFinishing(true);
    else onClose();
  };

  if (finishing)
    return (
      <Modal
        open
        onClose={close}
        size="lg"
        title={t('Finish splitting')}
        footer={
          <>
            {open.length > 0 && (
              <Button variant="ghost" disabled={busy} onClick={() => setFinishing(false)}>
                {t('Continue splitting')}
              </Button>
            )}
            <Button variant="primary" loading={busy} onClick={() => void finish()}>
              {t('Finish')}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm">{t('{n} new document(s)', { n: created.length })}</p>
          <ul className="space-y-1 text-sm">
            {created.map((c) => (
              <li key={c.id}>
                <a href={`/documents/${c.id}`} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                  {c.title}
                </a>{' '}
                <span className="text-xs text-muted">{t('{n} page(s)', { n: c.pages })}</span>
              </li>
            ))}
          </ul>
          {pagesLeft > 0 && (
            <Alert tone="warn">
              {t('{n} page(s) are in none of the new documents, only in the original.', { n: pagesLeft })}
            </Alert>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={analyze} onChange={(e) => setAnalyze(e.target.checked)} />
            {t('Analyse the new documents with AI')}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={deleteOriginal} onChange={(e) => setDeleteOriginal(e.target.checked)} />
            {t('Move the original to the trash')}
          </label>
        </div>
      </Modal>
    );

  return (
    <Modal
      open
      onClose={close}
      size="xl"
      title={t('Split into documents')}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {zoom !== null ? t('Back to the parts') : created.length ? t('Done') : t('Cancel')}
          </Button>
          <Button
            variant={zoom === null ? 'primary' : undefined}
            loading={busy && zoom === null}
            disabled={!canSplit || !open.length}
            onClick={() => void split(open)}
          >
            {created.length
              ? t('Split the remaining {n}', { n: open.length })
              : wholeFile
                ? t('Split')
                : t('Split all {n}', { n: open.length })}
          </Button>
          {zoomed && (
            <Button
              variant="primary"
              loading={busy}
              disabled={!canSplit || !open.includes(zoomed)}
              onClick={() => void split([zoomed])}
            >
              {t('Split off this document')}
            </Button>
          )}
        </>
      }
    >
      <div ref={content}>
        {zoom !== null && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 text-sm break-words">
                {t('Page {page}', { page: zoom })}
                {zoomed && ` · ${nameOf(zoomed)}`}
              </span>
              {zoomed && createdOf(zoomed) ? (
                <Badge tone="success">{t('Done')}</Badge>
              ) : (
                <Button
                  variant="ghost"
                  disabled={busy}
                  icon={removed.has(zoom) ? <Undo2 className="size-4" /> : <Trash2 className="size-4" />}
                  onClick={() => toggleRemoved(zoom)}
                >
                  {removed.has(zoom) ? t('Keep page {page}', { page: zoom }) : t('Remove page {page}', { page: zoom })}
                </Button>
              )}
              {zoomed && zoom > zoomed.from && !createdOf(zoomed) && (
                <Button
                  variant="ghost"
                  disabled={busy || suggesting}
                  icon={<Scissors className="size-4" />}
                  onClick={() => cut(zoomed, zoom)}
                >
                  {t('Split here')}
                </Button>
              )}
              <IconButton label={t('Previous page')} disabled={zoom <= 1} onClick={() => setZoom(zoom - 1)}>
                <ArrowLeft className="size-4" />
              </IconButton>
              <IconButton label={t('Next page')} disabled={zoom >= total} onClick={() => setZoom(zoom + 1)}>
                <ArrowRight className="size-4" />
              </IconButton>
            </div>
            <img
              key={zoom}
              src={pageImage(zoom, 1000)}
              alt={t('Page {page}', { page: zoom })}
              className={cn('mx-auto w-full max-w-3xl rounded-lg border border-border', removed.has(zoom) && 'opacity-40')}
            />
          </div>
        )}
        <div className={cn('space-y-4', zoom !== null && 'hidden')}>
          <Field
            label={t('Parts')}
            hint={t(
              'The PDF has {total} page(s). Each comma starts a new document, e.g. “1-2, 3, 4-{last}”. Pages not named are left out.',
              {
                total,
                last: Math.max(4, total),
              },
            )}
          >
            <Input
              value={shownParts}
              disabled={busy || suggesting}
              onChange={(e) => setParts(e.target.value)}
              className="font-mono"
            />
          </Field>
          {total > 1 && !created.length && (
            <div className="flex flex-wrap items-center gap-3">
              <Button icon={<Sparkles className="size-4" />} loading={suggesting} onClick={() => void suggest()}>
                {t('Suggest with AI')}
              </Button>
              <span className="min-w-0 flex-1 text-xs text-muted">
                {t(
                  'Sends the first and last lines of each page to your AI provider. Scans without text are read first, which can take a few minutes.',
                )}
              </span>
            </div>
          )}
          {suggestion && suggestion.blank.some((p) => removed.has(p)) && (
            <p className="text-xs text-muted">
              {t('{n} blank page(s) are marked as removed. Bring one back with the arrow below it.', {
                n: suggestion.blank.filter((p) => removed.has(p)).length,
              })}
            </p>
          )}
          {!groups && <Alert tone="warn">{t('The parts cannot be shown – check the numbers.')}</Alert>}
          {groups && !valid && <Alert tone="warn">{t('Parts already split off must keep their pages.')}</Alert>}
          {groups?.map((g) => {
            const made = createdOf(g);
            const before = joinable(g);
            return (
              <section
                key={g.from}
                aria-label={nameOf(g)}
                className={cn('rounded-xl border p-3', made ? 'border-border bg-surface-2/60' : 'border-border')}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-medium break-words">{nameOf(g)}</h3>
                  <span className="text-xs text-muted">
                    {g.from === g.to ? t('Page {page}', { page: g.from }) : t('Pages {from}–{to}', { from: g.from, to: g.to })}
                  </span>
                  {g.unsure && !made && <Badge tone="warn">{t('Please check')}</Badge>}
                  <span className="ml-auto flex flex-wrap items-center justify-end gap-1">
                    {before && (
                      <Button
                        variant="ghost"
                        icon={<Merge className="size-4" />}
                        disabled={busy || suggesting}
                        onClick={() => join(before, g)}
                      >
                        {t('Join with the one before')}
                      </Button>
                    )}
                    {made ? (
                      <Badge tone="success">{t('Done')}</Badge>
                    ) : (
                      !suggesting && (
                        <Button variant="ghost" disabled={!canSplit || !open.includes(g)} onClick={() => void split([g])}>
                          {t('Split off')}
                        </Button>
                      )
                    )}
                  </span>
                </div>
                <ul className={cn('mt-2 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6', made && 'opacity-60')}>
                  {Array.from({ length: g.to - g.from + 1 }, (_, k) => g.from + k).map((page) => (
                    <li key={page} data-page={page} className="rounded-lg border border-border bg-surface-2 p-1">
                      <button
                        type="button"
                        aria-label={t('Enlarge page {page}', { page })}
                        onClick={() => setZoom(page)}
                        className="flex aspect-[3/4] w-full cursor-zoom-in items-center justify-center overflow-hidden rounded"
                      >
                        <img
                          src={pageImage(page, 240)}
                          alt=""
                          loading="lazy"
                          className={cn('max-h-full max-w-full', removed.has(page) && 'opacity-25')}
                        />
                      </button>
                      <div className="flex min-h-8 items-center justify-between pl-1">
                        <span className={cn('text-xs text-muted', removed.has(page) && 'line-through')}>{page}</span>
                        {!made && (
                          <span className="flex">
                            {page > g.from && (
                              <IconButton
                                label={t('Split here: page {page} starts a new document', { page })}
                                disabled={busy || suggesting}
                                onClick={() => cut(g, page)}
                              >
                                <Scissors className="size-3.5" />
                              </IconButton>
                            )}
                            <IconButton
                              label={removed.has(page) ? t('Keep page {page}', { page }) : t('Remove page {page}', { page })}
                              disabled={busy}
                              onClick={() => toggleRemoved(page)}
                            >
                              {removed.has(page) ? <Undo2 className="size-3.5" /> : <Trash2 className="size-3.5" />}
                            </IconButton>
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          <p className="text-xs text-muted">
            {doc.stack
              ? t(
                  'The new documents get the tags chosen for the upload; the analysis at the end finds the rest. Removed pages stay in the original.',
                )
              : stack
                ? t(
                    'The new documents start without correspondent, type, tags and fields: the analysis at the end finds their own. Removed pages stay in the original.',
                  )
                : t(
                    'The new documents get the correspondent, type, tags and fields of this one. Removed pages stay in the original.',
                  )}
          </p>
        </div>
      </div>
    </Modal>
  );
}

export function MergeModal({ ids, onClose, onDone }: { ids: number[]; onClose: () => void; onDone: (id: number) => void }) {
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [deleteOriginals, setDeleteOriginals] = useState(false);
  const [busy, setBusy] = useState(false);
  const merge = async () => {
    setBusy(true);
    try {
      const res = await post<{ documentId: number }>('/api/documents/merge', {
        ids,
        title: title.trim() || undefined,
        deleteOriginals,
      });
      toast.success(t('Merged into a new document'));
      onDone(res.documentId);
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
      title={t('Merge {n} documents', { n: ids.length })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void merge()}>
            {t('Merge')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('Title')} hint={t('Empty: the title of the first document.')}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={deleteOriginals} onChange={(e) => setDeleteOriginals(e.target.checked)} />
          {t('Move the merged documents to the trash afterwards')}
        </label>
        <p className="text-xs text-muted">
          {t(
            'The pages follow the order of the list. The new document gets the metadata of the first and the tags of all; all must be PDFs of the same library.',
          )}
        </p>
      </div>
    </Modal>
  );
}
