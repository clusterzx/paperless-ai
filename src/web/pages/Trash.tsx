import { useState } from 'react';
import { RotateCcw, Trash2 } from 'lucide-react';
import type { DocumentRow } from '@shared/api';
import { Page } from '../components/Layout';
import { Alert, Button, EmptyState, PageHeader, Skeleton, useConfirm, useToast } from '../components/ui';
import { DocumentThumb } from '../components/documents';
import { errorMessage, get, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, timeAgo } from '../lib/format';
import { t } from '../lib/i18n';
import { useMetadata } from '../lib/metadata';

type TrashRow = DocumentRow & { deletedAt: number; deletedBy: string | null; purgeAt: number | null };

/** Large trashes go to the server in parts. */
function chunks(ids: number[], size = 1000): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export default function TrashPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const meta = useMetadata();
  const trash = useAsync((signal) => get<TrashRow[]>('/api/trash', signal), []);
  // The list shows the most recently deleted; "all" means every document in the trash (#1098).
  const everything = useAsync((signal) => get<{ ids: number[] }>('/api/trash/ids', signal), []);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const rows = trash.data ?? [];
  const total = everything.data?.ids.length ?? rows.length;
  const ids = selected.size ? [...selected] : (everything.data?.ids ?? rows.map((r) => r.id));
  const reload = () => Promise.all([trash.reload(), everything.reload()]);

  const restore = async (list: number[]) => {
    setBusy(true);
    try {
      for (const part of chunks(list)) await post('/api/documents/bulk', { ids: part, action: 'restore' });
      toast.success(t('{n} document(s) restored', { n: list.length }));
      setSelected(new Set());
      await reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const purge = async (list: number[]) => {
    if (
      !(await confirm({
        title: t('Delete {n} document(s) for good?', { n: list.length }),
        message: t('The files and everything recorded about them are removed. This cannot be undone.'),
        confirmLabel: t('Delete for good'),
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      let purged = 0;
      const failed: { error: string }[] = [];
      for (const part of chunks(list)) {
        const res = await post<{ purged: number; failed: { error: string }[] }>('/api/trash/purge', { ids: part });
        purged += res.purged;
        failed.push(...res.failed);
      }
      if (failed.length) toast.error(failed[0].error);
      if (purged) toast.success(t('{n} document(s) deleted for good', { n: purged }));
      setSelected(new Set());
      await reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title={t('Trash')}
        description={t('Deleted documents stay here for a while – the library decides how long – and can be restored.')}
        actions={
          rows.length > 0 && (
            <>
              <Button icon={<RotateCcw className="size-4" />} disabled={busy} onClick={() => restore(ids)}>
                {selected.size ? t('Restore {n}', { n: selected.size }) : t('Restore all')}
              </Button>
              <Button variant="destructive" icon={<Trash2 className="size-4" />} disabled={busy} onClick={() => purge(ids)}>
                {selected.size ? t('Delete {n} for good', { n: selected.size }) : t('Delete all for good')}
              </Button>
            </>
          )
        }
      />
      {trash.error && <Alert tone="danger">{trash.error}</Alert>}
      {total > rows.length && (
        <p className="mb-3 text-sm text-muted">
          {t('Showing the {shown} most recently deleted of {total} documents; "all" means all of them.', { shown: rows.length, total })}
        </p>
      )}
      {!trash.data ? (
        <Skeleton className="h-48 rounded-2xl" />
      ) : rows.length === 0 ? (
        <EmptyState icon={<Trash2 className="size-6" />} title={t('The trash is empty')} />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
          {rows.map((r) => (
            <li key={r.id} className="flex items-center gap-3 px-4 py-3">
              <input
                type="checkbox"
                aria-label={t('Select {title}', { title: r.title })}
                checked={selected.has(r.id)}
                onChange={(e) =>
                  setSelected((s) => {
                    const n = new Set(s);
                    if (e.target.checked) n.add(r.id);
                    else n.delete(r.id);
                    return n;
                  })
                }
              />
              <DocumentThumb id={r.id} className="h-12 w-9 shrink-0 rounded border border-border" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{r.title}</div>
                <div className="text-xs text-muted">
                  {formatDate(r.created)}
                  {r.correspondent ? ` · ${meta.correspondentName(r.correspondent)}` : ''} ·{' '}
                  {r.deletedBy
                    ? t('deleted {when} by {user}', { when: timeAgo(r.deletedAt), user: r.deletedBy })
                    : t('deleted {when}', { when: timeAgo(r.deletedAt) })}
                  {r.purgeAt ? ` · ${t('gone for good {date}', { date: formatDate(r.purgeAt) })}` : ''}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="size-3.5" />}
                disabled={busy}
                onClick={() => restore([r.id])}
              >
                {t('Restore')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
