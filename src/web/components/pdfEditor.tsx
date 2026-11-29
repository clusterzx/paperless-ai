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

/** Whether a document has a PDF that can be edited (a PDF, or an archived PDF of an Office document or e-mail). */
export const editablePdf = (d: DocumentDetail) => d.library_id != null && (d.mime_type === 'application/pdf' || Boolean(d.has_archive));

interface PageItem {
  page: number;
  rotate: number;
  removed: boolean;
}

export function PageEditorModal({ doc, onClose, onSaved }: { doc: DocumentDetail; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const total = doc.page_count ?? 1;
  const initial = useMemo(() => Array.from({ length: total }, (_, i): PageItem => ({ page: i + 1, rotate: 0, removed: false })), [total]);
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
      const res = await post<{ comment: string }>(`/api/documents/${doc.id}/pages`, { pages: kept.map((p) => ({ page: p.page, rotate: p.rotate })) });
      toast.success(`Saved as a new version: ${res.comment}`);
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
      title="Edit pages"
      footer={
        <>
          <span className="mr-auto text-xs text-muted">
            {kept.length} of {total} page(s) · saved as a new version – the current one stays under Versions
          </span>
          <Button variant="ghost" icon={<Undo2 className="size-4" />} disabled={!changed} onClick={() => setItems(initial)}>
            Reset
          </Button>
          <Button variant="primary" loading={busy} disabled={!changed || !kept.length} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      {!kept.length && <Alert tone="warn">At least one page must remain.</Alert>}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {items.map((p, i) => (
          <li key={p.page} className={cn('rounded-xl border p-2', p.removed ? 'border-danger/40 bg-danger-soft/40 opacity-60' : 'border-border bg-surface')} aria-label={`Page ${p.page}`}>
            <div className="flex aspect-[3/4] items-center justify-center overflow-hidden rounded-lg bg-surface-2">
              <img
                src={`/api/documents/${doc.id}/pages/${p.page}/image?v=${doc.current_version ?? 1}`}
                alt={`Page ${p.page}`}
                loading="lazy"
                className="max-h-full max-w-full transition-transform"
                style={{ transform: `rotate(${p.rotate}deg)` }}
              />
            </div>
            <div className="mt-2 flex items-center justify-between gap-1">
              <span className="text-xs text-muted">{p.page}</span>
              <div className="flex">
                <IconButton label={`Move page ${p.page} back`} disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowLeft className="size-3.5" />
                </IconButton>
                <IconButton label={`Move page ${p.page} on`} disabled={i === items.length - 1} onClick={() => move(i, 1)}>
                  <ArrowRight className="size-3.5" />
                </IconButton>
                <IconButton label={`Turn page ${p.page} left`} onClick={() => update(i, { rotate: (p.rotate + 270) % 360 })}>
                  <RotateCcw className="size-3.5" />
                </IconButton>
                <IconButton label={`Turn page ${p.page} right`} onClick={() => update(i, { rotate: (p.rotate + 90) % 360 })}>
                  <RotateCw className="size-3.5" />
                </IconButton>
                <IconButton label={p.removed ? `Keep page ${p.page}` : `Remove page ${p.page}`} onClick={() => update(i, { removed: !p.removed })}>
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

export function SplitModal({ doc, onClose, onDone }: { doc: DocumentDetail; onClose: () => void; onDone: (ids: number[]) => void }) {
  const toast = useToast();
  const total = doc.page_count ?? 1;
  const [parts, setParts] = useState(total > 1 ? `1, 2-${total}` : '1');
  const [deleteOriginal, setDeleteOriginal] = useState(false);
  const [busy, setBusy] = useState(false);
  const split = async () => {
    setBusy(true);
    try {
      const res = await post<{ documents: number[] }>(`/api/documents/${doc.id}/split`, { parts, deleteOriginal });
      toast.success(`${res.documents.length} new document(s)`);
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
      title="Split into documents"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!parts.trim()} onClick={() => void split()}>
            Split
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Parts" hint={`The PDF has ${total} page(s). Each comma starts a new document, e.g. “1-2, 3, 4-${Math.max(4, total)}”. Pages not named are left out.`}>
          <Input value={parts} onChange={(e) => setParts(e.target.value)} className="font-mono" />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={deleteOriginal} onChange={(e) => setDeleteOriginal(e.target.checked)} />
          Move this document to the trash afterwards
        </label>
        <p className="text-xs text-muted">The new documents get the title (numbered), correspondent, type, tags and fields of this one.</p>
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
      const res = await post<{ documentId: number }>('/api/documents/merge', { ids, title: title.trim() || undefined, deleteOriginals });
      toast.success('Merged into a new document');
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
      title={`Merge ${ids.length} documents`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void merge()}>
            Merge
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Title" hint="Empty: the title of the first document.">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={deleteOriginals} onChange={(e) => setDeleteOriginals(e.target.checked)} />
          Move the merged documents to the trash afterwards
        </label>
        <p className="text-xs text-muted">The pages follow the order of the list. The new document gets the metadata of the first and the tags of all; all must be PDFs of the same library.</p>
      </div>
    </Modal>
  );
}
