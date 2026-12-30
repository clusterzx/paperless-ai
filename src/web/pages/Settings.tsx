import { useEffect, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import {
  ArrowRightLeft,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  RefreshCw,
  Save,
  UserCog,
  Inbox as InboxIcon,
  Image as ImageIcon,
  Workflow,
} from 'lucide-react';
import PromptsPage from './Prompts';
import { MERGED_TABS, settingsTabs, TAB_IDS, type TabId } from '../lib/settingsTabs';
import { Diagnostics, LiveLogs } from './Logs';
import { ApiKeysCard, AuditLogCard, UsersTab } from '../components/accessAdmin';
import { ArchiveSection, NotificationsSection, WorkflowNetworkCard } from '../components/archiveSettings';
import { WorkflowCredentialsCard } from '../components/workflowCredentials';
import { BackupSection } from '../components/backupSettings';
import { Page } from '../components/Layout';
import { TwoFactorCard } from '../components/twoFactor';
import { SingleSignOnCard } from '../components/singleSignOn';
import { AvatarEditor } from '../components/avatarEditor';
import {
  AiSection,
  ConnectionSection,
  CustomFieldsSection,
  ExternalApiSection,
  FunctionsSection,
  ProcessingSection,
  OcrSection,
  PromptSection,
  RagSection,
  SignInSection,
  type Config,
  type Locked,
} from '../components/settingsForms';
import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  PageHeader,
  Select,
  Skeleton,
  Tabs,
  tabPanelProps,
  useConfirm,
  useToast,
} from '../components/ui';
import type { AccountInfo, LibraryInfo } from '@shared/api';
import { ApiError, errorMessage, get, patch, post, put } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { changedPaths, getIn, setIn, useDraft } from '../lib/draft';
import { useAsync, useUnsavedChanges } from '../lib/hooks';
import { t, tr } from '../lib/i18n';
import { useMetadata } from '../lib/metadata';
import { useSession } from '../lib/session';

interface SettingsResponse {
  config: Config;
  locked: Locked;
  defaults: { systemPrompt: string };
  localEmbeddings: boolean;
  ocr: { available: boolean; cudaAvailable: boolean };
}

/** Tabs members see (everything else is administration). */
const MEMBER_TABS = ['account', 'keys'] as const;

function CopyField({ value, secret }: { value: string; secret?: boolean }) {
  const toast = useToast();
  const [visible, setVisible] = useState(!secret);
  return (
    <div className="flex gap-2">
      <Input
        readOnly
        value={visible ? value : '•'.repeat(Math.min(value.length, 40))}
        className="font-mono text-xs"
        onFocus={(e) => e.target.select()}
      />
      {secret && (
        <Button variant="ghost" onClick={() => setVisible((v) => !v)} aria-label={visible ? t('Hide') : t('Show')}>
          {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </Button>
      )}
      <Button
        icon={<Copy className="size-4" />}
        onClick={async () => {
          try {
            await copyText(value);
            toast.success(t('Copied to clipboard'));
          } catch {
            toast.error(t('Copying failed – select the text and copy it manually'));
          }
        }}
      >
        {t('Copy')}
      </Button>
    </div>
  );
}

function IntegrationsTab({ locked }: { locked: Locked }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get<{ apiKey: string }>('/api/settings/api-key')
      .then((r) => setApiKey(r.apiKey))
      .catch((err) => toast.error(errorMessage(err)));
  }, [toast]);
  const origin = window.location.origin;
  return (
    <div className="space-y-6">
      <Card
        title={t('Global API key')}
        icon={<KeyRound className="size-4" />}
        description={t(
          'The key of earlier versions: full administrator access. Prefer personal keys with limited permissions (Settings → API keys) – this one keeps the browser extension and existing webhooks working.',
        )}
      >
        {apiKey === null ? <Skeleton className="h-9" /> : <CopyField value={apiKey} secret />}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            icon={<RefreshCw className="size-4" />}
            loading={busy}
            disabled={Boolean(locked['security.apiKey'])}
            onClick={async () => {
              if (
                !(await confirm({
                  title: t('Generate a new API key?'),
                  message: t('The current key stops working immediately. Update your webhooks and integrations afterwards.'),
                  confirmLabel: t('Generate'),
                  danger: true,
                }))
              )
                return;
              setBusy(true);
              try {
                setApiKey((await post<{ apiKey: string }>('/api/settings/api-key/regenerate')).apiKey);
                toast.success(t('New API key generated'));
              } catch (err) {
                toast.error(errorMessage(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('Regenerate')}
          </Button>
          <a href="/api-docs" target="_blank" rel="noreferrer" className="text-sm text-accent-text hover:underline">
            {t('API documentation →')}
          </a>
        </div>
      </Card>
      <Card title={t('Process documents instantly with a Paperless workflow')} icon={<Workflow className="size-4" />}>
        <ol className="list-decimal space-y-2 pl-5 text-sm text-muted">
          <li>
            {tr('In Paperless-ngx open {workflows} → {add}, trigger {trigger}.', {
              workflows: <b className="text-fg">Workflows</b>,
              add: <b className="text-fg">Add workflow</b>,
              trigger: <b className="text-fg">Document Added</b>,
            })}
          </li>
          <li>{tr('Add the action {webhook} with this URL:', { webhook: <b className="text-fg">Webhook</b> })}</li>
        </ol>
        <div className="my-3">
          <CopyField value={`${origin}/api/webhook/document`} />
        </div>
        <ol start={3} className="list-decimal space-y-2 pl-5 text-sm text-muted">
          <li>
            {tr(
              'Enable {option} and add the parameter {param} = {value} – or send JSON {json}. Older Paperless-ngx versions write the placeholder with single braces: {old}.',
              {
                option: <b className="text-fg">Use parameters for webhook body</b>,
                param: <code className="kbd">url</code>,
                value: <code className="kbd">{'{{ doc_url }}'}</code>,
                json: <code className="kbd">{'{"url": "{{ doc_url }}"}'}</code>,
                old: <code className="kbd">{'{doc_url}'}</code>,
              },
            )}
          </li>
          <li>{tr('Add the header {header} with the API key above.', { header: <code className="kbd">x-api-key</code> })}</li>
        </ol>
        <p className="mt-3 text-xs text-muted">
          {tr(
            'Optional body fields: {prompt} (custom prompt for this document) and {force} (process even if already processed).',
            {
              prompt: <code className="kbd">prompt</code>,
              force: <code className="kbd">force</code>,
            },
          )}
        </p>
      </Card>
    </div>
  );
}

function PasswordCard() {
  const toast = useToast();
  const { session, refresh } = useSession();
  const [username, setUsername] = useState(session?.user?.username ?? '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setError(null);
    if (next && next !== confirmPw) return setError(t('The new passwords do not match'));
    setBusy(true);
    try {
      await post('/api/account/password', {
        currentPassword: current,
        newPassword: next,
        username: username.trim() || undefined,
      });
      toast.success(t('Account updated'));
      setCurrent('');
      setNext('');
      setConfirmPw('');
      await refresh();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('Your account')} icon={<UserCog className="size-4" />} className="max-w-xl">
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={t('Username')}>
          <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
        </Field>
        <Field
          label={t('New password')}
          hint={t('Leave empty to keep the current password. Changing it signs out all other sessions.')}
        >
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        </Field>
        {next && (
          <Field label={t('Confirm new password')}>
            <Input type="password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} autoComplete="new-password" />
          </Field>
        )}
        <Field label={t('Current password')} hint={t('Required to confirm the change.')}>
          <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
        </Field>
        <Button variant="primary" loading={busy} disabled={!current} onClick={submit}>
          {t('Update account')}
        </Button>
      </div>
    </Card>
  );
}

/** Built-in archive: where the user's uploads go without a chosen library (share, WebDAV, apps, API). */
function UploadsCard({ account, onChange }: { account: AccountInfo; onChange: () => void }) {
  const toast = useToast();
  const libraries = useAsync((signal) => get<LibraryInfo[]>('/api/libraries', signal), []);
  const writable = (libraries.data ?? []).filter((l) => l.role === 'owner' || l.role === 'editor').sort((a, b) => a.id - b.id);
  const [busy, setBusy] = useState(false);
  const save = async (value: string) => {
    setBusy(true);
    try {
      await patch('/api/account/profile', { defaultLibraryId: value ? Number(value) : null });
      toast.success(t('Default library saved'));
      onChange();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  if (libraries.data && writable.length < 2) return null;
  return (
    <Card title={t('Uploads')} icon={<InboxIcon className="size-4" />} className="max-w-xl">
      <Field
        label={t('Default library')}
        hint={t(
          'Where your documents go when no library is chosen: sharing from the phone, the WebDAV inbox root, scanner apps and API uploads without a library. An API key limited to libraries uses its own.',
        )}
      >
        <Select
          value={account.defaultLibraryId ?? ''}
          disabled={busy || !libraries.data}
          onChange={(e) => void save(e.target.value)}
        >
          <option value="">
            {writable[0]
              ? t('The oldest one I can add to ({name})', { name: writable[0].name })
              : t('The oldest one I can add to')}
          </option>
          {writable.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </Select>
      </Field>
    </Card>
  );
}

/** The own profile: picture, the name shown instead of the user name, the e-mail address for notifications. */
function ProfileCard({ user, onChange }: { user: NonNullable<AccountInfo['user']>; onChange: () => void }) {
  const toast = useToast();
  const [displayName, setDisplayName] = useState(user.displayName ?? '');
  const [email, setEmail] = useState(user.email ?? '');
  const [busy, setBusy] = useState(false);
  const changed = displayName.trim() !== (user.displayName ?? '') || email.trim() !== (user.email ?? '');
  const save = async () => {
    setBusy(true);
    try {
      await patch('/api/account/profile', { displayName: displayName.trim() || null, email: email.trim() || null });
      toast.success(t('Profile saved'));
      onChange();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('Profile')} icon={<ImageIcon className="size-4" />} className="max-w-xl">
      <AvatarEditor
        name={displayName.trim() || user.username}
        url={user.avatarUrl}
        endpoint="/api/account/avatar"
        onChange={onChange}
      />
      <p className="mt-3 text-xs text-muted">
        {t('PNG, JPEG or WebP up to 2 MB. Everyone signed in to Paperless-AI can see it.')}
      </p>
      <form
        className="mt-5 space-y-4 border-t border-border pt-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field
          label={t('Display name')}
          hint={t('Shown instead of your user name ({name}) in the greeting, the menu, notes and lists.', {
            name: user.username,
          })}
        >
          <Input
            value={displayName}
            maxLength={200}
            autoComplete="name"
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={user.username}
          />
        </Field>
        <Field label={t('E-mail')} hint={t('For notifications from workflows.')}>
          <Input type="email" value={email} maxLength={200} autoComplete="email" onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" icon={<Save className="size-4" />} loading={busy} disabled={!changed}>
            {t('Save profile')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Settings → Account: password, single sign-on, two-factor authentication. */
function AccountTab() {
  const toast = useToast();
  const search = useSearch();
  const [, navigate] = useLocation();
  const account = useAsync((signal) => get<AccountInfo>('/api/account', signal), []);
  const { session, refresh } = useSession();
  // Back from linking at the provider: ?sso=linked or ?sso_error=…
  const [ssoError] = useState(() => new URLSearchParams(search).get('sso_error'));
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.get('sso') === 'linked') toast.success(t('Your account is now linked with single sign-on'));
    if (params.has('sso') || params.has('sso_error')) navigate('/settings?tab=account', { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (account.error) return <Alert tone="danger">{account.error}</Alert>;
  const a = account.data;
  if (!a) return <Skeleton className="h-64 max-w-xl rounded-xl" />;
  return (
    <div className="space-y-6">
      {a.user && (
        <ProfileCard
          user={a.user}
          onChange={() => {
            void account.reload();
            void refresh();
          }}
        />
      )}
      {a.hasPassword ? (
        <PasswordCard />
      ) : (
        <Card title={t('Your account')} icon={<UserCog className="size-4" />} className="max-w-xl">
          <p className="text-sm">{tr('Signed in as {name}.', { name: <strong>{a.user?.username}</strong> })}</p>
          <p className="mt-1 text-sm text-muted">
            {t(
              'This account was created by single sign-on – it has no password; the provider takes care of it (including multi-factor authentication).',
            )}
          </p>
        </Card>
      )}
      {session?.archive?.capabilities.libraries && <UploadsCard account={a} onChange={() => void account.reload()} />}
      {(a.sso.available || a.sso.linked || ssoError) && (
        <SingleSignOnCard account={a} error={ssoError} onChange={() => void account.reload()} />
      )}
      {a.hasPassword && <TwoFactorCard />}
    </div>
  );
}

/** Settings of members: their account and their API keys. */
function MemberSettings() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const requested = new URLSearchParams(search).get('tab');
  const tab = MEMBER_TABS.find((id) => id === requested) ?? 'account';
  return (
    <Page>
      <PageHeader title={t('Settings')} />
      <div className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-10">
        <div className="lg:sticky lg:top-6 lg:self-start">
          <Tabs
            id="settings"
            vertical
            value={tab}
            onChange={(id) => navigate(`/settings?tab=${id}`, { replace: true })}
            tabs={[
              { id: 'account', label: t('Account'), icon: <UserCog className="size-4" /> },
              { id: 'keys', label: t('API keys'), icon: <KeyRound className="size-4" /> },
            ]}
          />
        </div>
        <div className="mt-6 min-w-0 pb-24 lg:mt-0" {...tabPanelProps('settings', tab)}>
          {tab === 'account' && <AccountTab />}
          {tab === 'keys' && <ApiKeysCard />}
        </div>
      </div>
    </Page>
  );
}

export default function SettingsPage() {
  const { session } = useSession();
  return session?.user?.role === 'admin' ? <AdminSettings /> : <MemberSettings />;
}

/** The settings each tab shows (by their path): the note on environment variables only where they apply. */
const TAB_PATHS: Partial<Record<TabId, string[]>> = {
  archive: ['archive.', 'paperless.'],
  ai: ['ai.'],
  processing: ['processing.'],
  prompt: ['processing.systemPrompt', 'processing.promptTags', 'processing.usePromptTags', 'processing.promptWizard', 'externalApi.'],
  ocr: ['ocr.'],
  rag: ['rag.'],
  signin: ['auth.'],
  notifications: ['notifications.'],
  backup: ['backup.'],
};

function lockedOnTab(tab: TabId, locked: Record<string, string>): boolean {
  const paths = TAB_PATHS[tab] ?? [];
  return Object.keys(locked).some((p) => paths.some((prefix) => p === prefix || p.startsWith(prefix)));
}

function AdminSettings() {
  const toast = useToast();
  const confirm = useConfirm();
  const { refresh } = useSession();
  const meta = useMetadata();
  const search = useSearch();
  const [, navigate] = useLocation();
  const asked = new URLSearchParams(search).get('tab') ?? '';
  const requested = MERGED_TABS[asked] ?? asked;
  // Unknown tabs (old links, typos) show the first tab instead of an empty page.
  const { session } = useSession();
  const builtin = session?.archive?.mode === 'builtin';
  const tab: TabId = TAB_IDS.find((id) => id === requested) ?? 'archive';
  const [loaded, setLoaded] = useState<SettingsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, set, setDraft] = useDraft<Config | null>(null);
  const [saving, setSaving] = useState(false);
  // Whether the signed-in account is linked with single sign-on (needed to switch off the password login).
  const account = useAsync(
    (signal) => (tab === 'signin' ? get<AccountInfo>('/api/account', signal) : Promise.resolve(null)),
    [tab],
  );

  useEffect(() => {
    get<SettingsResponse>('/api/settings')
      .then((r) => {
        setLoaded(r);
        setDraft(r.config);
      })
      .catch((err) => setLoadError(errorMessage(err)));
  }, [setDraft]);

  const dirty = loaded && draft ? changedPaths(loaded.config, draft).length > 0 : false;

  /**
   * The prompt library and the prompt rules on the prompt tab save at once (#1094): load the settings
   * again and keep the changes not saved yet on top, so that saving them does not bring back the
   * old system prompt or rules.
   */
  const rebase = async () => {
    if (!loaded || !draft) return;
    try {
      const fresh = await get<SettingsResponse>('/api/settings');
      let next = fresh.config;
      for (const p of changedPaths(loaded.config, draft)) next = setIn(next, p, getIn(draft, p));
      setLoaded(fresh);
      setDraft(next);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  useUnsavedChanges(dirty);

  const save = async (force = false) => {
    if (!draft || !loaded) return;
    setSaving(true);
    try {
      const res = await put<{ config: Config; locked: Locked; warnings: string[] }>('/api/settings', { config: draft, force });
      setLoaded({ ...loaded, config: res.config, locked: res.locked });
      setDraft(res.config);
      toast.success(t('Settings saved – changes are active immediately'));
      for (const w of res.warnings) toast.error(w);
      await refresh();
      meta.reload();
    } catch (err) {
      if (err instanceof ApiError && err.body?.canForce && !force) {
        const ok = await confirm({
          title:
            err.body.step === 'paperless'
              ? t('Paperless-ngx connection failed')
              : err.body.step === 'oidc'
                ? t('Sign-in provider not reachable')
                : t('AI connection failed'),
          message: (
            <>
              <span className="block text-danger">{err.message}</span>
              <span className="mt-2 block">{t('Save the settings anyway?')}</span>
            </>
          ),
          confirmLabel: t('Save anyway'),
          danger: true,
        });
        // Awaited, so `finally` below does not reset `saving` while the forced save runs.
        if (ok) return await save(true);
      } else toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (loadError)
    return (
      <Page>
        <Alert tone="danger">{loadError}</Alert>
      </Page>
    );
  if (!loaded || !draft)
    return (
      <Page>
        <Skeleton className="h-96 rounded-xl" />
      </Page>
    );

  const locked = loaded.locked;
  const tagNames = meta.tags.map((tag) => tag.name);
  const tabs = settingsTabs();
  const groups = [...new Set(tabs.map((x) => x.group))];
  const props = { draft, set, locked };
  const formTab = !['integrations', 'users', 'audit', 'keys', 'account', 'logs', 'diagnostics'].includes(tab);
  const wide = tab === 'logs' || tab === 'diagnostics';
  // The playground and the wizard are pages of their own: leave the settings only after confirming.
  const leave = async (href: string) => {
    if (dirty && !(await confirm({ title: t('Discard unsaved changes?'), message: t('Your changes on this page have not been saved yet.'), confirmLabel: t('Discard'), danger: true })))
      return;
    navigate(href);
  };

  return (
    <Page wide={wide}>
      <PageHeader title={t('Settings')} />
      <div className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-10">
        <div className="lg:sticky lg:top-6 lg:self-start">
          {/* Small screens: one grouped list instead of a long row of tabs. */}
          <div className="lg:hidden">
            <Select aria-label={t('Settings section')} value={tab} onChange={(e) => navigate(`/settings?tab=${e.target.value}`, { replace: true })}>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {tabs
                    .filter((x) => x.group === g)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </Select>
          </div>
          <div className="hidden lg:block">
            <Tabs
              id="settings"
              vertical
              value={tab}
              onChange={(id) => navigate(`/settings?tab=${id}`, { replace: true })}
              tabs={tabs}
            />
          </div>
        </div>
        <div className="mt-6 min-w-0 pb-24 lg:mt-0" {...tabPanelProps('settings', tab)}>
          {formTab && lockedOnTab(tab, locked) && (
            <Alert tone="warn" className="mb-6">
              {t('Some settings are defined by environment variables (marked with a lock) and cannot be changed here.')}
            </Alert>
          )}
          {tab === 'archive' && (
            <div className="space-y-6">
              {builtin && <ArchiveSection draft={draft} set={set} locked={locked} dirty={dirty} />}
              <Card title={builtin ? t('Paperless-ngx (import)') : t('Paperless-ngx connection')}>
                <ConnectionSection {...props} apiBase="settings" />
              </Card>
              <Card
                title={builtin ? t('Import from Paperless-ngx') : t('Move to built-in archive')}
                icon={<ArrowRightLeft className="size-4" />}
                description={
                  builtin
                    ? t('Takes documents of a Paperless-ngx into this archive, with new ids.')
                    : t('Moves the documents of Paperless-ngx into the built-in archive, with their ids.')
                }
                actions={
                  <Button size="sm" onClick={() => void leave('/migration')}>
                    {t('Open the assistant')}
                  </Button>
                }
              />
            </div>
          )}
          {tab === 'notifications' && (
            <div className="space-y-6">
              <NotificationsSection draft={draft} set={set} locked={locked} dirty={dirty} />
              <WorkflowNetworkCard draft={draft} set={set} locked={locked} />
              <WorkflowCredentialsCard />
            </div>
          )}
          {tab === 'backup' && <BackupSection draft={draft} set={set} locked={locked} dirty={dirty} />}
          {tab === 'ai' && (
            <Card title={t('AI provider')}>
              <AiSection {...props} apiBase="settings" />
            </Card>
          )}
          {tab === 'processing' && (
            <div className="space-y-6">
              <Card title={t('Automatic processing')}>
                <ProcessingSection {...props} tagSuggestions={tagNames} />
              </Card>
              <Card title={t('What the AI may change')}>
                <FunctionsSection {...props} />
              </Card>
              <Card title={t('Custom fields')}>
                <CustomFieldsSection {...props} />
              </Card>
            </div>
          )}
          {tab === 'prompt' && (
            <div className="space-y-6">
              <Card
                title={t('Prompt')}
                actions={
                  <Button size="sm" icon={<FlaskConical className="size-4" />} onClick={() => void leave('/playground')}>
                    {t('Test in playground')}
                  </Button>
                }
              >
                <PromptSection {...props} defaultPrompt={loaded.defaults.systemPrompt} tagSuggestions={tagNames} />
              </Card>
              <Card title={t('External data')}>
                <ExternalApiSection {...props} />
              </Card>
              <div id="prompt-library">
                <PromptsPage embedded onConfigChanged={() => void rebase()} />
              </div>
            </div>
          )}
          {tab === 'ocr' && (
            <Card title="OCR">
              <OcrSection {...props} available={loaded.ocr.available} cudaAvailable={loaded.ocr.cudaAvailable} />
            </Card>
          )}
          {tab === 'rag' && (
            <Card title={t('Ask your archive (RAG)')}>
              <RagSection {...props} localEmbeddings={loaded.localEmbeddings} />
            </Card>
          )}
          {tab === 'signin' && (
            <Card title={t('Sign-in')}>
              <SignInSection {...props} linked={Boolean(account.data?.sso.linked)} />
            </Card>
          )}
          {tab === 'integrations' && <IntegrationsTab locked={locked} />}
          {tab === 'users' && <UsersTab />}
          {tab === 'logs' && <LiveLogs />}
          {tab === 'diagnostics' && <Diagnostics />}
          {tab === 'audit' && <AuditLogCard />}
          {tab === 'keys' && <ApiKeysCard />}
          {tab === 'account' && <AccountTab />}
        </div>
      </div>

      {formTab && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-5 lg:pl-[var(--sidebar-w,252px)]">
          <div
            // Hidden: invisible + no pointer events, so it does not block clicks on the page below.
            className={`flex w-full max-w-2xl items-center justify-between gap-3 rounded-full border border-border bg-surface/90 py-2 pr-2 pl-5 shadow-pop backdrop-blur-xl transition duration-300 ${dirty ? 'pointer-events-auto translate-y-0 opacity-100' : 'pointer-events-none invisible translate-y-4 opacity-0'}`}
            aria-hidden={!dirty}
          >
            <span className="flex items-center gap-2 text-sm text-muted">
              <span className="status-dot live bg-warn" /> {t('You have unsaved changes')}
            </span>
            <div className="flex gap-2">
              <Button variant="ghost" disabled={!dirty || saving} onClick={() => setDraft(loaded.config)}>
                {t('Discard')}
              </Button>
              <Button
                variant="primary"
                icon={<Save className="size-4" />}
                loading={saving}
                disabled={!dirty}
                onClick={() => save()}
              >
                {t('Save changes')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Page>
  );
}
