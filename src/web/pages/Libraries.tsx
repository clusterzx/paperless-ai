/**
 * Libraries of the built-in archive: separate collections with their own members, roles, tags and
 * settings. Owners manage their library here; administrators manage all of them and the watch
 * folders (paths on the server).
 */
import { useEffect, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { FolderInput, KeyRound, Library, Mail, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import type {
  LibraryCandidates,
  LibraryInfo,
  LibraryMember,
  LibraryRole,
  LibrarySettings,
  MailAccountInfo,
  MailAuth,
  MailOAuthInfo,
  MailRuleInfo,
  WatchFolder,
} from '@shared/api';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  NumberInput,
  PageHeader,
  Select,
  Skeleton,
  SlideOver,
  Switch,
  TagInput,
  Tabs,
  tabPanelProps,
  Textarea,
  useConfirm,
  useToast,
} from '../components/ui';
import { del, errorMessage, get, patch, post, put } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, formatNumber } from '../lib/format';
import { useSession } from '../lib/session';
import { t, tr } from '../lib/i18n';

const ROLE_LABEL: Record<LibraryRole, string> = { owner: t('Owner'), editor: t('Editor'), viewer: t('Viewer') };
const ROLE_HINT: Record<LibraryRole, string> = {
  owner: t('everything, including members and settings'),
  editor: t('add and change documents'),
  viewer: t('read and ask only'),
};

export default function LibrariesPage() {
  const { session } = useSession();
  const admin = session?.user?.role === 'admin';
  const libraries = useAsync((signal) => get<LibraryInfo[]>('/api/libraries', signal), []);
  const [open, setOpen] = useState<LibraryInfo | null>(null);
  const [openTab, setOpenTab] = useState<PanelTab>('settings');
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  const search = useSearch();
  const [, navigate] = useLocation();
  // Back from signing in an e-mail account at Microsoft or Google: ?library=…&tab=mail&mailConnected=1 or &mailError=…
  const [back] = useState(() => new URLSearchParams(search));
  useEffect(() => {
    if (!back.has('library') && !back.has('mailError') && !back.has('mailConnected')) return;
    if (back.get('mailConnected')) toast.success(t('The e-mail account is connected'));
    if (back.get('mailError')) toast.error(back.get('mailError'));
    navigate('/libraries', { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const lib = Number(back.get('library'));
    const found = lib ? libraries.data?.find((l) => l.id === lib) : undefined;
    if (!found) return;
    back.delete('library');
    setOpenTab(back.get('tab') === 'mail' ? 'mail' : 'settings');
    setOpen(found);
  }, [libraries.data, back]);

  return (
    <Page>
      <PageHeader
        title={t('Libraries')}
        description={t(
          'Each library is a separate collection with its own members, tags and settings. Members only see the libraries they belong to.',
        )}
        actions={
          admin && (
            <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
              {t('New library')}
            </Button>
          )
        }
      />
      {libraries.error && <Alert tone="danger">{libraries.error}</Alert>}
      {!libraries.data ? (
        <Skeleton className="h-40 rounded-2xl" />
      ) : libraries.data.length === 0 ? (
        <EmptyState icon={<Library className="size-6" />} title={t('No library yet')} />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {libraries.data.map((l) => (
            <li key={l.id}>
              <button
                type="button"
                onClick={() => setOpen(l)}
                className="w-full rounded-2xl border border-border bg-surface p-4 text-left shadow-card transition hover:border-accent/50 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-fg">{l.name}</div>
                    {l.description && <div className="mt-0.5 line-clamp-2 text-sm text-muted">{l.description}</div>}
                  </div>
                  {l.role ? (
                    <Badge tone={l.role === 'owner' ? 'accent' : 'neutral'}>{ROLE_LABEL[l.role]}</Badge>
                  ) : (
                    <Badge>{t('admin')}</Badge>
                  )}
                </div>
                <div className="mt-3 text-xs text-muted">
                  {l.documents === 1
                    ? t('{n} document · since {date}', { n: formatNumber(l.documents), date: formatDate(l.createdAt) })
                    : t('{n} documents · since {date}', { n: formatNumber(l.documents), date: formatDate(l.createdAt) })}
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
      <NewLibraryModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={async (l) => {
          setCreating(false);
          await libraries.reload();
          setOpen(l);
        }}
      />
      {open && (
        <LibraryPanel
          library={open}
          admin={admin}
          initialTab={openTab}
          onClose={() => {
            setOpen(null);
            setOpenTab('settings');
          }}
          onChanged={async () => {
            const list = await get<LibraryInfo[]>('/api/libraries');
            libraries.setData(list);
            setOpen(list.find((x) => x.id === open.id) ?? null);
          }}
        />
      )}
    </Page>
  );
}

function NewLibraryModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (l: LibraryInfo) => void;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      const l = await post<LibraryInfo>('/api/libraries', { name, description });
      toast.success(t('Library “{name}” created', { name: l.name }));
      setName('');
      setDescription('');
      onCreated(l);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('New library')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!name.trim() || busy} onClick={create}>
            {t('Create')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label={t('Name')}>
          <Input
            value={name}
            maxLength={100}
            autoFocus
            placeholder={t('e.g. Family, Company, Club')}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label={t('Description (optional)')}>
          <Textarea value={description} maxLength={500} rows={2} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <p className="text-xs text-muted">{t('You become its owner and can add members afterwards.')}</p>
      </div>
    </Modal>
  );
}

type PanelTab = 'settings' | 'members' | 'folders' | 'mail';

function LibraryPanel({
  library,
  admin,
  onClose,
  onChanged,
  initialTab = 'settings',
}: {
  library: LibraryInfo;
  admin: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
  initialTab?: PanelTab;
}) {
  const manage = admin || library.role === 'owner';
  const [tab, setTab] = useState<PanelTab>(manage ? initialTab : 'settings');
  const tabs: { id: PanelTab; label: string }[] = [
    { id: 'settings', label: t('Settings') },
    { id: 'members', label: t('Members') },
    ...(manage
      ? [
          { id: 'folders' as const, label: t('Watch folders') },
          { id: 'mail' as const, label: t('E-mail') },
        ]
      : []),
  ];
  return (
    <SlideOver
      open
      onClose={onClose}
      size="lg"
      title={library.name}
      description={t('{n} documents', { n: formatNumber(library.documents) })}
    >
      <Tabs id="library" value={tab} onChange={setTab} tabs={tabs} />
      <div className="mt-5" {...tabPanelProps('library', tab)}>
        {tab === 'settings' ? (
          <SettingsTab library={library} manage={manage} onChanged={onChanged} onDeleted={onClose} />
        ) : tab === 'members' ? (
          <MembersTab library={library} manage={manage} />
        ) : tab === 'folders' ? (
          <FoldersTab library={library} admin={admin} />
        ) : (
          <MailTab library={library} admin={admin} />
        )}
      </div>
    </SlideOver>
  );
}

function SettingsTab({
  library,
  manage,
  onChanged,
  onDeleted,
}: {
  library: LibraryInfo;
  manage: boolean;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const [name, setName] = useState(library.name);
  const [description, setDescription] = useState(library.description);
  const [settings, setSettings] = useState<LibrarySettings>(library.settings);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof LibrarySettings>(key: K, value: LibrarySettings[K]) =>
    setSettings((s) => ({ ...s, [key]: value }));

  const save = async () => {
    setBusy(true);
    try {
      await patch(`/api/libraries/${library.id}`, { name, description, settings });
      toast.success(t('Saved'));
      await onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (
      !(await confirm({
        title: t('Delete the library “{name}”?', { name: library.name }),
        message: t('Only empty libraries can be deleted (including the trash).'),
        confirmLabel: t('Delete library'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/libraries/${library.id}`);
      toast.success(t('Library deleted'));
      onDeleted();
      await onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="space-y-5">
      <Field label={t('Name')}>
        <Input value={name} maxLength={100} disabled={!manage} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t('Description')}>
        <Textarea
          value={description}
          maxLength={500}
          rows={2}
          disabled={!manage}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Days in the trash')} hint={t('Deleted documents are removed for good afterwards.')}>
          <NumberInput
            min={1}
            max={3650}
            value={settings.trashDays ?? 30}
            disabled={!manage}
            onChange={(v) => set('trashDays', v)}
          />
        </Field>
        <Field label={t('Keep versions')} hint={t('Per document, the newest ones; 0 = all.')}>
          <NumberInput
            min={0}
            max={1000}
            value={settings.maxVersions ?? 0}
            disabled={!manage}
            onChange={(v) => set('maxVersions', v)}
          />
        </Field>
        <Field label={t('Delete versions older than (days)')} hint={t('Never the current one or the first; 0 = never.')}>
          <NumberInput
            min={0}
            max={36500}
            value={settings.maxVersionAgeDays ?? 0}
            disabled={!manage}
            onChange={(v) => set('maxVersionAgeDays', v)}
          />
        </Field>
      </div>
      <Switch
        checked={Boolean(settings.reanalyzeOnNewVersion)}
        disabled={!manage}
        onChange={(v) => set('reanalyzeOnNewVersion', v)}
        label={t('Analyse new versions again')}
        description={t('Title, tags and dates are suggested again for the new file. Off: the details stay as they are.')}
      />
      <Switch
        checked={Boolean(settings.allowDuplicates)}
        disabled={!manage}
        onChange={(v) => set('allowDuplicates', v)}
        label={t('Allow duplicates')}
        description={t('Store a file again although the same file is in this library already.')}
      />
      {manage && (
        <div className="flex flex-wrap justify-between gap-2 border-t border-border pt-4">
          <Button variant="destructive" icon={<Trash2 className="size-4" />} onClick={remove}>
            {t('Delete library')}
          </Button>
          <Button variant="primary" disabled={busy || !name.trim()} onClick={save}>
            {t('Save')}
          </Button>
        </div>
      )}
    </div>
  );
}

function MembersTab({ library, manage }: { library: LibraryInfo; manage: boolean }) {
  const toast = useToast();
  const admin = useSession().session?.user?.role === 'admin';
  const members = useAsync((signal) => get<LibraryMember[]>(`/api/libraries/${library.id}/members`, signal), [library.id]);
  const candidates = useAsync(
    (signal) => (manage ? get<LibraryCandidates>(`/api/libraries/${library.id}/candidates`, signal) : Promise.resolve(null)),
    [library.id, manage],
  );
  const [draft, setDraft] = useState<LibraryMember[] | null>(null);
  const [adding, setAdding] = useState<{ key: string; role: LibraryRole }>({ key: '', role: 'viewer' });
  const [busy, setBusy] = useState(false);
  const list = draft ?? members.data ?? [];
  const key = (m: { type: string; id: number }) => `${m.type}:${m.id}`;
  const taken = new Set(list.map(key));
  const options = [
    ...(candidates.data?.users ?? []).map((u) => ({ key: `user:${u.id}`, label: u.name, type: 'user' as const, id: u.id })),
    ...(candidates.data?.groups ?? []).map((g) => ({
      key: `group:${g.id}`,
      label: t('{name} (group)', { name: g.name }),
      type: 'group' as const,
      id: g.id,
    })),
  ].filter((o) => !taken.has(o.key));

  const change = (next: LibraryMember[]) => setDraft(next);
  const add = () => {
    const o = options.find((x) => x.key === adding.key);
    if (!o) return;
    change([...list, { type: o.type, id: o.id, name: o.label, role: adding.role }]);
    setAdding({ key: '', role: adding.role });
  };
  const save = async () => {
    setBusy(true);
    try {
      await put(`/api/libraries/${library.id}/members`, { members: list.map((m) => ({ type: m.type, id: m.id, role: m.role })) });
      toast.success(t('Members saved'));
      setDraft(null);
      await members.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (members.error) return <Alert tone="danger">{members.error}</Alert>;
  if (!members.data) return <Skeleton className="h-32" />;
  return (
    <div className="space-y-4">
      <ul className="divide-y divide-border rounded-xl border border-border">
        {list.length === 0 && <li className="px-3 py-4 text-sm text-muted">{t('Nobody yet.')}</li>}
        {list.map((m) => (
          <li key={key(m)} className="flex items-center gap-3 px-3 py-2">
            {m.type === 'group' ? <Users className="size-4 shrink-0 text-muted" /> : <span className="size-4 shrink-0" />}
            <span className="min-w-0 flex-1 truncate text-sm text-fg">{m.name}</span>
            {manage ? (
              <>
                <Select
                  aria-label={t('Role of {name}', { name: m.name })}
                  className="w-32"
                  value={m.role}
                  onChange={(e) =>
                    change(list.map((x) => (key(x) === key(m) ? { ...x, role: e.target.value as LibraryRole } : x)))
                  }
                >
                  {(['owner', 'editor', 'viewer'] as const).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </Select>
                <IconButton
                  danger
                  label={t('Remove {name}', { name: m.name })}
                  onClick={() => change(list.filter((x) => key(x) !== key(m)))}
                >
                  <Trash2 className="size-4" />
                </IconButton>
              </>
            ) : (
              <Badge>{ROLE_LABEL[m.role]}</Badge>
            )}
          </li>
        ))}
      </ul>
      {manage && (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('Add')} className="min-w-48 flex-1">
              <Select value={adding.key} onChange={(e) => setAdding({ ...adding, key: e.target.value })}>
                <option value="">{t('Choose a user or group…')}</option>
                {options.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('Role')} className="w-32">
              <Select value={adding.role} onChange={(e) => setAdding({ ...adding, role: e.target.value as LibraryRole })}>
                {(['viewer', 'editor', 'owner'] as const).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </Select>
            </Field>
            <Button icon={<UserPlus className="size-4" />} disabled={!adding.key} onClick={add}>
              {t('Add')}
            </Button>
          </div>
          <p className="text-xs text-muted">
            {t('Existing accounts and groups.')}{' '}
            {admin
              ? tr('New people: {link}.', {
                  link: (
                    <a className="text-accent hover:underline" href="/settings?tab=users">
                      {t('Settings → Users & groups')}
                    </a>
                  ),
                })
              : t('New people are added by an administrator.')}
          </p>
          <ul className="space-y-0.5 text-xs text-muted">
            {(['owner', 'editor', 'viewer'] as const).map((r) => (
              <li key={r}>
                <span className="font-medium text-fg">{ROLE_LABEL[r]}:</span> {ROLE_HINT[r]}
              </li>
            ))}
          </ul>
          {draft && (
            <div className="flex justify-end gap-2 border-t border-border pt-4">
              <Button variant="ghost" onClick={() => setDraft(null)}>
                {t('Discard')}
              </Button>
              <Button variant="primary" disabled={busy} onClick={save}>
                {t('Save members')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function FoldersTab({ library, admin }: { library: LibraryInfo; admin: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const folders = useAsync((signal) => get<WatchFolder[]>(`/api/libraries/${library.id}/intake/folders`, signal), [library.id]);
  const [form, setForm] = useState({
    path: '',
    subfolders: 'tags' as WatchFolder['subfolders'],
    after: 'delete' as WatchFolder['after'],
    tags: [] as string[],
    skipAnalysis: false,
    stack: false,
  });
  const [busy, setBusy] = useState(false);

  const add = async () => {
    setBusy(true);
    try {
      await post(`/api/libraries/${library.id}/intake/folders`, { ...form, skipAnalysis: form.skipAnalysis && !form.stack });
      toast.success(t('Watch folder added'));
      setForm({ ...form, path: '', tags: [] });
      await folders.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (f: WatchFolder) => {
    if (!(await confirm({ title: t('Stop watching this folder?'), message: f.path, confirmLabel: t('Remove'), danger: true })))
      return;
    try {
      await del(`/api/intake/folders/${f.id}`);
      await folders.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  if (folders.error) return <Alert tone="danger">{folders.error}</Alert>;
  if (!folders.data) return <Skeleton className="h-32" />;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        {t('Files put into a watch folder are stored in this library once they stopped changing, then removed from the folder.')}
      </p>
      {folders.data.length === 0 ? (
        <EmptyState icon={<FolderInput className="size-6" />} title={t('No watch folder')} />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {folders.data.map((f) => (
            <li key={f.id} className="flex items-start gap-3 px-3 py-2.5">
              <FolderInput className="mt-0.5 size-4 shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <div className="font-mono text-sm break-all text-fg">{f.path}</div>
                <div className="text-xs text-muted">
                  {t('Subfolders: {mode}', {
                    mode:
                      f.subfolders === 'tags'
                        ? t('become tags')
                        : f.subfolders === 'library'
                          ? t('choose the library')
                          : t('ignored'),
                  })}
                  {f.tags.length ? ` · ${t('tags {tags}', { tags: f.tags.join(', ') })}` : ''}
                  {f.stack ? ` · ${t('stacks without separator sheets')}` : ''}
                  {f.skipAnalysis ? ` · ${t('no AI analysis')}` : ''}
                  {!f.enabled ? ` · ${t('paused')}` : ''}
                </div>
                {f.problem && <div className="mt-0.5 text-xs text-danger">{f.problem}</div>}
              </div>
              <IconButton danger label={t('Remove {name}', { name: f.path })} onClick={() => remove(f)}>
                <Trash2 className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {admin ? (
        <div className="space-y-3 rounded-xl border border-dashed border-border p-4">
          <div className="text-sm font-medium text-fg">{t('Add a watch folder')}</div>
          <Field
            label={t('Folder on the server')}
            hint={t('An absolute path the Paperless-AI process can read and write, e.g. a mounted scanner share.')}
          >
            <Input value={form.path} placeholder="/scans/family" onChange={(e) => setForm({ ...form, path: e.target.value })} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Subfolders')}>
              <Select
                value={form.subfolders}
                onChange={(e) => setForm({ ...form, subfolders: e.target.value as WatchFolder['subfolders'] })}
              >
                <option value="tags">{t('Become tags')}</option>
                <option value="ignore">{t('Ignored')}</option>
              </Select>
            </Field>
            <Field label={t('Tags for every file')}>
              <TagInput value={form.tags} onChange={(tags) => setForm({ ...form, tags })} />
            </Field>
          </div>
          <Switch
            checked={form.stack}
            onChange={(v) => setForm({ ...form, stack: v })}
            label={t('Stack without separator sheets')}
            description={t(
              'Files with several pages are read, not analysed, and wait in the inbox to be split. A single page is analysed as usual.',
            )}
          />
          <Switch
            disabled={form.stack}
            checked={form.skipAnalysis}
            onChange={(v) => setForm({ ...form, skipAnalysis: v })}
            label={t('Store only')}
            description={t('Do not run the AI analysis for these files.')}
          />
          <Button variant="primary" disabled={!form.path.trim() || busy} onClick={add}>
            {t('Add folder')}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted">{t('Only administrators can add folders – they are paths on the server.')}</p>
      )}
    </div>
  );
}

const EMPTY_ACCOUNT = {
  name: '',
  host: '',
  port: 993,
  security: 'tls' as MailAccountInfo['security'],
  auth: 'password' as MailAuth,
  username: '',
  password: '',
  folders: ['INBOX'],
  rules: [] as MailRuleInfo[],
  after: 'seen' as MailAccountInfo['after'],
  afterFolder: null as string | null,
  afterLabel: null as string | null,
  enabled: true,
  skipExisting: false,
};

/** The IMAP servers of the OAuth providers. */
const OAUTH_SERVERS: Record<Exclude<MailAuth, 'password'>, { label: string; host: string }> = {
  microsoft: { label: 'Microsoft', host: 'outlook.office365.com' },
  google: { label: 'Google', host: 'imap.gmail.com' },
};

function MailTab({ library, admin }: { library: LibraryInfo; admin: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const accounts = useAsync((signal) => get<MailAccountInfo[]>(`/api/libraries/${library.id}/intake/mail`, signal), [library.id]);
  const [editing, setEditing] = useState<
    (typeof EMPTY_ACCOUNT & { id?: number; connected?: boolean; savedAuth?: MailAuth }) | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [folders, setFolders] = useState<string[] | null>(null);
  const oauth = useAsync(
    (signal) => (admin ? get<MailOAuthInfo>('/api/intake/mail/oauth', signal) : Promise.resolve(null)),
    [admin],
  );
  const setAuth = (auth: MailAuth) => {
    if (!editing) return;
    const server = auth === 'password' ? null : OAUTH_SERVERS[auth];
    const wasOAuthHost = Object.values(OAUTH_SERVERS).some((s) => s.host === editing.host);
    setEditing({
      ...editing,
      auth,
      ...(server ? { host: server.host, port: 993, security: 'tls' } : wasOAuthHost ? { host: '' } : {}),
    });
  };
  /** Sign in at the provider: saves the account first (a new one), then opens the provider's page. */
  const connect = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const { id: accountId, connected: _c, savedAuth: _s, ...body } = editing;
      const saved = accountId
        ? await put<MailAccountInfo>(`/api/intake/mail/${accountId}`, body)
        : await post<MailAccountInfo>(`/api/libraries/${library.id}/intake/mail`, body);
      const { url } = await post<{ url: string }>(`/api/intake/mail/${saved.id}/oauth/start`);
      window.location.assign(url);
    } catch (err) {
      toast.error(errorMessage(err));
      setBusy(false);
    }
  };
  // Libraries a rule can send messages to (administrators set accounts up and see all of them).
  const allLibraries = useAsync(
    (signal) => (admin ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [admin],
  );
  const otherLibraries = (allLibraries.data ?? []).filter((l) => l.id !== library.id);

  const check = async (a: MailAccountInfo) => {
    setBusy(true);
    try {
      const r = await post<{ messages: number; stored: number; errors: string[] }>(`/api/intake/mail/${a.id}/check`);
      if (r.errors.length) toast.error(r.errors[0]);
      else toast.success(t('{messages} new message(s), {stored} document(s) stored', { messages: r.messages, stored: r.stored }));
      await accounts.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (a: MailAccountInfo) => {
    if (
      !(await confirm({
        title: t('Remove the account “{name}”?', { name: a.name }),
        message: t('Messages already stored stay in the archive.'),
        confirmLabel: t('Remove'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/intake/mail/${a.id}`);
      await accounts.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const test = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const r = await post<{ folders: string[] }>('/api/intake/mail/test', { ...editing, accountId: editing.id });
      setFolders(r.folders);
      toast.success(t('Connected'));
    } catch (err) {
      setFolders(null);
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const { id: accountId, connected: _c, savedAuth: _s, ...body } = editing;
      if (accountId) await put(`/api/intake/mail/${accountId}`, body);
      else await post(`/api/libraries/${library.id}/intake/mail`, body);
      toast.success(t('E-mail account saved'));
      setEditing(null);
      await accounts.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const setRule = (i: number, patch: Partial<MailRuleInfo>) =>
    editing && setEditing({ ...editing, rules: editing.rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });

  if (accounts.error) return <Alert tone="danger">{accounts.error}</Alert>;
  if (!accounts.data) return <Skeleton className="h-32" />;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        {t('Attachments (PDF, images) of new messages in these mailboxes are stored in this library, checked every few minutes.')}
      </p>
      {accounts.data.length === 0 ? (
        <EmptyState icon={<Mail className="size-6" />} title={t('No e-mail account')} />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {accounts.data.map((a) => (
            <li key={a.id} className="flex flex-wrap items-start gap-3 px-3 py-2.5">
              <Mail className="mt-0.5 size-4 shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-fg">{a.name}</div>
                <div className="text-xs text-muted">
                  {a.auth !== 'password' && (
                    <span className={a.connected ? '' : 'text-warn'}>
                      {a.connected
                        ? t('{provider} sign-in', { provider: OAUTH_SERVERS[a.auth].label })
                        : t('{provider} sign-in (not connected)', { provider: OAUTH_SERVERS[a.auth].label })}{' '}
                      ·{' '}
                    </span>
                  )}
                  {a.username || '—'} @ {a.host} · {a.folders.join(', ')} ·{' '}
                  {t('then {action}', {
                    action:
                      a.after === 'seen'
                        ? t('mark as read')
                        : a.after === 'move'
                          ? t('move to {folder}', { folder: String(a.afterFolder) })
                          : a.after === 'leave'
                            ? t('leave untouched')
                            : t('delete'),
                  })}
                  {a.afterLabel ? ` · ${t('label “{label}”', { label: a.afterLabel })}` : ''}
                  {a.lastCheckedAt ? ` · ${t('checked {date}', { date: formatDate(a.lastCheckedAt, true) })}` : ''}
                  {!a.enabled ? ` · ${t('paused')}` : ''}
                </div>
                {a.lastError && <div className="text-xs text-danger">{a.lastError}</div>}
              </div>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void check(a)}>
                {t('Check now')}
              </Button>
              {admin && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setEditing({ ...EMPTY_ACCOUNT, ...a, password: '', savedAuth: a.auth })}
                >
                  {t('Edit')}
                </Button>
              )}
              <IconButton danger label={t('Remove {name}', { name: a.name })} onClick={() => void remove(a)}>
                <Trash2 className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
      {admin ? (
        editing ? (
          <div className="space-y-3 rounded-xl border border-dashed border-border p-4">
            <div className="text-sm font-medium text-fg">{editing.id ? t('Edit the account') : t('Add an e-mail account')}</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('Name')}>
                <Input
                  value={editing.name}
                  placeholder={t('e.g. Scans')}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </Field>
              <Field
                label={t('Sign-in')}
                hint={
                  editing.auth === 'password'
                    ? t(
                        'Outlook.com and Microsoft 365 need the sign-in with Microsoft; Gmail takes an app password or the sign-in with Google.',
                      )
                    : oauth.data && !oauth.data[editing.auth]
                      ? t('Not set up yet: register an app under Settings → Archive & connection → E-mail sign-in.')
                      : t('You sign in at {provider} – Paperless-AI keeps no password.', {
                          provider: OAUTH_SERVERS[editing.auth].label,
                        })
                }
              >
                <Select value={editing.auth} onChange={(e) => setAuth(e.target.value as MailAuth)}>
                  <option value="password">{t('Password')}</option>
                  <option value="microsoft">Microsoft (Outlook.com, Microsoft 365)</option>
                  <option value="google">Google (Gmail, Workspace)</option>
                </Select>
              </Field>
              <Field label={t('IMAP server')}>
                <Input
                  value={editing.host}
                  placeholder="imap.example.com"
                  onChange={(e) => setEditing({ ...editing, host: e.target.value })}
                />
              </Field>
              <Field label={t('Port')}>
                <NumberInput min={1} max={65535} value={editing.port} onChange={(port) => setEditing({ ...editing, port })} />
              </Field>
              <Field label={t('Security')}>
                <Select
                  value={editing.security}
                  onChange={(e) => setEditing({ ...editing, security: e.target.value as MailAccountInfo['security'] })}
                >
                  <option value="tls">TLS (993)</option>
                  <option value="starttls">STARTTLS (143)</option>
                  <option value="none">{t('none')}</option>
                </Select>
              </Field>
              {editing.auth === 'password' ? (
                <>
                  <Field label={t('User name')}>
                    <Input
                      value={editing.username}
                      autoComplete="off"
                      onChange={(e) => setEditing({ ...editing, username: e.target.value })}
                    />
                  </Field>
                  <Field
                    label={t('Password')}
                    hint={
                      editing.id && editing.savedAuth === 'password'
                        ? t('Empty: keep the stored one (for the same server only).')
                        : t('Stored encrypted.')
                    }
                  >
                    <Input
                      type="password"
                      autoComplete="new-password"
                      value={editing.password}
                      onChange={(e) => setEditing({ ...editing, password: e.target.value })}
                    />
                  </Field>
                </>
              ) : (
                <div className="space-y-2 sm:col-span-2 rounded-lg bg-surface-2 p-3 ring-1 ring-border">
                  <div className="flex flex-wrap items-center gap-3">
                    <KeyRound className="size-4 text-muted" />
                    <div className="min-w-0 flex-1 text-sm">
                      {editing.connected && editing.savedAuth === editing.auth ? (
                        tr('Connected as {name}', { name: <strong>{editing.username}</strong> })
                      ) : (
                        <span className="text-muted">{t('Not connected yet')}</span>
                      )}
                    </div>
                    <Button
                      size="sm"
                      variant={editing.connected && editing.savedAuth === editing.auth ? 'secondary' : 'primary'}
                      disabled={busy || !editing.name.trim() || (oauth.data ? !oauth.data[editing.auth] : false)}
                      onClick={() => void connect()}
                    >
                      {editing.connected && editing.savedAuth === editing.auth
                        ? t('Connect again')
                        : t('Sign in with {provider}', { provider: OAUTH_SERVERS[editing.auth].label })}
                    </Button>
                  </div>
                  <p className="text-xs text-muted">
                    {t(
                      'Saves the account and opens the sign-in page of {provider}; afterwards you come back here. The mailbox is the account you sign in with.',
                      { provider: OAUTH_SERVERS[editing.auth].label },
                    )}
                  </p>
                </div>
              )}
              <Field label={t('Folders')}>
                <TagInput
                  value={editing.folders}
                  onChange={(v) => setEditing({ ...editing, folders: v })}
                  suggestions={folders ?? []}
                />
              </Field>
              <Field
                label={t('Afterwards')}
                hint={
                  editing.after === 'leave'
                    ? t(
                        'Messages stay unread where they are – your mail app still shows them as new. Paperless-AI remembers which ones it has read.',
                      )
                    : undefined
                }
              >
                <Select
                  value={editing.after}
                  onChange={(e) => setEditing({ ...editing, after: e.target.value as MailAccountInfo['after'] })}
                >
                  <option value="seen">{t('Mark as read')}</option>
                  <option value="leave">{t('Leave untouched (keep unread)')}</option>
                  <option value="move">{t('Move to a folder')}</option>
                  <option value="delete">{t('Delete')}</option>
                </Select>
              </Field>
              {editing.after === 'move' && (
                <Field label={t('Folder for processed messages')}>
                  <Input
                    list="mail-folders"
                    value={editing.afterFolder ?? ''}
                    onChange={(e) => setEditing({ ...editing, afterFolder: e.target.value || null })}
                  />
                  <datalist id="mail-folders">
                    {(folders ?? []).map((f) => (
                      <option key={f} value={f} />
                    ))}
                  </datalist>
                </Field>
              )}
              <Field
                label={t('Label or keyword')}
                hint={t(
                  'Added to each processed message, besides what happens afterwards: a label in Gmail, a keyword elsewhere (letters and digits, no spaces or umlauts). Empty: none.',
                )}
              >
                <Input
                  value={editing.afterLabel ?? ''}
                  onChange={(e) => setEditing({ ...editing, afterLabel: e.target.value || null })}
                />
              </Field>
            </div>
            <div className="space-y-2">
              <div className="text-sm font-medium text-fg">{t('Rules')}</div>
              <p className="text-xs text-muted">
                {t(
                  'The first rule whose sender and subject match applies (empty: every message). A rule can store into another library – one mailbox for several libraries – and keep the e-mail itself as a document.',
                )}
              </p>
              {editing.rules.map((r, i) => (
                <div
                  key={i}
                  className="grid gap-2 rounded-lg bg-surface-2 p-2 ring-1 ring-border sm:grid-cols-[1fr_1fr_1fr_auto]"
                >
                  <Input
                    aria-label={t('Sender contains')}
                    placeholder={t('Sender contains')}
                    value={r.from ?? ''}
                    onChange={(e) => setRule(i, { from: e.target.value || undefined })}
                  />
                  <Input
                    aria-label={t('Subject contains')}
                    placeholder={t('Subject contains')}
                    value={r.subject ?? ''}
                    onChange={(e) => setRule(i, { subject: e.target.value || undefined })}
                  />
                  <Select
                    aria-label={t('Then')}
                    value={r.ignore ? 'ignore' : r.skipAnalysis ? 'store' : 'tags'}
                    onChange={(e) =>
                      setRule(i, { ignore: e.target.value === 'ignore', skipAnalysis: e.target.value === 'store' })
                    }
                  >
                    <option value="tags">{t('store and analyse')}</option>
                    <option value="store">{t('store only')}</option>
                    <option value="ignore">{t('ignore')}</option>
                  </Select>
                  <IconButton
                    danger
                    label={t('Remove rule')}
                    onClick={() => setEditing({ ...editing, rules: editing.rules.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="size-4" />
                  </IconButton>
                  {!r.ignore && (
                    <div className="grid gap-2 sm:col-span-4 sm:grid-cols-2">
                      <Field label={t('Tags')} className="sm:col-span-2">
                        <TagInput
                          value={r.tags ?? []}
                          onChange={(tags) => setRule(i, { tags })}
                          placeholder={t('Tags for these documents')}
                        />
                      </Field>
                      <Field label={t('Attachment file names')}>
                        <TagInput
                          value={r.attachmentNames ?? []}
                          onChange={(names) => setRule(i, { attachmentNames: names.length ? names : undefined })}
                          placeholder={t('Only attachments named like *.pdf')}
                        />
                      </Field>
                      <Field label={t('What is stored')}>
                        <Select
                          value={r.storeMail ?? 'never'}
                          onChange={(e) => setRule(i, { storeMail: e.target.value as MailRuleInfo['storeMail'] })}
                        >
                          <option value="never">{t('the attachments')}</option>
                          <option value="no_attachments">{t('the attachments – or the e-mail when it has none')}</option>
                          <option value="always">{t('the attachments and the e-mail itself')}</option>
                        </Select>
                      </Field>
                      {otherLibraries.length > 0 && (
                        <Field label={t('Library')}>
                          <Select
                            value={r.libraryId ?? ''}
                            onChange={(e) => setRule(i, { libraryId: e.target.value ? Number(e.target.value) : undefined })}
                          >
                            <option value="">{t('into this library')}</option>
                            {otherLibraries.map((l) => (
                              <option key={l.id} value={l.id}>
                                {t('into “{name}”', { name: l.name })}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      )}
                    </div>
                  )}
                </div>
              ))}
              <Button
                size="sm"
                variant="ghost"
                icon={<Plus className="size-3.5" />}
                onClick={() => setEditing({ ...editing, rules: [...editing.rules, {}] })}
              >
                {t('Add rule')}
              </Button>
            </div>
            <Switch
              checked={editing.skipExisting}
              onChange={(skipExisting) => setEditing({ ...editing, skipExisting })}
              label={t('Only e-mails that arrive from now on')}
              description={t(
                'The first check skips the messages already in the folders (read or not). Off: all of them are imported.',
              )}
            />
            {!editing.id && !editing.skipExisting && (editing.after === 'move' || editing.after === 'delete') && (
              <Alert tone="warn">
                {editing.after === 'delete'
                  ? t(
                      'All messages already in {folders} are imported first – and then deleted. Switch on “Only e-mails that arrive from now on” to leave them alone.',
                      { folders: editing.folders.join(', ') || t('the folders') },
                    )
                  : t(
                      'All messages already in {folders} are imported first – and then moved. Switch on “Only e-mails that arrive from now on” to leave them alone.',
                      { folders: editing.folders.join(', ') || t('the folders') },
                    )}
              </Alert>
            )}
            <Switch
              checked={editing.enabled}
              onChange={(enabled) => setEditing({ ...editing, enabled })}
              label={t('Check this account')}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={() => setEditing(null)}>
                {t('Cancel')}
              </Button>
              <Button
                disabled={
                  busy ||
                  !editing.host ||
                  (editing.auth === 'password' ? !editing.username : !(editing.connected && editing.savedAuth === editing.auth))
                }
                onClick={() => void test()}
              >
                {t('Test connection')}
              </Button>
              <Button
                variant="primary"
                disabled={
                  busy ||
                  !editing.name.trim() ||
                  !editing.host ||
                  (editing.auth === 'password' && !editing.password && !(editing.id && editing.savedAuth === 'password'))
                }
                onClick={() => void save()}
              >
                {t('Save')}
              </Button>
            </div>
          </div>
        ) : (
          <Button icon={<Plus className="size-4" />} onClick={() => setEditing({ ...EMPTY_ACCOUNT })}>
            {t('Add an e-mail account')}
          </Button>
        )
      ) : (
        <p className="text-xs text-muted">{t('Only administrators can add e-mail accounts.')}</p>
      )}
    </div>
  );
}
