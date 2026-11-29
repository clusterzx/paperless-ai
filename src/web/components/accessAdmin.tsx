/**
 * Settings → Users & groups (admins), API keys (everyone), Audit log (admins and library owners).
 */
import { useState } from 'react';
import { Ban, Check, Copy, KeyRound, Plus, ScrollText, ShieldCheck, Trash2, UserPlus, Users } from 'lucide-react';
import {
  API_SCOPES,
  type ApiKeyInfo,
  type ApiScope,
  type AuditEntryInfo,
  type GroupInfo,
  type LibraryInfo,
  type UserInfo,
} from '@shared/api';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CopySnippet,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  Select,
  Skeleton,
  useConfirm,
  useToast,
} from './ui';
import { AvatarEditor } from './avatarEditor';
import { del, errorMessage, get, patch, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, timeAgo } from '../lib/format';
import { useSession } from '../lib/session';
import { t, tr } from '../lib/i18n';

const SCOPE_LABEL: Record<ApiScope, string> = {
  read: t('Read documents'),
  write: t('Change documents'),
  delete: t('Delete documents'),
  metadata: t('Manage labels'),
  upload: t('Upload documents'),
  chat: t('Ask & chat'),
  mcp: t('MCP (AI agents)'),
  webhook: t('Webhook (queue processing)'),
  ocr: t('OCR API'),
  admin: t('Administration'),
};

const SCOPE_HINT: Record<ApiScope, string> = {
  read: t('Documents, their text and files, labels and libraries'),
  write: t('Title, date, labels, fields and text of documents; restore from the trash'),
  delete: t('Move to the trash, delete for good, delete file versions'),
  metadata: t('Create, rename, merge and delete tags, correspondents, types and fields'),
  upload: t('Add documents and new file versions'),
  chat: t('Ask the AI about documents, search by meaning'),
  mcp: t('Use the MCP server – its tools follow the permissions above'),
  webhook: t('The document webhook'),
  ocr: t('Send files to be read: Paperless-ngx remote OCR, other apps – nothing else'),
  admin: t('Settings, users, libraries – everything an administrator can do'),
};

const SCOPE_GROUPS: { label: string; scopes: ApiScope[] }[] = [
  { label: t('Documents'), scopes: ['read', 'write', 'delete', 'metadata', 'upload'] },
  { label: t('AI and integrations'), scopes: ['chat', 'mcp', 'webhook', 'ocr'] },
  { label: t('Administration'), scopes: ['admin'] },
];

/** Starting points for common uses (the boxes can be changed afterwards). */
const PRESETS: { label: string; scopes: ApiScope[] }[] = [
  { label: t('Read only'), scopes: ['read'] },
  { label: t('AI agent, reading'), scopes: ['mcp', 'read', 'chat'] },
  { label: t('AI agent, tidying up'), scopes: ['mcp', 'read', 'chat', 'write'] },
  { label: t('Scanner'), scopes: ['upload'] },
  { label: t('Mobile app'), scopes: ['read', 'write', 'delete', 'metadata', 'upload'] },
];

/** How to connect an MCP client with the new key. */
function McpSetup({ apiKey }: { apiKey: string }) {
  const url = `${window.location.origin}/mcp`;
  const http = JSON.stringify(
    { mcpServers: { 'paperless-ai': { type: 'http', url, headers: { Authorization: `Bearer ${apiKey}` } } } },
    null,
    2,
  );
  const stdio = JSON.stringify(
    {
      mcpServers: {
        'paperless-ai': {
          command: 'node',
          args: ['/path/to/paperless-ai-mcp.mjs'],
          env: { PAPERLESS_AI_URL: window.location.origin, PAPERLESS_AI_API_KEY: apiKey },
        },
      },
    },
    null,
    2,
  );
  return (
    <div className="space-y-2 text-xs">
      <div className="font-medium text-sm">{t('Connect an AI agent')}</div>
      <p className="text-muted">
        {tr(
          'Clients that speak MCP over HTTP (Claude Code, Cursor, OpenCode …): the address {url} with the key as Bearer token.',
          {
            url: <code className="kbd">{url}</code>,
          },
        )}
      </p>
      <CopySnippet text={http} />
      <p className="text-muted">
        {tr(
          'Clients that start a local program (stdio – Claude Desktop, Hermes …): the bridge {bridge} (Node.js 18 or newer) – or inside the container {command}.',
          {
            bridge: (
              <a className="text-accent hover:underline" href="/mcp/bridge.mjs" download="paperless-ai-mcp.mjs">
                paperless-ai-mcp.mjs
              </a>
            ),
            command: <code className="kbd">node dist/server/cli.js mcp</code>,
          },
        )}
      </p>
      <CopySnippet text={stdio} />
    </div>
  );
}

// ---------------------------------------------------------------- users

function UserModal({
  user,
  groups,
  onClose,
  onSaved,
  onAvatarChanged,
}: {
  user: UserInfo | null;
  groups: GroupInfo[];
  onClose: () => void;
  onSaved: () => void;
  onAvatarChanged?: () => void;
}) {
  const toast = useToast();
  const { session, refresh } = useSession();
  const [avatar, setAvatar] = useState(user?.avatarUrl ?? null);
  const [username, setUsername] = useState(user?.username ?? '');
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [role, setRole] = useState<'admin' | 'member'>(user?.role ?? 'member');
  const [password, setPassword] = useState('');
  const [memberOf, setMemberOf] = useState<number[]>(user?.groups.map((g) => g.id) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = {
        username: username.trim(),
        displayName: displayName.trim() || null,
        email: email.trim() || null,
        role,
        ...(password ? { password } : {}),
      };
      const saved = user ? await patch<UserInfo>(`/api/users/${user.id}`, body) : await post<UserInfo>('/api/users', body);
      // Group memberships are stored on the groups.
      for (const g of groups.filter((x) => !x.sso)) {
        const has = g.members.includes(saved.id);
        const wants = memberOf.includes(g.id);
        if (has !== wants)
          await patch(`/api/groups/${g.id}`, {
            members: wants ? [...g.members, saved.id] : g.members.filter((m) => m !== saved.id),
          });
      }
      toast.success(user ? t('User saved') : t('User created'));
      // The header and the dashboard show the own name from the session.
      if (saved.id === session?.user?.id) void refresh();
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={user ? t('Edit {name}', { name: user.username }) : t('New user')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!username.trim()} onClick={save}>
            {user ? t('Save') : t('Create user')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        {user && (
          <Field label={t('Profile picture')}>
            <AvatarEditor
              name={user.displayName || user.username}
              url={avatar}
              endpoint={`/api/users/${user.id}/avatar`}
              onChange={(url) => {
                setAvatar(url);
                onAvatarChanged?.();
                if (user.id === session?.user?.id) void refresh();
              }}
            />
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('User name')}>
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" />
          </Field>
          <Field
            label={t('Role')}
            hint={
              role === 'admin' ? t('Settings, users and all administration.') : t('Documents of their libraries, Ask, calendar.')
            }
          >
            <Select value={role} onChange={(e) => setRole(e.target.value as 'admin' | 'member')}>
              <option value="member">{t('Member')}</option>
              <option value="admin">{t('Administrator')}</option>
            </Select>
          </Field>
          <Field label={t('Display name')}>
            <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </Field>
          <Field label={t('E-mail')} hint={t('For notifications from workflows.')}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        </div>
        <Field
          label={user ? t('New password') : t('Password')}
          hint={
            user
              ? t('Leave empty to keep the password. Setting one signs the user out everywhere.')
              : t('Leave empty for accounts that only sign in with single sign-on.')
          }
        >
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>
        {groups.length > 0 && (
          <Field label={t('Groups')}>
            <div className="flex flex-wrap gap-2">
              {groups.map((g) => {
                const on = memberOf.includes(g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    disabled={g.sso}
                    title={g.sso ? t('Synchronised from single sign-on') : undefined}
                    onClick={() => setMemberOf((m) => (on ? m.filter((x) => x !== g.id) : [...m, g.id]))}
                    className={`rounded-full border px-3 py-1 text-sm transition ${on ? 'border-accent bg-accent-soft text-accent-text' : 'border-border text-muted hover:text-fg'} disabled:opacity-60`}
                  >
                    {on && <Check className="mr-1 inline size-3.5" />}
                    {g.name}
                  </button>
                );
              })}
            </div>
          </Field>
        )}
      </div>
    </Modal>
  );
}

function GroupModal({
  group,
  users,
  onClose,
  onSaved,
}: {
  group: GroupInfo | null;
  users: UserInfo[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(group?.name ?? '');
  const [members, setMembers] = useState<number[]>(group?.members ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      if (group) await patch(`/api/groups/${group.id}`, { name: name.trim(), members });
      else await post('/api/groups', { name: name.trim(), members });
      toast.success(group ? t('Group saved') : t('Group created'));
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={group ? t('Edit {name}', { name: group.name }) : t('New group')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={save}>
            {group ? t('Save') : t('Create group')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={t('Name')}>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('Members')} hint={t('Groups can be members of libraries – everyone in the group gets the role.')}>
          <div className="max-h-64 space-y-1 overflow-y-auto rounded-xl border border-border p-2">
            {users.map((u) => (
              <label
                key={u.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-2"
              >
                <input
                  type="checkbox"
                  checked={members.includes(u.id)}
                  onChange={(e) => setMembers((m) => (e.target.checked ? [...m, u.id] : m.filter((x) => x !== u.id)))}
                />
                {u.displayName || u.username}
                {u.displayName && <span className="text-muted">({u.username})</span>}
              </label>
            ))}
          </div>
        </Field>
      </div>
    </Modal>
  );
}

export function UsersTab() {
  const toast = useToast();
  const confirm = useConfirm();
  const { session } = useSession();
  const users = useAsync((signal) => get<UserInfo[]>('/api/users', signal), []);
  const groups = useAsync((signal) => get<GroupInfo[]>('/api/groups', signal), []);
  const [editUser, setEditUser] = useState<UserInfo | null | 'new'>(null);
  const [editGroup, setEditGroup] = useState<GroupInfo | null | 'new'>(null);
  const reload = () => {
    void users.reload();
    void groups.reload();
  };
  const toggleDisabled = async (u: UserInfo) => {
    try {
      await patch(`/api/users/${u.id}`, { disabled: !u.disabled });
      reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const remove = async (u: UserInfo) => {
    if (
      !(await confirm({
        title: t('Delete {name}?', { name: u.username }),
        message: t('The account, its API keys and its library memberships are removed.'),
        confirmLabel: t('Delete'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/users/${u.id}`);
      toast.success(t('User deleted'));
      reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const removeGroup = async (g: GroupInfo) => {
    if (
      !(await confirm({
        title: t('Delete the group {name}?', { name: g.name }),
        message: t('Its library memberships are removed as well.'),
        confirmLabel: t('Delete'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/groups/${g.id}`);
      reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  if (users.error) return <Alert tone="danger">{users.error}</Alert>;
  const userList = users.data ?? [];
  const groupList = groups.data ?? [];
  return (
    <div className="space-y-6">
      <Card
        title={t('Users')}
        icon={<Users className="size-4" />}
        description={t('Administrators manage Paperless-AI; members work with the documents of their libraries.')}
        actions={
          <Button size="sm" icon={<UserPlus className="size-4" />} onClick={() => setEditUser('new')}>
            {t('Add user')}
          </Button>
        }
        bodyClassName="p-0"
      >
        {!users.data ? (
          <Skeleton className="m-5 h-32" />
        ) : (
          <ul className="divide-y divide-border">
            {userList.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <Avatar name={u.displayName || u.username} src={u.avatarUrl} />
                <div className="min-w-0 flex-1">
                  <button type="button" className="font-medium text-fg hover:underline" onClick={() => setEditUser(u)}>
                    {u.displayName || u.username}
                  </button>
                  {u.displayName && <span className="ml-2 text-sm text-muted">{u.username}</span>}
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {u.role === 'admin' && (
                      <Badge tone="accent">
                        <ShieldCheck className="mr-1 inline size-3" />
                        {t('Administrator')}
                      </Badge>
                    )}
                    {u.disabled && <Badge tone="danger">{t('Disabled')}</Badge>}
                    {u.sso && <Badge tone="info">SSO</Badge>}
                    {u.twoFactor && <Badge tone="success">2FA</Badge>}
                    {u.groups.map((g) => (
                      <Badge key={g.id}>{g.name}</Badge>
                    ))}
                  </div>
                </div>
                <span className="text-xs text-muted">{t('since {date}', { date: formatDate(u.createdAt) })}</span>
                {session?.user?.id !== u.id && (
                  <>
                    <IconButton label={u.disabled ? t('Enable') : t('Disable')} onClick={() => toggleDisabled(u)}>
                      <Ban className="size-4" />
                    </IconButton>
                    <IconButton label={t('Delete')} onClick={() => remove(u)}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card
        title={t('Groups')}
        description={t(
          'Give a group a role in a library and everyone in it gets access. Groups from single sign-on are kept in sync on every sign-in.',
        )}
        actions={
          <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditGroup('new')}>
            {t('Add group')}
          </Button>
        }
        bodyClassName="p-0"
      >
        {groupList.length === 0 ? (
          <div className="p-5 text-sm text-muted">{t('No groups yet.')}</div>
        ) : (
          <ul className="divide-y divide-border">
            {groupList.map((g) => (
              <li key={g.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    className="font-medium text-fg hover:underline disabled:no-underline"
                    disabled={g.sso}
                    onClick={() => setEditGroup(g)}
                  >
                    {g.name}
                  </button>
                  {g.sso && (
                    <Badge tone="info" className="ml-2">
                      SSO
                    </Badge>
                  )}
                  <div className="text-xs text-muted">
                    {g.members.length === 1
                      ? t('{n} member', { n: g.members.length })
                      : t('{n} members', { n: g.members.length })}
                    :{' '}
                    {g.members
                      .map((m) => userList.find((u) => u.id === m)?.username)
                      .filter(Boolean)
                      .join(', ') || '–'}
                  </div>
                </div>
                <IconButton label={t('Delete')} onClick={() => removeGroup(g)}>
                  <Trash2 className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editUser && (
        <UserModal
          user={editUser === 'new' ? null : editUser}
          groups={groupList}
          onClose={() => setEditUser(null)}
          onSaved={reload}
          onAvatarChanged={reload}
        />
      )}
      {editGroup && (
        <GroupModal
          group={editGroup === 'new' ? null : editGroup}
          users={userList}
          onClose={() => setEditGroup(null)}
          onSaved={reload}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- API keys

function NewKeyModal({
  onClose,
  onCreated,
  isAdmin,
  libraries,
}: {
  onClose: () => void;
  onCreated: () => void;
  isAdmin: boolean;
  libraries: LibraryInfo[];
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiScope[]>(['read']);
  const [libraryIds, setLibraryIds] = useState<number[]>([]);
  const [days, setDays] = useState('');
  const [rate, setRate] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    try {
      const res = await post<{ key: string }>('/api/me/api-keys', {
        name: name.trim(),
        scopes,
        libraryIds: libraryIds.length ? libraryIds : null,
        expiresInDays: days ? Number(days) : null,
        rateLimit: rate ? Number(rate) : null,
      });
      setKey(res.key);
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={key ? t('Your new API key') : t('New API key')}
      footer={
        key ? (
          <Button variant="primary" onClick={onClose}>
            {t('Done')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t('Cancel')}
            </Button>
            <Button variant="primary" loading={busy} disabled={!name.trim() || !scopes.length} onClick={create}>
              {t('Create key')}
            </Button>
          </>
        )
      }
    >
      {key ? (
        <div className="space-y-3">
          <Alert tone="warn">{t('Copy the key now – it is shown only once.')}</Alert>
          <div className="flex gap-2">
            <Input readOnly value={key} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <Button
              icon={<Copy className="size-4" />}
              onClick={() =>
                navigator.clipboard.writeText(key).then(
                  () => toast.success(t('Copied')),
                  () => toast.error(t('Copying failed')),
                )
              }
            >
              {t('Copy')}
            </Button>
          </div>
          <p className="text-xs text-muted">
            {tr('Send it in the {header} header, as {bearer} or – for apps made for Paperless-ngx – as {token}.', {
              header: <code className="kbd">x-api-key</code>,
              bearer: <code className="kbd">Authorization: Bearer …</code>,
              token: <code className="kbd">Authorization: Token …</code>,
            })}
          </p>
          {scopes.includes('mcp') && <McpSetup apiKey={key} />}
        </div>
      ) : (
        <div className="space-y-4">
          {error && <Alert tone="danger">{error}</Alert>}
          <Field label={t('Name')} hint={t('What uses the key – e.g. “Scanner”, “Browser extension”.')}>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field
            label={t('Permissions')}
            hint={t('A key can never do more than your own account – in each library, your role there applies too.')}
          >
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {PRESETS.map((p) => (
                  <Button
                    key={p.label}
                    size="sm"
                    variant={
                      p.scopes.length === scopes.length && p.scopes.every((s) => scopes.includes(s)) ? 'subtle' : 'secondary'
                    }
                    onClick={() => setScopes(p.scopes)}
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
              {SCOPE_GROUPS.map((g) => {
                const shown = g.scopes.filter((s) => API_SCOPES.includes(s) && (s !== 'admin' || isAdmin));
                if (!shown.length) return null;
                return (
                  <div key={g.label}>
                    <div className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{g.label}</div>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {shown.map((s) => (
                        <div key={s} className="flex items-start gap-2 text-sm">
                          <input
                            id={`scope-${s}`}
                            type="checkbox"
                            className="mt-1"
                            aria-describedby={`scope-${s}-hint`}
                            checked={scopes.includes(s)}
                            onChange={(e) => setScopes((x) => (e.target.checked ? [...x, s] : x.filter((y) => y !== s)))}
                          />
                          <div>
                            <label htmlFor={`scope-${s}`}>{SCOPE_LABEL[s]}</label>
                            <span id={`scope-${s}-hint`} className="block text-xs text-muted">
                              {SCOPE_HINT[s]}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </Field>
          {libraries.length > 1 && (
            <Field
              label={t('Libraries')}
              hint={t(
                'None ticked: all your libraries. Ticked: the key only sees these – and uploads without a library (scanner, phone, WebDAV root) go to the first of them, or to your default library if it is one of them.',
              )}
            >
              <div className="grid gap-1.5 sm:grid-cols-2">
                {libraries.map((l) => (
                  <label key={l.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={libraryIds.includes(l.id)}
                      onChange={(e) => setLibraryIds((x) => (e.target.checked ? [...x, l.id] : x.filter((y) => y !== l.id)))}
                    />
                    {l.name}
                  </label>
                ))}
              </div>
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Expires after (days)')} hint={t('Empty: never.')}>
              <Input type="number" min={1} value={days} onChange={(e) => setDays(e.target.value)} />
            </Field>
            <Field label={t('Requests per minute')} hint={t('Empty: no limit. Above it the key gets “429 Too many requests”.')}>
              <Input type="number" min={1} max={100000} value={rate} onChange={(e) => setRate(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
    </Modal>
  );
}

export function ApiKeysCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const { session } = useSession();
  const keys = useAsync((signal) => get<ApiKeyInfo[]>('/api/me/api-keys', signal), []);
  // Built-in archive: the libraries the user belongs to (a key can be limited to some of them).
  const withLibraries = Boolean(session?.archive?.capabilities.libraries);
  const libraries = useAsync(
    (signal) => (withLibraries ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [withLibraries],
  );
  const memberOf = (libraries.data ?? []).filter((l) => l.role !== null).sort((a, b) => a.id - b.id);
  const libraryName = (id: number) => memberOf.find((l) => l.id === id)?.name ?? `#${id}`;
  const [creating, setCreating] = useState(false);
  const revoke = async (k: ApiKeyInfo) => {
    if (
      !(await confirm({
        title: t('Revoke “{name}”?', { name: k.name }),
        message: t('Everything using the key loses access at once.'),
        confirmLabel: t('Revoke'),
        danger: true,
      }))
    )
      return;
    try {
      await del(`/api/me/api-keys/${k.id}`);
      void keys.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const active = (keys.data ?? []).filter((k) => !k.revoked);
  return (
    <Card
      title={t('Your API keys')}
      icon={<KeyRound className="size-4" />}
      description={t('Personal keys for scripts, scanners and apps – each with its own permissions.')}
      actions={
        <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
          {t('New key')}
        </Button>
      }
      bodyClassName="p-0"
    >
      {keys.error && <Alert tone="danger">{keys.error}</Alert>}
      {!keys.data ? (
        <Skeleton className="m-5 h-16" />
      ) : active.length === 0 ? (
        <div className="p-5 text-sm text-muted">{t('No keys yet.')}</div>
      ) : (
        <ul className="divide-y divide-border">
          {active.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{k.name}</div>
                <div className="text-xs text-muted">
                  <code>pai_{k.prefix}_…</code> · {t('used {time}', { time: timeAgo(k.lastUsedAt) })}
                  {k.expiresAt ? ` · ${t('expires {date}', { date: formatDate(k.expiresAt) })}` : ''}
                  {k.rateLimit ? ` · ${t('{n} requests/min', { n: k.rateLimit })}` : ''}
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {k.scopes.map((s) => (
                    <Badge key={s} tone={s === 'admin' ? 'warn' : 'neutral'}>
                      {SCOPE_LABEL[s]}
                    </Badge>
                  ))}
                  {k.libraryIds?.map((id) => (
                    <Badge key={`lib-${id}`} tone="info">
                      {libraryName(id)}
                    </Badge>
                  ))}
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => revoke(k)}>
                {t('Revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {creating && (
        <NewKeyModal
          isAdmin={session?.user?.role === 'admin'}
          libraries={memberOf}
          onClose={() => setCreating(false)}
          onCreated={() => void keys.reload()}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- audit log

const ACTION_LABEL: Record<string, string> = {
  'user.created': t('created the user'),
  'user.deleted': t('deleted the user'),
  'user.role_changed': t('changed the role of'),
  'user.disabled': t('disabled'),
  'user.enabled': t('enabled'),
  'user.password_reset': t('set a new password for'),
  'group.created': t('created the group'),
  'group.changed': t('changed the group'),
  'group.deleted': t('deleted the group'),
  'apikey.created': t('created the API key'),
  'apikey.revoked': t('revoked the API key'),
  'apikey.legacy_regenerated': t('generated a new global API key'),
  'settings.saved': t('saved the settings'),
  'library.created': t('created the library'),
  'library.changed': t('changed the library'),
  'library.deleted': t('deleted the library'),
  'library.members_changed': t('changed the members of'),
  'document.shared': t('created a share link for'),
  'document.share_revoked': t('revoked a share link of'),
};

export function AuditLogCard() {
  const [before, setBefore] = useState<number | null>(null);
  const log = useAsync(
    (signal) => get<AuditEntryInfo[]>(`/api/audit-log?limit=100${before ? `&before=${before}` : ''}`, signal),
    [before],
  );
  return (
    <Card
      title={t('Audit log')}
      icon={<ScrollText className="size-4" />}
      description={t('Who changed users, groups, libraries, keys and settings.')}
      bodyClassName="p-0"
    >
      {log.error && (
        <div className="p-5">
          <Alert tone="danger">{log.error}</Alert>
        </div>
      )}
      {!log.data ? (
        <Skeleton className="m-5 h-40" />
      ) : log.data.length === 0 ? (
        <EmptyState title={t('Nothing recorded yet')} />
      ) : (
        <>
          <ul className="divide-y divide-border text-sm">
            {log.data.map((e) => {
              const name =
                typeof e.details.username === 'string'
                  ? e.details.username
                  : typeof e.details.name === 'string'
                    ? e.details.name
                    : (e.target ?? '');
              return (
                <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 px-5 py-2.5">
                  <span className="text-xs text-muted tabular-nums">{formatDate(e.at, true)}</span>
                  <span className="font-medium">{e.actor}</span>
                  <span className="text-muted">{ACTION_LABEL[e.action] ?? e.action}</span>
                  {name && <span>{name}</span>}
                  {typeof e.details.role === 'string' && <Badge>{e.details.role}</Badge>}
                </li>
              );
            })}
          </ul>
          {log.data.length === 100 && (
            <div className="border-t border-border p-3 text-center">
              <Button size="sm" variant="ghost" onClick={() => setBefore(log.data![log.data!.length - 1].id)}>
                {t('Older entries')}
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
