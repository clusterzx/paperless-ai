/**
 * Settings → Archive → E-mail sign-in: the app registrations at Microsoft and Google that let
 * e-mail accounts sign in with OAuth (Outlook.com and Microsoft 365 take no passwords over IMAP).
 */
import { KeyRound } from 'lucide-react';
import type { MailOAuthInfo } from '@shared/api';
import { Card, Field, HelpTip, Input } from './ui';
import { SecretInput, type Config, type Locked } from './settingsForms';
import { get } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { t } from '../lib/i18n';

export function MailOAuthCard({
  draft,
  set,
  locked,
}: {
  draft: Config;
  set: (path: string, value: unknown) => void;
  locked: Locked;
}) {
  const o = draft.archive.builtin.mailOAuth;
  const info = useAsync((signal) => get<MailOAuthInfo>('/api/intake/mail/oauth', signal), []);
  const configured = draft.auth.publicUrl?.replace(/\/+$/, '');
  const redirectUri = configured
    ? `${configured}/api/intake/mail/oauth/callback`
    : (info.data?.redirectUri ?? `${window.location.origin}/api/intake/mail/oauth/callback`);
  const path = (p: string) => `archive.builtin.mailOAuth.${p}`;
  const field = (p: string, label: string, hint?: string, placeholder?: string) => (
    <Field label={label} hint={hint} locked={locked[path(p)]}>
      <Input
        value={String(p.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown>)[k], o) ?? '')}
        onChange={(e) => set(path(p), e.target.value)}
        placeholder={placeholder}
        disabled={Boolean(locked[path(p)])}
      />
    </Field>
  );
  return (
    <Card
      title={t('E-mail sign-in (OAuth)')}
      icon={<KeyRound className="size-4" />}
      description={t(
        'Outlook.com and Microsoft 365 take no passwords over IMAP, Gmail only app passwords. With an app registered here, e-mail accounts sign in with Microsoft or Google instead (Libraries → E-mail).',
      )}
    >
      <div className="space-y-5">
        <div className="rounded-xl border border-border bg-surface-2 p-3 text-sm">
          <div className="flex items-center gap-1.5 text-xs text-muted">
            {t('Redirect URI to register at Microsoft and Google')}
            <HelpTip>
              {t(
                'Google accepts it only with https:// (or http://localhost). Behind a reverse proxy, set the public address of Paperless-AI under Settings → Sign-in (single sign-on) first.',
              )}
            </HelpTip>
          </div>
          <code className="mt-1 block font-mono text-[13px] break-all" aria-label={t('E-mail redirect URI')}>
            {redirectUri}
          </code>
        </div>

        <section className="space-y-3" aria-label="Microsoft">
          <h4 className="flex items-center gap-1.5 text-sm font-semibold">
            Microsoft (Outlook.com, Microsoft 365)
            <HelpTip>
              {t(
                'Microsoft Entra admin center → App registrations → New registration: account types “any organizational directory and personal Microsoft accounts” (or only yours), platform “Web” with the redirect URI above. Then Certificates & secrets → New client secret, and API permissions → Add → APIs my organization uses → “Office 365 Exchange Online” → Delegated → IMAP.AccessAsUser.All (plus offline_access, openid, email from Microsoft Graph).',
              )}
            </HelpTip>
          </h4>
          <div className="grid gap-4 sm:grid-cols-3">
            {field('microsoft.clientId', t('Application (client) ID'))}
            <Field label={t('Client secret')} locked={locked[path('microsoft.clientSecret')]}>
              <SecretInput
                value={o.microsoft.clientSecret}
                onChange={(v) => set(path('microsoft.clientSecret'), v)}
                disabled={Boolean(locked[path('microsoft.clientSecret')])}
              />
            </Field>
            {field(
              'microsoft.tenant',
              t('Tenant'),
              t('“common” for any account, “consumers” for Outlook.com only, or your directory (tenant) ID.'),
              'common',
            )}
          </div>
        </section>

        <section className="space-y-3" aria-label="Google">
          <h4 className="flex items-center gap-1.5 text-sm font-semibold">
            Google (Gmail, Google Workspace)
            <HelpTip>
              {t(
                'Google Cloud console → APIs & Services → OAuth consent screen (add the scope https://mail.google.com/ and, while the app is in testing, your accounts as test users) → Credentials → Create credentials → OAuth client ID, type “Web application”, with the redirect URI above.',
              )}
            </HelpTip>
          </h4>
          <div className="grid gap-4 sm:grid-cols-2">
            {field('google.clientId', t('Client ID'))}
            <Field label={t('Client secret')} locked={locked[path('google.clientSecret')]}>
              <SecretInput
                value={o.google.clientSecret}
                onChange={(v) => set(path('google.clientSecret'), v)}
                disabled={Boolean(locked[path('google.clientSecret')])}
              />
            </Field>
          </div>
        </section>
      </div>
    </Card>
  );
}
