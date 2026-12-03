/**
 * Settings → Backup (#1076): the backups of this instance, "Back up now", and when and where they
 * are made: in a folder, or on a WebDAV server (Nextcloud, …). Restoring is part of the setup of a
 * fresh installation.
 */
import { useEffect, useState } from 'react';
import { DatabaseBackup, Lock, Plug } from 'lucide-react';
import type { BackupStatus, ConnectionTestResult } from '@shared/api';
import { Alert, Badge, Button, Card, Field, Input, NumberInput, Select, Skeleton, Switch, useToast } from './ui';
import { SecretInput, TestResult, useTest, type Config, type Locked } from './settingsForms';
import { errorMessage, get, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { formatDate, formatNumber } from '../lib/format';
import { t } from '../lib/i18n';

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

const WEEKDAYS = () => [t('Sunday'), t('Monday'), t('Tuesday'), t('Wednesday'), t('Thursday'), t('Friday'), t('Saturday')];

export function BackupSection({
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
  const b = draft.backup;
  const status = useAsync((signal) => get<BackupStatus>('/api/backup', signal), []);
  const s = status.data;
  const [starting, setStarting] = useState(false);
  const test = useTest();
  const path = (p: string) => `backup.${p}`;
  const webdav = b.target === 'webdav';

  // While a backup runs, its progress.
  const { reload } = status;
  useEffect(() => {
    if (!s?.running) return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [s?.running, reload]);

  const runNow = async () => {
    setStarting(true);
    try {
      await post('/api/backup/run');
      toast.success(t('Backup started'));
      await status.reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card
        title={t('Backups')}
        icon={<DatabaseBackup className="size-4" />}
        actions={
          <Button
            size="sm"
            loading={starting || Boolean(s?.running)}
            disabled={dirty || !s}
            title={dirty ? t('Save first') : undefined}
            onClick={() => void runNow()}
          >
            {t('Back up now')}
          </Button>
        }
      >
        {!s ? (
          <Skeleton className="h-24 rounded-xl" />
        ) : (
          <div className="space-y-4 text-sm">
            {s.lastError && (!s.lastSuccess || s.lastError.at > s.lastSuccess.at) && (
              <Alert tone="danger" title={t('The last backup failed ({date})', { date: formatDate(s.lastError.at) })}>
                {s.lastError.message}
              </Alert>
            )}
            {s.running && (
              <Alert tone="info">
                {s.progress?.phase === 'upload'
                  ? t('Uploading the backup: {done} of {total}', { done: bytes(s.progress.done), total: bytes(s.progress.total) })
                  : s.progress?.total
                    ? t('Backup running: {done} of {total} files', {
                        done: formatNumber(s.progress.done),
                        total: formatNumber(s.progress.total),
                      })
                    : t('Backup running…')}
              </Alert>
            )}
            {s.listError && (
              <Alert tone="warn" title={t('The backups on the WebDAV server could not be listed')}>
                {s.listError}
              </Alert>
            )}
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
              <dt className="text-muted">{t('Last backup')}</dt>
              <dd>
                {s.lastSuccess
                  ? t('{date}: {documents} documents, {size}', {
                      date: formatDate(s.lastSuccess.at),
                      documents: formatNumber(s.lastSuccess.documents ?? 0),
                      size: bytes(s.lastSuccess.bytes),
                    })
                  : t('none yet')}
                {s.lastSuccess?.missing ? (
                  <span className="text-warn"> · {t('{n} files of the archive were missing', { n: s.lastSuccess.missing })}</span>
                ) : null}
              </dd>
              <dt className="text-muted">{t('Next backup')}</dt>
              <dd>{s.nextRunAt ? formatDate(s.nextRunAt) : t('not scheduled')}</dd>
              <dt className="text-muted">{s.target === 'webdav' ? t('WebDAV folder') : t('Folder')}</dt>
              <dd className="font-mono text-xs break-all">{s.dir || '–'}</dd>
            </dl>
            {s.backups.length > 0 && (
              <ul className="divide-y divide-border rounded-xl border border-border" aria-label={t('Backup files')}>
                {s.backups.map((f) => (
                  <li key={f.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{f.name}</span>
                    {f.encrypted && (
                      <Badge tone="neutral">
                        <Lock className="mr-1 inline size-3" />
                        {t('encrypted')}
                      </Badge>
                    )}
                    <span className="text-xs text-muted">{bytes(f.bytes)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      <Card title={t('Schedule and storage')}>
        <div className="space-y-5">
          <Switch
            label={t('Back up on a schedule')}
            checked={b.enabled}
            locked={locked[path('enabled')]}
            onChange={(v) => set(path('enabled'), v)}
          />
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label={t('How often')} locked={locked[path('schedule')]}>
              <Select
                value={b.schedule}
                disabled={Boolean(locked[path('schedule')])}
                onChange={(e) => set(path('schedule'), e.target.value)}
              >
                <option value="daily">{t('Daily')}</option>
                <option value="weekly">{t('Weekly')}</option>
              </Select>
            </Field>
            {b.schedule === 'weekly' && (
              <Field label={t('Day')} locked={locked[path('weekday')]}>
                <Select
                  value={b.weekday}
                  disabled={Boolean(locked[path('weekday')])}
                  onChange={(e) => set(path('weekday'), Number(e.target.value))}
                >
                  {WEEKDAYS().map((d, i) => (
                    <option key={d} value={i}>
                      {d}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label={t('Time')} locked={locked[path('time')]} hint={t('Server time.')}>
              <Input
                type="time"
                value={b.time}
                disabled={Boolean(locked[path('time')])}
                onChange={(e) => set(path('time'), e.target.value)}
              />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-[1fr_12rem]">
            <Field
              label={t('Where to')}
              locked={locked[path('target')]}
              hint={webdav ? t('Written into the data folder first, then uploaded and deleted there.') : undefined}
            >
              <Select
                value={b.target}
                disabled={Boolean(locked[path('target')])}
                onChange={(e) => (set(path('target'), e.target.value), test.clear())}
              >
                <option value="folder">{t('A folder')}</option>
                <option value="webdav">{t('WebDAV (Nextcloud, ownCloud, NAS …)')}</option>
              </Select>
            </Field>
            <Field label={t('Backups kept')} locked={locked[path('keep')]}>
              <NumberInput
                value={b.keep}
                min={1}
                max={365}
                disabled={Boolean(locked[path('keep')])}
                onChange={(v) => set(path('keep'), v)}
              />
            </Field>
          </div>
          {webdav ? (
            <div className="space-y-4">
              <Field
                label={t('Address of the WebDAV folder')}
                locked={locked[path('webdav.url')]}
                hint={t('Nextcloud: https://<server>/remote.php/dav/files/<user>/<folder>/ – the folder is created when it is missing.')}
              >
                <Input
                  value={b.webdav.url}
                  placeholder="https://cloud.example.com/remote.php/dav/files/me/Backups/"
                  disabled={Boolean(locked[path('webdav.url')])}
                  onChange={(e) => (set(path('webdav.url'), e.target.value), test.clear())}
                />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('User name')} locked={locked[path('webdav.username')]}>
                  <Input
                    value={b.webdav.username}
                    autoComplete="off"
                    disabled={Boolean(locked[path('webdav.username')])}
                    onChange={(e) => (set(path('webdav.username'), e.target.value), test.clear())}
                  />
                </Field>
                <Field
                  label={t('Password')}
                  locked={locked[path('webdav.password')]}
                  hint={t('Nextcloud: an app password (Settings → Security), not the password of the account.')}
                >
                  <SecretInput
                    value={b.webdav.password}
                    onChange={(v) => (set(path('webdav.password'), v), test.clear())}
                    disabled={Boolean(locked[path('webdav.password')])}
                  />
                </Field>
              </div>
              <div>
                <Button
                  icon={<Plug className="size-4" />}
                  loading={test.busy}
                  disabled={!b.webdav.url.trim()}
                  onClick={() =>
                    void test.run(() =>
                      post<ConnectionTestResult>('/api/backup/webdav/test', {
                        url: b.webdav.url,
                        username: b.webdav.username,
                        password: b.webdav.password,
                      }),
                    )
                  }
                >
                  {t('Test connection')}
                </Button>
                <TestResult result={test.result} />
              </div>
            </div>
          ) : (
            <Field
              label={t('Folder')}
              locked={locked[path('dir')]}
              hint={t('Best a folder mounted outside the data folder, e.g. /backups.')}
            >
              <Input
                value={b.dir}
                placeholder={s?.target === 'folder' ? s.dir : ''}
                disabled={Boolean(locked[path('dir')])}
                onChange={(e) => set(path('dir'), e.target.value)}
              />
            </Field>
          )}
          <Field
            label={t('Password')}
            locked={locked[path('password')]}
            hint={t('Encrypts the backups. Without it, a backup cannot be restored.')}
          >
            <SecretInput
              value={b.password}
              onChange={(v) => set(path('password'), v)}
              disabled={Boolean(locked[path('password')])}
            />
          </Field>
          {!b.password && (
            <Alert tone="warn">
              {webdav
                ? t('Without a password, the WebDAV server and anyone with access to it can read your documents and the keys of this instance.')
                : t('Without a password, anyone who has a backup file can read your documents and the keys of this instance.')}
            </Alert>
          )}
          <Switch
            label={t('Include the search index')}
            description={t('Saves embedding the archive again after a restore.')}
            checked={b.includeIndex}
            locked={locked[path('includeIndex')]}
            onChange={(v) => set(path('includeIndex'), v)}
          />
          <Field
            label={t('Webhook when a backup fails (optional)')}
            locked={locked[path('webhookUrl')]}
            hint={t('Called with a JSON POST. Administrators are also notified in the app and by e-mail.')}
          >
            <Input
              value={b.webhookUrl}
              placeholder="https://ntfy.example.com/backups"
              disabled={Boolean(locked[path('webhookUrl')])}
              onChange={(e) => set(path('webhookUrl'), e.target.value)}
            />
          </Field>
          <p className="text-xs text-muted">
            {webdav
              ? t('Restoring: in the setup of a fresh installation, from this WebDAV folder.')
              : t('Restoring: in the setup of a fresh installation, from this folder.')}
          </p>
        </div>
      </Card>
    </div>
  );
}
