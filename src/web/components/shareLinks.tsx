/**
 * Share links of a document (built-in archive): a secret, public address for people without an
 * account – ending after a time or valid until revoked. The modal of a document, and the parts the
 * overview of all links (pages/ShareLinks.tsx) shares with it.
 */
import { useState } from 'react';
import { Copy, Link2, Trash2 } from 'lucide-react';
import type { DocumentDetail, ShareLinkInfo } from '@shared/api';
import { Badge, Button, EmptyState, Field, IconButton, Modal, Select, Skeleton, Alert, useConfirm, useToast } from './ui';
import { del, errorMessage, get, post } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { useAsync } from '../lib/hooks';
import { formatDate } from '../lib/format';
import { t } from '../lib/i18n';

const LIFETIMES = [
  { value: '1', label: t('1 day') },
  { value: '7', label: t('7 days') },
  { value: '30', label: t('30 days') },
  { value: '365', label: t('1 year') },
  { value: '', label: t('Until revoked') },
];

/** Copy a link, and revoke one after asking (true once it is revoked). */
export function useShareLinkActions() {
  const toast = useToast();
  const confirm = useConfirm();
  const copy = (url: string) =>
    copyText(url).then(
      () => toast.success(t('Link copied')),
      () => toast.error(t('Copying failed – select the link and copy it by hand')),
    );
  const revoke = async (l: ShareLinkInfo): Promise<boolean> => {
    if (
      !(await confirm({
        title: t('Revoke this link?'),
        message: t('Whoever has it can no longer open the document.'),
        confirmLabel: t('Revoke'),
        danger: true,
      }))
    )
      return false;
    try {
      await del(`/api/share-links/${l.id}`);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    }
  };
  return { copy, revoke };
}

/** Until when a link works, which file it serves, how often it was opened and by whom it was made. */
export function ShareLinkMeta({ link: l }: { link: ShareLinkInfo }) {
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
      {l.expired ? (
        <Badge tone="danger">{t('ended')}</Badge>
      ) : l.expiresAt ? (
        <span>{t('until {date}', { date: formatDate(l.expiresAt, true) })}</span>
      ) : (
        <span>{t('until revoked')}</span>
      )}
      {l.fileVersion === 'original' && <span>· {t('original file')}</span>}
      <span>
        ·{' '}
        {l.lastAccessAt
          ? t('opened {n}×, last {date}', { n: l.downloads, date: formatDate(l.lastAccessAt, true) })
          : t('opened {n}×', { n: l.downloads })}
      </span>
      {l.createdBy && <span>· {t('by {name}', { name: l.createdBy })}</span>}
    </div>
  );
}

export function ShareModal({ doc, onClose }: { doc: DocumentDetail; onClose: () => void }) {
  const toast = useToast();
  const { copy, revoke } = useShareLinkActions();
  const links = useAsync((signal) => get<ShareLinkInfo[]>(`/api/documents/${doc.id}/share-links`, signal), [doc.id]);
  const [days, setDays] = useState('7');
  const [fileVersion, setFileVersion] = useState<'archive' | 'original'>('archive');
  const [busy, setBusy] = useState(false);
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
  return (
    <Modal open onClose={onClose} size="lg" title={t('Share')}>
      <div className="space-y-5">
        <p className="text-sm text-muted">
          {t('Anyone with the link can open this document – without an account. Revoke it when it is no longer needed.')}
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t('Valid for')} className="min-w-36">
            <Select value={days} onChange={(e) => setDays(e.target.value)}>
              {LIFETIMES.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          {doc.has_archive && (
            <Field label={t('File')} className="min-w-48">
              <Select value={fileVersion} onChange={(e) => setFileVersion(e.target.value as 'archive' | 'original')}>
                <option value="archive">{t('PDF (as shown here)')}</option>
                <option value="original">{t('Original file')}</option>
              </Select>
            </Field>
          )}
          <Button variant="primary" icon={<Link2 className="size-4" />} loading={busy} onClick={() => void create()}>
            {t('Create link')}
          </Button>
        </div>
        {links.error ? (
          <Alert tone="danger">{links.error}</Alert>
        ) : !links.data ? (
          <Skeleton className="h-20" />
        ) : links.data.length === 0 ? (
          <EmptyState icon={<Link2 className="size-6" />} title={t('Not shared')} />
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border" aria-label={t('Share links')}>
            {links.data.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <input
                    readOnly
                    value={l.url}
                    aria-label={t('Link')}
                    onFocus={(e) => e.target.select()}
                    className="w-full truncate bg-transparent font-mono text-xs text-fg outline-none"
                  />
                  <ShareLinkMeta link={l} />
                </div>
                <IconButton label={t('Copy link')} onClick={() => void copy(l.url)} disabled={l.expired}>
                  <Copy className="size-4" />
                </IconButton>
                <IconButton
                  danger
                  label={t('Revoke link')}
                  onClick={async () => {
                    if (await revoke(l)) links.setData((d) => (d ?? []).filter((x) => x.id !== l.id));
                  }}
                >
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
