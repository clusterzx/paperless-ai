/**
 * All share links (built-in archive): which documents anyone with the link can open, in the
 * libraries the user may change, to copy a link again or revoke the ones no longer needed.
 */
import { useRef, useState } from 'react';
import { Link } from 'wouter';
import { Copy, Link2, Trash2 } from 'lucide-react';
import type { ShareLinkListResponse } from '@shared/api';
import { Page } from '../components/Layout';
import { Alert, Button, EmptyState, IconButton, PageHeader, Select, Skeleton, useToast } from '../components/ui';
import { ShareLinkMeta, useShareLinkActions } from '../components/shareLinks';
import { errorMessage, get } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { t } from '../lib/i18n';
import { useSession } from '../lib/session';

type Status = 'active' | 'ended' | 'all';

const EXPIRED: Record<Status, string> = { active: '&expired=false', ended: '&expired=true', all: '' };

export default function ShareLinksPage() {
  const toast = useToast();
  const { session } = useSession();
  const { copy, revoke } = useShareLinkActions();
  const [status, setStatus] = useState<Status>('active');
  // The filter a "Load more" was started for: its answer is dropped when the filter changed meanwhile.
  const current = useRef(status);
  current.current = status;
  const [loadingMore, setLoadingMore] = useState(false);
  const url = (cursor?: string) => `/api/share-links?limit=50${EXPIRED[status]}${cursor ? `&cursor=${cursor}` : ''}`;
  const links = useAsync((signal) => get<ShareLinkListResponse>(url(), signal), [status]);
  const data = links.data;

  const loadMore = async () => {
    if (!data?.nextCursor) return;
    const forStatus = status;
    setLoadingMore(true);
    try {
      const next = await get<ShareLinkListResponse>(url(data.nextCursor));
      if (current.current !== forStatus) return;
      links.setData((d) => d && { count: next.count, results: [...d.results, ...next.results], nextCursor: next.nextCursor });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <Page>
      <PageHeader
        title={t('Share links')}
        description={t(
          'Documents anyone with the link can open, without an account, in the libraries you can change. Revoke links that are no longer needed.',
        )}
        actions={
          <Select aria-label={t('Show')} value={status} onChange={(e) => setStatus(e.target.value as Status)} className="w-40">
            <option value="active">{t('Active')}</option>
            <option value="ended">{t('Ended')}</option>
            <option value="all">{t('All')}</option>
          </Select>
        }
      />
      {session?.archive?.shareLinks === false && (
        <Alert tone="warn" className="mb-4">
          {t('Share links are switched off (Settings → Archive & connection): none of these links opens until they are switched on again.')}
        </Alert>
      )}
      {links.error && <Alert tone="danger">{links.error}</Alert>}
      {!data ? (
        <Skeleton className="h-48 rounded-2xl" />
      ) : data.results.length === 0 ? (
        <EmptyState icon={<Link2 className="size-6" />} title={t('No share links')} />
      ) : (
        <>
          <p className="mb-2 text-sm text-muted">{t('{n} link(s)', { n: data.count })}</p>
          <ul
            className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card"
            aria-label={t('Share links')}
          >
            {data.results.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <Link href={`/documents/${l.documentId}`} className="block truncate font-medium hover:underline">
                    {l.documentTitle || t('Document {id}', { id: l.documentId })}
                  </Link>
                  <input
                    readOnly
                    value={l.url}
                    aria-label={t('Link')}
                    onFocus={(e) => e.target.select()}
                    className="w-full truncate bg-transparent font-mono text-xs text-muted outline-none"
                  />
                  <ShareLinkMeta link={l} />
                </div>
                <IconButton label={t('Copy link')} onClick={() => void copy(l.url)} disabled={l.expired}>
                  <Copy className="size-4" />
                </IconButton>
                <IconButton
                  label={t('Revoke link')}
                  onClick={async () => {
                    if (!(await revoke(l))) return;
                    links.setData((d) => d && { ...d, count: d.count - 1, results: d.results.filter((x) => x.id !== l.id) });
                  }}
                >
                  <Trash2 className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
          {data.nextCursor && (
            <div className="mt-4 flex justify-center">
              <Button loading={loadingMore} onClick={() => void loadMore()}>
                {t('Load more')}
              </Button>
            </div>
          )}
        </>
      )}
    </Page>
  );
}
