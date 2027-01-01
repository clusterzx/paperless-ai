/**
 * Editing the PDF of a document (built-in archive): turn, remove and reorder pages (a new version),
 * split into new documents, merge several into one.
 */
import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, RotateCcw, RotateCw, Trash2, Undo2 } from 'lucide-react';
import type { DocumentDetail } from '@shared/api';
import { Alert, Button, Field, IconButton, Input, Modal, useToast } from './ui';
import { errorMessage, post } from '../lib/api';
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

export function SplitModal({
  doc,
  onClose,
  onDone,
}: {
  doc: DocumentDetail;
  onClose: () => void;
  onDone: (ids: number[]) => void;
}) {
  const toast = useToast();
  const total = doc.page_count ?? 1;
  const [parts, setParts] = useState(total > 1 ? `1, 2-${total}` : '1');
  const [deleteOriginal, setDeleteOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const split = async () => {
    setBusy(true);
    try {
      const res = await post<{ documents: number[]; text: TextState }>(`/api/documents/${doc.id}/split`, {
        parts,
        deleteOriginal,
      });
      toast.success(t('{n} new document(s)', { n: res.documents.length }));
      tellText(toast, res.text);
      onDone(res.documents);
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
      title={t('Split into documents')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!parts.trim()} onClick={() => void split()}>
            {t('Split')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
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
          <Input value={parts} onChange={(e) => setParts(e.target.value)} className="font-mono" />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={deleteOriginal} onChange={(e) => setDeleteOriginal(e.target.checked)} />
          {t('Move this document to the trash afterwards')}
        </label>
        <p className="text-xs text-muted">
          {t('The new documents get the title (numbered), correspondent, type, tags and fields of this one.')}
        </p>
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
