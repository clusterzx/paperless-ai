/**
 * Setup of a fresh installation: restore a backup (#1076) instead of setting up anew. A file of
 * the backup folder, or a small one uploaded; after the check the server restarts and the instance
 * is back with its users, settings, documents and files.
 */
import { useEffect, useState } from 'react';
import { ArrowLeft, DatabaseBackup, Lock, Upload } from 'lucide-react';
import type { RestoreResult, SetupBackups } from '@shared/api';
import { AuthShell } from '../pages/Login';
import { Alert, Button, Field, Input, Spinner } from './ui';
import { ApiError, errorMessage, get, post, postForm } from '../lib/api';
import { formatDate, formatNumber } from '../lib/format';
import { t } from '../lib/i18n';

function size(n: number): string {
  const gb = n / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}

export function RestoreBackup({ onBack }: { onBack: () => void }) {
  const [info, setInfo] = useState<SetupBackups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RestoreResult | null>(null);
  const [back, setBack] = useState(false);

  useEffect(() => {
    get<SetupBackups>('/api/setup/backups')
      .then((i) => {
        setInfo(i);
        setChosen(i.backups[0]?.name ?? null);
      })
      .catch((err) => setError(errorMessage(err)));
  }, []);

  // After the restart the instance answers again: on to the sign-in.
  useEffect(() => {
    if (result?.restart !== 'now') return;
    const timer = setInterval(() => {
      get<{ setupRequired: boolean }>('/api/session')
        .then((s) => {
          if (!s.setupRequired) {
            setBack(true);
            clearInterval(timer);
            // With damaged files the list stays until it has been read.
            if (!result.damaged) setTimeout(() => window.location.assign('/'), 1500);
          }
        })
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [result]);

  const encrypted = file ? needsPassword : Boolean(info?.backups.find((b) => b.name === chosen)?.encrypted);
  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      if (file) {
        const form = new FormData();
        if (password) form.append('password', password);
        form.append('file', file);
        setResult(await postForm<RestoreResult>('/api/setup/restore/upload', form));
      } else if (chosen) {
        setResult(await post<RestoreResult>('/api/setup/restore', { name: chosen, password: password || undefined }));
      }
    } catch (err) {
      if (err instanceof ApiError && (err.body?.details as { code?: string } | undefined)?.code === 'backup_password') setNeedsPassword(true);
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (result)
    return (
      <AuthShell title={t('Backup checked')} subtitle={t('Backup of {date}', { date: formatDate(result.createdAt) })}>
        <div className="space-y-4 text-sm">
          <p>
            {t('{documents} documents and {files} files, Paperless-AI {version}.', {
              documents: formatNumber(result.documents ?? 0),
              files: formatNumber(result.files),
              version: result.version,
            })}
          </p>
          {result.damaged > 0 && (
            <Alert tone="warn" title={t('{n} file(s) are damaged or missing in this backup', { n: formatNumber(result.damaged) })}>
              <p>{t('Everything else is restored. Upload the original files of these documents again, or take them from another backup:')}</p>
              <ul className="mt-2 max-h-48 list-disc overflow-y-auto pl-5">
                {result.affected.map((d) => (
                  <li key={d.id}>
                    #{d.id} {d.title}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          {result.environment.length > 0 && (
            <Alert tone="warn" title={t('Set these environment variables again')}>
              <p className="mb-2">{t('On the old instance these settings came from environment variables; they are not in the backup:')}</p>
              <code className="block font-mono text-xs break-all">{result.environment.join(', ')}</code>
            </Alert>
          )}
          {result.restart === 'now' ? (
            <Alert tone="info">
              <span className="flex items-center gap-2">
                {!back && <Spinner className="size-4" />}
                {!back
                  ? t('Paperless-AI restarts and puts the backup in place…')
                  : result.damaged
                    ? t('Done.')
                    : t('Done. On to the sign-in…')}
              </span>
            </Alert>
          ) : (
            <Alert tone="info">{t('Restart Paperless-AI (e.g. docker restart paperless-ai) to put the backup in place.')}</Alert>
          )}
          {back && result.damaged > 0 && <Button onClick={() => window.location.assign('/')}>{t('On to the sign-in')}</Button>}
        </div>
      </AuthShell>
    );

  return (
    <AuthShell title={t('Restore from a backup')} subtitle={t('Brings back a whole instance: users, settings, documents and files.')}>
      <div className="space-y-6">
        {!info && !error && <Spinner className="size-5" />}
        {info && (
          <section className="space-y-3" aria-label={t('Backups in the backup folder')}>
            <p className="text-sm text-muted">
              {t('Backups in {folder}', { folder: info.dir })}
            </p>
            {info.backups.length === 0 ? (
              <p className="text-sm text-muted">{t('No backups in this folder.')}</p>
            ) : (
              <div role="radiogroup" className="space-y-2">
                {info.backups.map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    role="radio"
                    aria-checked={!file && chosen === b.name}
                    onClick={() => (setFile(null), setChosen(b.name), setNeedsPassword(false))}
                    className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm ${
                      !file && chosen === b.name ? 'border-accent bg-accent-soft/40' : 'border-border bg-surface hover:border-border-strong'
                    }`}
                  >
                    <DatabaseBackup className="size-4 shrink-0 text-muted" />
                    <span className="flex-1">{formatDate(b.createdAt)}</span>
                    {b.encrypted && <Lock className="size-3.5 text-muted" aria-label={t('encrypted')} />}
                    <span className="text-xs text-muted">{size(b.bytes)}</span>
                  </button>
                ))}
              </div>
            )}
            <Field
              label={t('Or upload a backup file')}
              hint={t('Up to {size}; larger ones go into the backup folder.', { size: size(info.uploadLimit) })}
            >
              <input
                type="file"
                accept=".tar,.enc"
                className="block w-full text-sm"
                onChange={(e) => (setFile(e.target.files?.[0] ?? null), setNeedsPassword(false))}
              />
            </Field>
          </section>
        )}
        {(encrypted || needsPassword) && (
          <Field label={t('Password of the backup')}>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" />
          </Field>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" icon={<ArrowLeft className="size-4" />} onClick={onBack}>
            {t('Set up anew instead')}
          </Button>
          <Button
            variant="primary"
            icon={file ? <Upload className="size-4" /> : <DatabaseBackup className="size-4" />}
            loading={busy}
            disabled={!file && !chosen}
            onClick={() => void restore()}
          >
            {t('Restore')}
          </Button>
        </div>
      </div>
    </AuthShell>
  );
}
