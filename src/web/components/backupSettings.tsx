/**
 * Settings → Backup (#1076): the backups of this instance, "Back up now", and when and where they
 * are made. Restoring is part of the setup of a fresh installation.
 */
import { Link } from 'wouter';
import { useEffect, useState } from 'react';
import { DatabaseBackup, Download, Lock } from 'lucide-react';
import type { BackupKeptFor, BackupStatus } from '@shared/api';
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

/** A Windows path typed into the folder of a server that runs on Linux, e.g. in Docker Desktop (#1115). */
function hostPath(dir: string, serverDir: string | undefined): boolean {
  return Boolean(serverDir?.startsWith('/')) && /^([a-zA-Z]:[\\/]|\\\\)/.test(dir.trim());
}

/** The backup folder is not a folder of its own (#1115): what that means and how to mount one. */
function UnmountedFolder({ location }: { location: 'data' | 'container' }) {
  return (
    <Alert
      tone="warn"
      title={location === 'container' ? t('The backup folder is not mounted') : t('The backups are on the volume of the data')}
    >
      <p>
        {location === 'container'
          ? t('It lies inside the container: the backups are lost when the container is recreated, e.g. by an update.')
          : t('When that volume or disk is lost, the backups are lost with it.')}{' '}
        {t('Mount a folder of the host as /backups and set the folder below to /backups, or download the backups now and then.')}
      </p>
      <p className="mt-2">{t('In docker-compose.yml, under volumes of paperless-ai:')}</p>
      <pre className="mt-1 overflow-x-auto rounded-lg bg-surface-3/60 px-3 py-2 font-mono text-xs">
        {`- /srv/backups/paperless-ai:/backups       # Linux\n- C:/Users/me/Backups/paperless-ai:/backups  # Windows`}
      </pre>
      <p className="mt-1 text-xs">{t('With docker run: -v /srv/backups/paperless-ai:/backups')}</p>
    </Alert>
  );
}

/** Why a backup stays (#1121); none: it goes with the next backup. */
function KeptFor({ reasons }: { reasons?: BackupKeptFor[] }) {
  if (!reasons) return null;
  const label: Record<BackupKeptFor, string> = {
    newest: t('newest'),
    intact: t('last without damaged files'),
    restored: t('newer than the restored one'),
    daily: t('daily'),
    weekly: t('weekly'),
    monthly: t('monthly'),
    yearly: t('yearly'),
  };
  if (!reasons.length) return <Badge tone="warn">{t('deleted after the next backup')}</Badge>;
  return (
    <span className="flex flex-wrap gap-1">
      {reasons.map((r) => (
        <Badge key={r} tone={r === 'newest' ? 'accent' : 'neutral'}>
          {label[r]}
        </Badge>
      ))}
    </span>
  );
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
            {s.lastSuccess && (s.lastSuccess.damaged ?? 0) + s.lastSuccess.missing > 0 && (
              <Alert
                tone="warn"
                title={t('{n} file(s) of the archive are damaged or missing', { n: (s.lastSuccess.damaged ?? 0) + s.lastSuccess.missing })}
              >
                <p>
                  {t(
                    'The last backup holds everything else. Upload the original files again, or take them from an older backup. The last backup without damaged files is kept until then.',
                  )}
                </p>
                {(s.lastSuccess.affected ?? []).length > 0 && (
                  <p className="mt-1.5 flex flex-wrap gap-x-2">
                    {t('Documents')}:
                    {s.lastSuccess.affected!.map((id) => (
                      <Link key={id} href={`/documents/${id}`} className="font-medium underline">
                        #{id}
                      </Link>
                    ))}
                  </p>
                )}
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
              </dd>
              <dt className="text-muted">{t('Next backup')}</dt>
              <dd>{s.nextRunAt ? formatDate(s.nextRunAt) : t('not scheduled')}</dd>
              <dt className="text-muted">{t('Folder')}</dt>
              <dd className="font-mono text-xs break-all">{s.dir}</dd>
            </dl>
            {s.location !== 'separate' && <UnmountedFolder location={s.location} />}
            {s.backups.length > 0 && (
              <p className="text-xs text-muted">
                {(() => {
                  const v = { n: formatNumber(s.backups.length), size: bytes(s.backups.reduce((sum, f) => sum + f.bytes, 0)) };
                  return s.backups.length === 1 ? t('{n} backup, together {size}', v) : t('{n} backups, together {size}', v);
                })()}
              </p>
            )}
            {s.backups.length > 0 && (
              <ul className="divide-y divide-border rounded-xl border border-border" aria-label={t('Backup files')}>
                {s.backups.map((f) => (
                  <li key={f.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{f.name}</span>
                    <KeptFor reasons={f.keptFor} />
                    {f.encrypted && (
                      <Badge tone="neutral">
                        <Lock className="mr-1 inline size-3" />
                        {t('encrypted')}
                      </Badge>
                    )}
                    <span className="text-xs text-muted">{bytes(f.bytes)}</span>
                    <a
                      href={`/api/backup/files/${encodeURIComponent(f.name)}`}
                      download={f.name}
                      className="inline-flex size-7 items-center justify-center rounded-lg text-muted transition hover:bg-surface-3/70 hover:text-fg"
                      title={t('Download')}
                      aria-label={t('Download {name}', { name: f.name })}
                    >
                      <Download className="size-4" />
                    </a>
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
            description={t('A backup missed while Paperless-AI was off is made after the start.')}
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
          <div>
            <Field
              label={t('Folder')}
              locked={locked[path('dir')]}
              hint={t('Best a folder mounted outside the data folder, e.g. /backups.')}
              error={
                hostPath(b.dir, s?.dir)
                  ? t('This is a path on your computer: the server only sees the folders mounted into its container, e.g. /backups.')
                  : null
              }
            >
              <Input
                value={b.dir}
                placeholder={s?.dir ?? ''}
                disabled={Boolean(locked[path('dir')])}
                onChange={(e) => set(path('dir'), e.target.value)}
              />
            </Field>
          </div>
          {/* Retention per period (#1121): the newest backup of each of the last days, weeks, months and years. */}
          <div>
            <div className="label">{t('Backups kept')}</div>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {(
                [
                  ['keep', t('Daily'), 365],
                  ['keepWeekly', t('Weekly'), 520],
                  ['keepMonthly', t('Monthly'), 600],
                  ['keepYearly', t('Yearly'), 100],
                ] as const
              ).map(([key, label, max]) => (
                <Field key={key} label={label} locked={locked[path(key)]}>
                  <NumberInput
                    value={b[key]}
                    min={0}
                    max={max}
                    disabled={Boolean(locked[path(key)])}
                    onChange={(v) => set(path(key), v)}
                  />
                </Field>
              ))}
            </div>
            <p className="hint">
              {t(
                'The newest backup of each of the last days, weeks, months and years that have one; 0: none. One file counts for several periods, the newest backup always stays.',
              )}
              {s?.lastSuccess && (
                <>
                  {' '}
                  {t('At most {n} files, about {size} with the size of the last backup.', {
                    n: formatNumber(Math.max(1, b.keep + b.keepWeekly + b.keepMonthly + b.keepYearly)),
                    size: bytes(s.lastSuccess.bytes * Math.max(1, b.keep + b.keepWeekly + b.keepMonthly + b.keepYearly)),
                  })}
                </>
              )}
            </p>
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
