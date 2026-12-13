/**
 * Confirm the sign-in of an app with single sign-on (#1117): shown in the system browser after the
 * provider, before the browser goes back to the app with a one-time code. Only someone who just
 * started the sign-in in the app should continue: a link sent by someone else ends here.
 */
import { useState } from 'react';
import { Smartphone } from 'lucide-react';
import type { AppSignInInfo } from '@shared/api';
import { Alert, Button, Skeleton } from '../components/ui';
import { errorMessage, get, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { t, tr } from '../lib/i18n';
import { AuthShell } from './Login';

export default function AppSignInPage() {
  const info = useAsync((signal) => get<AppSignInInfo>('/api/auth/oidc/app', signal), []);
  const [busy, setBusy] = useState<'approve' | 'cancel' | null>(null);
  const [left, setLeft] = useState<'approved' | 'cancelled' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const decide = async (approve: boolean) => {
    setBusy(approve ? 'approve' : 'cancel');
    setError(null);
    try {
      const res = await post<{ redirect: string }>('/api/auth/oidc/app', { approve });
      setLeft(approve ? 'approved' : 'cancelled');
      window.location.href = res.redirect;
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const s = info.data;
  return (
    <AuthShell title={t('Sign in the app?')}>
      {info.loading && !s ? (
        <Skeleton className="h-40 rounded-xl" />
      ) : !s ? (
        <Alert tone="warn" title={t('This sign-in is no longer valid')}>
          {t('It has expired or was already used. Start the sign-in again in the app.')}
        </Alert>
      ) : left ? (
        <Alert tone={left === 'approved' ? 'accent' : 'info'}>
          {left === 'approved' ? t('Back to the app… You can close this page.') : t('Cancelled. You can close this page.')}
        </Alert>
      ) : (
        <div className="space-y-5">
          <div className="flex gap-3 rounded-xl border border-border bg-surface p-4 text-sm">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
              <Smartphone className="size-5" />
            </span>
            <div className="min-w-0 space-y-1">
              <p className="font-medium text-fg">{s.deviceName}</p>
              <p className="text-muted">
                {tr('Signs in as {user} and gets a personal API key, which you can revoke under Settings → API keys.', {
                  user: <b className="text-fg">{s.displayName || s.username}</b>,
                })}
              </p>
              <p className="text-xs break-all text-faint">{t('Returns to {target}', { target: s.target })}</p>
            </div>
          </div>
          <Alert tone="warn">{t('Only continue if you have just started this sign-in in the app yourself.')}</Alert>
          {error && <Alert tone="danger">{error}</Alert>}
          <div className="flex gap-3">
            <Button variant="primary" className="flex-1" loading={busy === 'approve'} disabled={busy !== null} onClick={() => void decide(true)}>
              {t('Sign in the app')}
            </Button>
            <Button loading={busy === 'cancel'} disabled={busy !== null} onClick={() => void decide(false)}>
              {t('Cancel')}
            </Button>
          </div>
        </div>
      )}
    </AuthShell>
  );
}
