/**
 * Settings → Archive & connection (built-in archive): storage, intake limits, trash, and the health of the store.
 */
import { useEffect, useState } from 'react';
import {
  Archive,
  Download,
  FileSpreadsheet,
  Globe,
  HardDrive,
  Mail,
  RotateCcw,
  ScanBarcode,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Input, NumberInput, Select, Skeleton, Switch, TagInput, useToast } from './ui';
import type { Config, Locked } from './settingsForms';
import { FolderViewCard } from './folderViewCard';
import { MailOAuthCard } from './mailOAuthCard';
import type { ExportResult } from '@shared/migration';
import type { LibraryInfo, OfficeStatus } from '@shared/api';
import { errorMessage, get, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, formatNumber } from '../lib/format';
import { t, tr } from '../lib/i18n';

interface ArchiveStatus {
  storageDir: string;
  storeId: string;
  documents: number;
  trash: number;
  files: { c: number; bytes: number };
  libraries: number;
  quickCheck: string | null;
  quickCheckAt: number | null;
  corruptFiles: string[];
  watchFolderProblem: string | null;
}

function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function ArchiveSection({
  draft,
  set,
  locked,
  dirty = false,
}: {
  draft: Config;
  set: (path: string, value: unknown) => void;
  locked: Locked;
  dirty?: boolean;
}) {
  const toast = useToast();
  const b = draft.archive.builtin;
  const status = useAsync((signal) => get<ArchiveStatus>('/api/archive/status', signal), []);
  const libraries = useAsync((signal) => get<LibraryInfo[]>('/api/libraries', signal), []);
  const libraryList = [...(libraries.data ?? [])].sort((x, y) => x.id - y.id);
  const [running, setRunning] = useState(false);
  const runMaintenance = async () => {
    setRunning(true);
    try {
      const r = await post<{ purged: number; blobsRemoved: number; orphanFiles: number; verified: number; corrupt: string[] }>(
        '/api/archive/maintenance',
      );
      toast.success(
        t('Maintenance done: {purged} purged, {cleaned} file(s) cleaned up, {verified} verified', {
          purged: r.purged,
          cleaned: r.blobsRemoved + r.orphanFiles,
          verified: r.verified,
        }),
      );
      if (r.corrupt.length) toast.error(t('{n} file(s) are missing or damaged', { n: r.corrupt.length }));
      await status.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRunning(false);
    }
  };
  const s = status.data;
  return (
    <div className="space-y-6">
      <Card title={t('Storage')} icon={<HardDrive className="size-4" />}>
        <div className="space-y-4">
          <Field
            label={t('File storage')}
            hint={t('Empty: data/library. Changing it does not move existing files – copy them over first.')}
            locked={locked['archive.builtin.storageDir']}
          >
            <Input
              value={b.storageDir}
              onChange={(e) => set('archive.builtin.storageDir', e.target.value)}
              placeholder="data/library"
              disabled={Boolean(locked['archive.builtin.storageDir'])}
            />
          </Field>
          <Field label={t('Largest file (MB)')} locked={locked['archive.builtin.maxUploadMb']}>
            <NumberInput
              value={b.maxUploadMb}
              min={1}
              max={4096}
              onChange={(v) => set('archive.builtin.maxUploadMb', v)}
              disabled={Boolean(locked['archive.builtin.maxUploadMb'])}
            />
          </Field>
          <Field label={t('Days in the trash')} hint={t('Default for new libraries; each library can have its own.')}>
            <NumberInput value={b.trashDays} min={1} max={3650} onChange={(v) => set('archive.builtin.trashDays', v)} />
          </Field>
          <Switch
            checked={b.membersCreateLibraries}
            onChange={(v) => set('archive.builtin.membersCreateLibraries', v)}
            label={t('Members may create libraries')}
            description={t('Otherwise only administrators can.')}
          />
          <Switch
            checked={b.shareLinks}
            onChange={(v) => set('archive.builtin.shareLinks', v)}
            label={t('Share links')}
            description={t(
              'Editors can give a document to people without an account: a secret, public link, ending after a time or valid until revoked. Off: no new links, and existing ones stop working.',
            )}
            locked={locked['archive.builtin.shareLinks']}
          />
        </div>
      </Card>

      <Card title={t('Watch folder')} icon={<Archive className="size-4" />}>
        <div className="space-y-4">
          <Field
            label={t('Folder')}
            hint={t(
              'Empty: off. A folder of its own (e.g. a mounted /consume) – not the data directory or the file storage: everything in the folder is imported and removed.',
            )}
            locked={locked['archive.builtin.consumeDir']}
          >
            <Input
              value={b.consumeDir}
              onChange={(e) => set('archive.builtin.consumeDir', e.target.value)}
              placeholder="/consume"
              disabled={Boolean(locked['archive.builtin.consumeDir'])}
            />
          </Field>
          {s?.watchFolderProblem && <Alert tone="danger">{s.watchFolderProblem}</Alert>}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Library')} hint={t('Where the files go (unless a subfolder names another library).')}>
              <Select value={b.consumeLibrary} onChange={(e) => set('archive.builtin.consumeLibrary', Number(e.target.value))}>
                <option value={0}>
                  {libraryList[0] ? t('The oldest library ({name})', { name: libraryList[0].name }) : t('The oldest library')}
                </option>
                {libraryList.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={t('Subfolders')}
              hint={
                b.consumeSubfolders === 'library'
                  ? t('Family/Taxes/scan.pdf → library “Family”, tag “Taxes”')
                  : b.consumeSubfolders === 'tags'
                    ? t('Taxes/scan.pdf → tag “Taxes”')
                    : t('Files in subfolders are taken, the folder names are not used')
              }
            >
              <Select value={b.consumeSubfolders} onChange={(e) => set('archive.builtin.consumeSubfolders', e.target.value)}>
                <option value="tags">{t('Become tags')}</option>
                <option value="library">{t('First one is the library, the rest tags')}</option>
                <option value="ignore">{t('Ignored')}</option>
              </Select>
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('Check every (seconds)')}>
              <NumberInput
                value={b.consumePollSeconds}
                min={2}
                max={3600}
                onChange={(v) => set('archive.builtin.consumePollSeconds', v)}
              />
            </Field>
            <Field label={t('Afterwards')}>
              <Select value={b.consumeAfter} onChange={(e) => set('archive.builtin.consumeAfter', e.target.value)}>
                <option value="delete">{t('Delete the file')}</option>
                <option value="move">{t('Move it to .done/')}</option>
              </Select>
            </Field>
          </div>
          <Switch
            checked={b.consumeStack}
            onChange={(v) => set('archive.builtin.consumeStack', v)}
            label={t('Stack without separator sheets')}
            description={t(
              'Files with several pages are read, not analysed, and wait in the inbox to be split. A single page is analysed as usual.',
            )}
          />
          <Switch
            checked={b.webdav}
            onChange={(v) => set('archive.builtin.webdav', v)}
            label={t('WebDAV inbox')}
            description={t('Scanners and apps can save to /dav/inbox/ (user name + an API key with the upload permission).')}
          />
          <Field
            label={t('Check e-mail accounts every (minutes)')}
            hint={t(
              'The accounts are set up per library (Libraries → E-mail). New documents are analysed as soon as they arrive.',
            )}
            locked={locked['archive.builtin.mailPollMinutes']}
            className="sm:max-w-xs"
          >
            <NumberInput
              value={b.mailPollMinutes}
              min={1}
              max={1440}
              disabled={Boolean(locked['archive.builtin.mailPollMinutes'])}
              onChange={(v) => set('archive.builtin.mailPollMinutes', v)}
            />
          </Field>
        </div>
      </Card>

      <BarcodeCard draft={draft} set={set} locked={locked} />

      <MailOAuthCard draft={draft} set={set} locked={locked} />

      <OfficeCard draft={draft} set={set} locked={locked} />

      <FolderViewCard draft={draft} set={set} locked={locked} dirty={dirty} />

      <ExportCard />

      <Card
        title={t('Health')}
        icon={<ShieldCheck className="size-4" />}
        actions={
          <Button size="sm" icon={<Wrench className="size-4" />} loading={running} onClick={runMaintenance}>
            {t('Run maintenance now')}
          </Button>
        }
      >
        {status.error && <Alert tone="danger">{status.error}</Alert>}
        {!s ? (
          <Skeleton className="h-20" />
        ) : (
          <div className="space-y-3 text-sm">
            <div className="grid gap-3 sm:grid-cols-4">
              <div>
                <div className="text-xs text-muted">{t('Documents')}</div>
                <div className="font-semibold">{formatNumber(s.documents)}</div>
              </div>
              <div>
                <div className="text-xs text-muted">{t('In the trash')}</div>
                <div className="font-semibold">{formatNumber(s.trash)}</div>
              </div>
              <div>
                <div className="text-xs text-muted">{t('Files')}</div>
                <div className="font-semibold">
                  {formatNumber(s.files.c)} · {bytes(s.files.bytes)}
                </div>
              </div>
              <div>
                <div className="text-xs text-muted">{t('Libraries')}</div>
                <div className="font-semibold">{formatNumber(s.libraries)}</div>
              </div>
            </div>
            <div className="text-xs text-muted">
              {tr('Store: {dir} · id {id}', { dir: <code>{s.storageDir}</code>, id: s.storeId.slice(0, 8) })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {t('Database check:')}{' '}
              {s.quickCheck === null ? (
                <Badge>{t('not run yet')}</Badge>
              ) : s.quickCheck === 'ok' ? (
                <Badge tone="success">{t('ok')}</Badge>
              ) : (
                <Badge tone="danger">{s.quickCheck}</Badge>
              )}
              {s.quickCheckAt && <span className="text-xs text-muted">{formatDate(s.quickCheckAt, true)}</span>}
            </div>
            {s.corruptFiles.length > 0 && (
              <Alert tone="danger">
                {t('{n} file(s) are missing or damaged – restore them from your backup.', { n: s.corruptFiles.length })}
              </Alert>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

/** Office documents: the optional converter (LibreOffice as WebAssembly, downloaded on first use). */
function OfficeCard({ draft, set, locked }: { draft: Config; set: (path: string, value: unknown) => void; locked: Locked }) {
  const toast = useToast();
  const o = draft.archive.builtin.office;
  const status = useAsync((signal) => get<OfficeStatus>('/api/archive/office', signal), []);
  const s = status.data;
  const { reload } = status;
  // Unsaved: the saved state differs from the switch (until the settings are saved).
  const unsaved = Boolean(s) && s!.enabled !== o.enabled;
  // Follow the download while it runs and the switch once it is saved; the memory while it is loaded.
  const every =
    s?.state === 'downloading' || s?.state === 'installing' || s?.starting || unsaved
      ? 1500
      : s?.loaded || s?.keepLoaded
        ? 5000
        : null;
  useEffect(() => {
    if (!every) return;
    const timer = setInterval(() => void reload(), every);
    return () => clearInterval(timer);
  }, [every, reload]);
  const install = async () => {
    try {
      await post('/api/archive/office/install');
      await reload();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const lockedSwitch = locked['archive.builtin.office.enabled'];
  return (
    <Card title={t('Office documents')} icon={<FileSpreadsheet className="size-4" />}>
      <div className="space-y-4">
        <Switch
          checked={o.enabled}
          onChange={(v) => set('archive.builtin.office.enabled', v)}
          locked={lockedSwitch}
          disabled={Boolean(lockedSwitch)}
          label={t('Accept Office documents')}
          description={t(
            'Switching it on downloads LibreOffice once (~80 MB, ~250 MB on disk in data/office). While it converts it needs about 1.3 GB of memory; it is unloaded again when idle. HTML pages and e-mails are then kept as PDF as well.',
          )}
        />
        {unsaved && (
          <Alert tone="info">
            {o.enabled
              ? t('Save the settings to download and use the converter.')
              : t('Save the settings to switch off the converter.')}
          </Alert>
        )}
        {s && s.enabled && (
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              {t('Converter:')}{' '}
              {s.state === 'ready' ? (
                <Badge tone="success">{t('ready')}</Badge>
              ) : s.state === 'downloading' ? (
                <Badge tone="info">{t('downloading')}</Badge>
              ) : s.state === 'installing' ? (
                <Badge tone="info">{t('installing')}</Badge>
              ) : s.state === 'failed' ? (
                <Badge tone="danger">{t('not installed')}</Badge>
              ) : (
                <Badge>{t('not installed yet')}</Badge>
              )}
              <span className="text-xs text-muted">
                {t('LibreOffice (converter {version})', { version: s.version })}
                {s.state === 'ready' &&
                  (s.starting
                    ? ` · ${s.memoryMb ? t('starting ({mb} MB so far)', { mb: formatNumber(s.memoryMb) }) : t('starting')}`
                    : s.loaded
                      ? ` · ${s.memoryMb ? t('loaded, uses {mb} MB of memory', { mb: formatNumber(s.memoryMb) }) : t('loaded, uses some of memory')}`
                      : ` · ${s.lastMemoryMb ? t('not loaded, uses no memory ({mb} MB while loaded)', { mb: formatNumber(s.lastMemoryMb) }) : t('not loaded, uses no memory')}`)}
                {s.lastStartMs !== null && ` · ${t('start took {seconds} s', { seconds: (s.lastStartMs / 1000).toFixed(1) })}`}
                {s.conversions > 0 &&
                  ` · ${s.lastMs !== null ? t('{n} conversion(s), last {seconds} s', { n: formatNumber(s.conversions), seconds: (s.lastMs / 1000).toFixed(1) }) : t('{n} conversion(s)', { n: formatNumber(s.conversions) })}`}
                {s.failures > 0 && ` · ${t('{n} failed', { n: formatNumber(s.failures) })}`}
              </span>
            </div>
            {s.state === 'downloading' && s.total ? (
              <div
                className="h-2 overflow-hidden rounded-full bg-surface-2 ring-1 ring-border"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(((s.received ?? 0) / s.total) * 100)}
              >
                <div
                  className="h-full bg-accent transition-all"
                  style={{ width: `${Math.min(100, ((s.received ?? 0) / s.total) * 100)}%` }}
                />
              </div>
            ) : null}
            {s.error && s.state !== 'downloading' && s.state !== 'installing' && <Alert tone="danger">{s.error}</Alert>}
            {(s.state === 'failed' || s.state === 'not_installed') && (
              <Button size="sm" icon={<RotateCcw className="size-4" />} onClick={install}>
                {s.state === 'failed' ? t('Try again') : t('Download now')}
              </Button>
            )}
          </div>
        )}
        {o.enabled && (
          <Switch
            checked={o.idleMinutes === 0}
            onChange={(v) => set('archive.builtin.office.idleMinutes', v ? 0 : 5)}
            locked={locked['archive.builtin.office.idleMinutes']}
            disabled={Boolean(locked['archive.builtin.office.idleMinutes'])}
            label={t('Keep LibreOffice loaded')}
            description={
              s?.lastStartMs
                ? t(
                    'Loaded when Paperless-AI starts, so no Office document waits for it (its start took {seconds} s last time) – in exchange it keeps using about {mb} MB of memory all the time.',
                    {
                      seconds: (s.lastStartMs / 1000).toFixed(0),
                      mb: formatNumber(s?.memoryMb ?? s?.lastMemoryMb ?? 1300),
                    },
                  )
                : t(
                    'Loaded when Paperless-AI starts, so no Office document waits for it – in exchange it keeps using about {mb} MB of memory all the time.',
                    {
                      mb: formatNumber(s?.memoryMb ?? s?.lastMemoryMb ?? 1300),
                    },
                  )
            }
          />
        )}
        {o.enabled && (
          <div className="grid gap-4 sm:grid-cols-2">
            {o.idleMinutes > 0 && (
              <Field
                label={t('Unload after (minutes idle)')}
                hint={t('Gives the memory back between conversions.')}
                locked={locked['archive.builtin.office.idleMinutes']}
              >
                <NumberInput
                  value={o.idleMinutes}
                  min={1}
                  max={1440}
                  onChange={(v) => set('archive.builtin.office.idleMinutes', v)}
                  disabled={Boolean(locked['archive.builtin.office.idleMinutes'])}
                />
              </Field>
            )}
            <Field
              label={t('Longest conversion (seconds)')}
              hint={t('A conversion that takes longer is tried once more.')}
              locked={locked['archive.builtin.office.timeoutSeconds']}
            >
              <NumberInput
                value={o.timeoutSeconds}
                min={10}
                max={3600}
                onChange={(v) => set('archive.builtin.office.timeoutSeconds', v)}
                disabled={Boolean(locked['archive.builtin.office.timeoutSeconds'])}
              />
            </Field>
          </div>
        )}
      </div>
    </Card>
  );
}

/** Settings → Notifications: the mail server for workflow e-mails. */
export function NotificationsSection({
  draft,
  set,
  locked,
  dirty,
}: {
  draft: Config;
  set: (path: string, value: unknown) => void;
  locked: Locked;
  dirty: boolean;
}) {
  const toast = useToast();
  const s = draft.notifications.smtp;
  const [testing, setTesting] = useState(false);
  const field = (key: keyof Config['notifications']['smtp']) => `notifications.smtp.${key}`;
  const test = async () => {
    setTesting(true);
    try {
      await post('/api/settings/test-smtp');
      toast.success(t('The mail server accepted the connection'));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };
  return (
    <Card
      title={t('E-mail')}
      icon={<Mail className="size-4" />}
      actions={
        <Button
          size="sm"
          loading={testing}
          disabled={dirty || !s.host}
          onClick={() => void test()}
          title={dirty ? t('Save first') : undefined}
        >
          {t('Test connection')}
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('Mail server (SMTP)')} locked={locked[field('host')]}>
          <Input
            value={s.host}
            placeholder="smtp.example.com"
            disabled={Boolean(locked[field('host')])}
            onChange={(e) => set(field('host'), e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Port')} locked={locked[field('port')]}>
            <NumberInput
              value={s.port}
              min={1}
              max={65535}
              disabled={Boolean(locked[field('port')])}
              onChange={(v) => set(field('port'), v)}
            />
          </Field>
          <Field label={t('Security')} locked={locked[field('security')]}>
            <Select
              value={s.security}
              disabled={Boolean(locked[field('security')])}
              onChange={(e) => set(field('security'), e.target.value)}
            >
              <option value="starttls">STARTTLS</option>
              <option value="tls">TLS</option>
              <option value="none">{t('none (local relay)')}</option>
            </Select>
          </Field>
        </div>
        <Field label={t('User name')} locked={locked[field('username')]}>
          <Input
            value={s.username}
            autoComplete="off"
            disabled={Boolean(locked[field('username')])}
            onChange={(e) => set(field('username'), e.target.value)}
          />
        </Field>
        <Field label={t('Password')} locked={locked[field('password')]}>
          <Input
            type="password"
            autoComplete="new-password"
            value={s.password}
            disabled={Boolean(locked[field('password')])}
            onChange={(e) => set(field('password'), e.target.value)}
          />
        </Field>
        <Field
          label={t('Sender')}
          hint={t('e.g. {example}', { example: 'Paperless-AI <archive@example.com>' })}
          className="sm:col-span-2"
          locked={locked[field('from')]}
        >
          <Input value={s.from} disabled={Boolean(locked[field('from')])} onChange={(e) => set(field('from'), e.target.value)} />
        </Field>
      </div>
    </Card>
  );
}

/** Where the HTTP request step of workflows may connect (Settings → Notifications). */
export function WorkflowNetworkCard({
  draft,
  set,
  locked,
}: {
  draft: Config;
  set: (path: string, value: unknown) => void;
  locked: Locked;
}) {
  const w = draft.workflows;
  return (
    <Card title={t('Workflows: network access')} icon={<Globe className="size-4" />}>
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {t(
            'Where the step “Send an HTTP request” of workflows may connect. Link-local and reserved addresses (such as cloud metadata services) are never reachable.',
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Allowed addresses')} locked={locked['workflows.httpAccess']}>
            <Select
              value={w.httpAccess}
              disabled={Boolean(locked['workflows.httpAccess'])}
              onChange={(e) => set('workflows.httpAccess', e.target.value)}
            >
              <option value="public">{t('Internet only (public addresses)')}</option>
              <option value="private">{t('Local network only (and this server)')}</option>
              <option value="all">{t('Internet and local network')}</option>
              <option value="off">{t('None (HTTP requests are turned off)')}</option>
            </Select>
          </Field>
          <Field
            label={t('Only these hosts (optional)')}
            hint={t('e.g. {example}. Empty: every host of the allowed addresses.', {
              example: 'api.example.com, *.example.org, 192.168.1.20',
            })}
            locked={locked['workflows.httpAllowedHosts']}
          >
            <TagInput
              value={w.httpAllowedHosts}
              disabled={Boolean(locked['workflows.httpAllowedHosts'])}
              onChange={(hosts) => set('workflows.httpAllowedHosts', hosts)}
            />
          </Field>
        </div>
      </div>
    </Card>
  );
}

function ExportCard() {
  const toast = useToast();
  const [format, setFormat] = useState<'ngx' | 'plain'>('plain');
  const [directory, setDirectory] = useState('');
  const [checksums, setChecksums] = useState<'sha256' | 'md5'>('sha256');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      const r = await post<ExportResult>('/api/archive/export', { format, directory: directory.trim() || undefined, checksums });
      setResult(r);
      toast.success(t('{n} document(s) exported', { n: r.documents }));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={t('Export')} icon={<Download className="size-4" />}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Format')}>
            <Select value={format} onChange={(e) => setFormat(e.target.value as 'ngx' | 'plain')}>
              <option value="plain">{t('Folders library/correspondent/year + metadata.json/.csv')}</option>
              <option value="ngx">Paperless-ngx (document_importer)</option>
            </Select>
          </Field>
          <Field
            label={t('Directory on the server')}
            hint={t(
              'Below data/exports (a name is enough) or below PAPERLESS_AI_EXPORT_DIR. Empty: data/exports/<format>-<time>. Must be empty.',
            )}
          >
            <Input value={directory} placeholder="/exports/archive" onChange={(e) => setDirectory(e.target.value)} />
          </Field>
          {format === 'ngx' && (
            <Field
              label={t('Checksums')}
              hint={t('As the target Paperless-ngx computes them – its sanity check compares them with the files.')}
            >
              <Select value={checksums} onChange={(e) => setChecksums(e.target.value as 'sha256' | 'md5')}>
                <option value="sha256">{t('SHA-256 (current Paperless-ngx)')}</option>
                <option value="md5">{t('MD5 (older Paperless-ngx)')}</option>
              </Select>
            </Field>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button loading={busy} onClick={() => void run()}>
            {t('Export now')}
          </Button>
          <a className="text-sm text-accent hover:underline" href="/migration">
            {t('Migration from Paperless-ngx')}
          </a>
        </div>
        {result && (
          <Alert tone="success">
            {tr('{documents} document(s), {files} file(s), {size} in {directory}', {
              documents: result.documents,
              files: result.files,
              size: bytes(result.bytes),
              directory: <code>{result.directory}</code>,
            })}
          </Alert>
        )}
        {result && result.problems.length > 0 && (
          <Alert tone="danger" title={t('{n} file(s) of the archive are missing or damaged', { n: result.problems.length })}>
            {t(
              'A missing file cannot be exported, a damaged one was exported as it is. Take these files from a backup or upload them again.',
            )}
            <ul className="mt-1 list-disc pl-5">
              {result.problems.slice(0, 10).map((p, i) => (
                <li key={i}>
                  #{p.documentId} {p.title} ({p.problem === 'missing' ? t('file missing') : t('file damaged')})
                </li>
              ))}
              {result.problems.length > 10 && <li>…</li>}
            </ul>
          </Alert>
        )}
      </div>
    </Card>
  );
}

/** Barcodes on scans, as in Paperless-ngx: separator pages, ASN and TAG barcodes. */
function BarcodeCard({ draft, set, locked }: { draft: Config; set: (path: string, value: unknown) => void; locked: Locked }) {
  const bc = draft.archive.builtin.barcodes;
  const p = (k: string) => `archive.builtin.barcodes.${k}`;
  const lock = (k: string) => Boolean(locked[p(k)]);
  return (
    <Card title={t('Barcodes')} icon={<ScanBarcode className="size-4" />}>
      <div className="space-y-4">
        <Switch
          checked={bc.split}
          onChange={(v) => set(p('split'), v)}
          locked={locked[p('split')]}
          label={t('Split at separator pages')}
          description={t('Scan a whole stack at once: a sheet with this barcode between two documents starts the next one.')}
        />
        {bc.split && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t('Text of the separator barcode')}
              hint={t('PATCHT is the patch code sheet of Paperless-ngx.')}
              locked={locked[p('separator')]}
            >
              <Input
                value={bc.separator}
                onChange={(e) => set(p('separator'), e.target.value)}
                disabled={lock('separator')}
                className="font-mono"
              />
            </Field>
            <Field label={t('Separator pages')} locked={locked[p('keepSeparatorPages')]}>
              <Select
                value={bc.keepSeparatorPages ? 'keep' : 'remove'}
                onChange={(e) => set(p('keepSeparatorPages'), e.target.value === 'keep')}
                disabled={lock('keepSeparatorPages')}
              >
                <option value="remove">{t('Removed')}</option>
                <option value="keep">{t('Kept as the first page of the next document')}</option>
              </Select>
            </Field>
          </div>
        )}
        <Switch
          checked={bc.asn}
          onChange={(v) => set(p('asn'), v)}
          locked={locked[p('asn')]}
          label={t('Archive serial numbers (ASN)')}
          description={
            bc.split
              ? t(
                  'A label like “{prefix}00042” sets the archive serial number 42 – and starts a new document. An ASN that another document has is not used (a note says so).',
                  { prefix: bc.asnPrefix },
                )
              : t(
                  'A label like “{prefix}00042” sets the archive serial number 42. An ASN that another document has is not used (a note says so).',
                  { prefix: bc.asnPrefix },
                )
          }
        />
        {bc.asn && (
          <Field label={t('ASN prefix')} className="sm:max-w-xs" locked={locked[p('asnPrefix')]}>
            <Input
              value={bc.asnPrefix}
              onChange={(e) => set(p('asnPrefix'), e.target.value)}
              disabled={lock('asnPrefix')}
              className="font-mono"
            />
          </Field>
        )}
        <Switch
          checked={bc.tags}
          onChange={(v) => set(p('tags'), v)}
          locked={locked[p('tags')]}
          label={t('Tags')}
          description={t('A barcode like “{prefix}Invoice” adds the tag “Invoice”.', { prefix: bc.tagPrefix })}
        />
        {bc.tags && (
          <Field label={t('Tag prefix')} className="sm:max-w-xs" locked={locked[p('tagPrefix')]}>
            <Input
              value={bc.tagPrefix}
              onChange={(e) => set(p('tagPrefix'), e.target.value)}
              disabled={lock('tagPrefix')}
              className="font-mono"
            />
          </Field>
        )}
        {(bc.split || bc.asn || bc.tags) && (
          <Field
            label={t('Pages to read')}
            hint={t('0: all. Fewer pages are faster when the codes are always at the start.')}
            className="sm:max-w-xs"
            locked={locked[p('maxPages')]}
          >
            <NumberInput
              value={bc.maxPages}
              min={0}
              max={5000}
              onChange={(v) => set(p('maxPages'), v)}
              disabled={lock('maxPages')}
            />
          </Field>
        )}
      </div>
    </Card>
  );
}
