/**
 * Settings → Backup (#1076): the backups of this instance, "Back up now", and when and where they
 * are made. Restoring is part of the setup of a fresh installation.
 */
import { useEffect, useState } from 'react';
import { DatabaseBackup, Lock } from 'lucide-react';
import type { BackupStatus } from '@shared/api';
import { Alert, Badge, Button, Card, Field, Input, NumberInput, Select, Skeleton, Switch, useToast } from './ui';
import { SecretInput, type Config, type Locked } from './settingsForms';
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
  const path = (p: string) => `backup.${p}`;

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
                {s.progress?.total
                  ? t('Backup running: {done} of {total} files', {
                      done: formatNumber(s.progress.done),
                      total: formatNumber(s.progress.total),
                    })
                  : t('Backup running…')}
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
              <dt className="text-muted">{t('Folder')}</dt>
              <dd className="font-mono text-xs break-all">{s.dir}</dd>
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
              label={t('Folder')}
              locked={locked[path('dir')]}
              hint={t('Best a folder mounted outside the data folder, e.g. /backups.')}
            >
              <Input
                value={b.dir}
                placeholder={s?.dir ?? ''}
                disabled={Boolean(locked[path('dir')])}
                onChange={(e) => set(path('dir'), e.target.value)}
              />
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
            <Alert tone="warn">{t('Without a password, anyone who has a backup file can read your documents and the keys of this instance.')}</Alert>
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
          <p className="text-xs text-muted">{t('Restoring: in the setup of a fresh installation, from this folder.')}</p>
        </div>
      </Card>
    </div>
  );
}
