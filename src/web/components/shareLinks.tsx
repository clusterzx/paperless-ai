/**
 * Share links of a document (built-in archive): a secret, public address for people without an
 * account – ending after a time or valid until revoked.
 */
import { useState } from 'react';
import { Copy, Link2, Trash2 } from 'lucide-react';
import type { DocumentDetail, ShareLinkInfo } from '@shared/api';
import { Badge, Button, EmptyState, Field, IconButton, Modal, Select, Skeleton, Alert, useConfirm, useToast } from './ui';
import { del, errorMessage, get, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate } from '../lib/format';

const LIFETIMES = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '365', label: '1 year' },
  { value: '', label: 'Until revoked' },
];

export function ShareModal({ doc, onClose }: { doc: DocumentDetail; onClose: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const links = useAsync((signal) => get<ShareLinkInfo[]>(`/api/documents/${doc.id}/share-links`, signal), [doc.id]);
  const [days, setDays] = useState('7');
  const [fileVersion, setFileVersion] = useState<'archive' | 'original'>('archive');
  const [busy, setBusy] = useState(false);
  const copy = (url: string) =>
    navigator.clipboard.writeText(url).then(
      () => toast.success('Link copied'),
      () => toast.error('Copying failed – select the link and copy it by hand'),
    );
  const create = async () => {
    setBusy(true);
    try {
      const link = await post<ShareLinkInfo>(`/api/documents/${doc.id}/share-links`, {
        expiresInDays: days ? Number(days) : undefined,
        fileVersion,
      });
      links.setData([link, ...(links.data ?? [])]);
      void copy(link.url);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (l: ShareLinkInfo) => {
    if (
      !(await confirm({
        title: 'Revoke this link?',
        message: 'Whoever has it can no longer open the document.',
        confirmLabel: 'Revoke',
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/share-links/${l.id}`);
      links.setData((links.data ?? []).filter((x) => x.id !== l.id));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Modal open onClose={onClose} size="lg" title="Share">
      <div className="space-y-5">
        <p className="text-sm text-muted">
          Anyone with the link can open this document – without an account. Revoke it when it is no longer needed.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Valid for" className="min-w-36">
            <Select value={days} onChange={(e) => setDays(e.target.value)}>
              {LIFETIMES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          {doc.has_archive && (
            <Field label="File" className="min-w-48">
              <Select value={fileVersion} onChange={(e) => setFileVersion(e.target.value as 'archive' | 'original')}>
                <option value="archive">PDF (as shown here)</option>
                <option value="original">Original file</option>
              </Select>
            </Field>
          )}
          <Button variant="primary" icon={<Link2 className="size-4" />} loading={busy} onClick={() => void create()}>
            Create link
          </Button>
        </div>
        {links.error ? (
          <Alert tone="danger">{links.error}</Alert>
        ) : !links.data ? (
          <Skeleton className="h-20" />
        ) : links.data.length === 0 ? (
          <EmptyState icon={<Link2 className="size-6" />} title="Not shared" />
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border" aria-label="Share links">
            {links.data.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <input
                    readOnly
                    value={l.url}
                    aria-label="Link"
                    onFocus={(e) => e.target.select()}
                    className="w-full truncate bg-transparent font-mono text-xs text-fg outline-none"
                  />
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    {l.expired ? (
                      <Badge tone="danger">ended</Badge>
                    ) : l.expiresAt ? (
                      <span>until {formatDate(l.expiresAt, true)}</span>
                    ) : (
                      <span>until revoked</span>
                    )}
                    {l.fileVersion === 'original' && <span>· original file</span>}
                    <span>
                      · opened {l.downloads}×{l.lastAccessAt ? `, last ${formatDate(l.lastAccessAt, true)}` : ''}
                    </span>
                    {l.createdBy && <span>· by {l.createdBy}</span>}
                  </div>
                </div>
                <IconButton label="Copy link" onClick={() => void copy(l.url)} disabled={l.expired}>
                  <Copy className="size-4" />
                </IconButton>
                <IconButton label="Revoke link" onClick={() => void revoke(l)}>
                  <Trash2 className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
