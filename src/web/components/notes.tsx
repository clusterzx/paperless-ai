/** Notes on a document (built-in archive): who wrote what, when; editors add, authors and owners delete. */
import { useState } from 'react';
import { StickyNote, Trash2 } from 'lucide-react';
import type { DocumentNote } from '@shared/api';
import { Alert, Avatar, Button, EmptyState, IconButton, Skeleton, Textarea, useConfirm, useToast } from './ui';
import { del, errorMessage, get, post } from '../lib/api';
import { useAsync, useUnsavedChanges } from '../lib/hooks';
import { formatDate, timeAgo } from '../lib/format';
import { t } from '../lib/i18n';

export function NotesPanel({
  docId,
  canEdit,
  revision,
  onChanged,
}: {
  docId: number;
  canEdit: boolean;
  revision?: string;
  onChanged: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const notes = useAsync((signal) => get<DocumentNote[]>(`/api/documents/${docId}/notes`, signal), [docId, revision]);
  const [text, setText] = useState('');
  useUnsavedChanges(Boolean(text.trim()));
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try {
      notes.setData(await post<DocumentNote[]>(`/api/documents/${docId}/notes`, { text }));
      setText('');
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (n: DocumentNote) => {
    if (
      !(await confirm({ title: t('Delete this note?'), message: n.text.slice(0, 200), confirmLabel: t('Delete'), danger: true }))
    )
      return;
    try {
      await del(`/api/documents/${docId}/notes/${n.id}`);
      await notes.reload();
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  if (notes.error) return <Alert tone="danger">{notes.error}</Alert>;
  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="space-y-2">
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('A note on this document – e.g. paid on 2 April by transfer')}
            aria-label={t('New note')}
            rows={3}
          />
          <div className="flex justify-end">
            <Button
              variant="primary"
              size="sm"
              icon={<StickyNote className="size-3.5" />}
              loading={busy}
              disabled={!text.trim()}
              onClick={() => void add()}
            >
              {t('Add note')}
            </Button>
          </div>
        </div>
      )}
      {!notes.data ? (
        <Skeleton className="h-24" />
      ) : notes.data.length === 0 ? (
        <EmptyState icon={<StickyNote className="size-6" />} title={t('No notes yet')}>
          {t('Notes are searchable and shown in the apps.')}
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {[...notes.data].reverse().map((n) => (
            <li key={n.id} className="flex gap-3 rounded-xl border border-border bg-surface p-3">
              <Avatar name={n.author} className="size-7 text-[11px]" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-xs text-muted">
                  <span className="font-medium text-fg">{n.author}</span>
                  <span title={formatDate(n.createdAt, true)}>{timeAgo(n.createdAt)}</span>
                </div>
                <p className="mt-1 text-sm whitespace-pre-wrap">{n.text}</p>
              </div>
              {n.canDelete && (
                <IconButton danger label={t('Delete note')} onClick={() => void remove(n)}>
                  <Trash2 className="size-4" />
                </IconButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
