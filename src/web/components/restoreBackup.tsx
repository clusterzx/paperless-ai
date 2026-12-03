/**
 * Setup of a fresh installation: restore a backup (#1076) instead of setting up anew. A file of
 * the backup folder or of a WebDAV folder, or a small one uploaded; after the check the server restarts and the instance
 * is back with its users, settings, documents and files.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, Cloud, DatabaseBackup, Lock, Upload } from 'lucide-react';
import type { BackupFileInfo, RestoreResult, SetupBackups } from '@shared/api';
import { AuthShell } from '../pages/Login';
import { Alert, Button, Field, Input, Spinner } from './ui';
import { ApiError, errorMessage, get, post, postForm } from '../lib/api';
import { formatDate, formatNumber } from '../lib/format';
import { t } from '../lib/i18n';

function size(n: number): string {
  const gb = n / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}

function BackupChoice({ backup, checked, onChoose, icon }: { backup: BackupFileInfo; checked: boolean; onChoose: () => void; icon: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onChoose}
      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm ${
        checked ? 'border-accent bg-accent-soft/40' : 'border-border bg-surface hover:border-border-strong'
      }`}
    >
      {icon}
      <span className="flex-1">{formatDate(backup.createdAt)}</span>
      {backup.encrypted && <Lock className="size-3.5 text-muted" aria-label={t('encrypted')} />}
      <span className="text-xs text-muted">{size(backup.bytes)}</span>
    </button>
  );
}

interface DavList {
  dir: string;
  backups: BackupFileInfo[];
}

export function RestoreBackup({ onBack }: { onBack: () => void }) {
  const [info, setInfo] = useState<SetupBackups | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The chosen backup: of the backup folder or of the WebDAV folder. */
  const [chosen, setChosenBackup] = useState<{ from: 'folder' | 'webdav'; name: string } | null>(null);
  const [dav, setDav] = useState({ url: '', username: '', password: '' });
  const [davList, setDavList] = useState<DavList | null>(null);
  const [davBusy, setDavBusy] = useState(false);
  const [davError, setDavError] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [needsPassword, setNeedsPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RestoreResult | null>(null);
  const [back, setBack] = useState(false);

  const connect = async (creds = dav, pick = true) => {
    setDavBusy(true);
    setDavError(null);
    try {
      const list = await post<DavList>('/api/setup/webdav/backups', creds);
      setDavList(list);
      if (pick && list.backups[0]) choose('webdav', list.backups[0].name);
    } catch (err) {
      setDavList(null);
      setDavError(errorMessage(err));
    } finally {
      setDavBusy(false);
    }
  };

  useEffect(() => {
    get<SetupBackups>('/api/setup/backups')
      .then((i) => {
        setInfo(i);
        if (i.backups[0]) setChosenBackup({ from: 'folder', name: i.backups[0].name });
        const creds = { url: i.webdav.url, username: i.webdav.username, password: '' };
        setDav(creds);
        // Set up by BACKUP_WEBDAV_*: its backups at once (chosen when the folder has none).
        if (i.webdav.url && i.webdav.hasPassword) void connect(creds, !i.backups.length);
      })
      .catch((err) => setError(errorMessage(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
            setTimeout(() => window.location.assign('/'), 1500);
          }
        })
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(timer);
  }, [result]);

  const listOf = (from: 'folder' | 'webdav') => (from === 'folder' ? (info?.backups ?? []) : (davList?.backups ?? []));
  const encrypted = file ? needsPassword : Boolean(chosen && listOf(chosen.from).find((b) => b.name === chosen.name)?.encrypted);
  const choose = (from: 'folder' | 'webdav', name: string) => (setFile(null), setChosenBackup({ from, name }), setNeedsPassword(false));
  const isChosen = (from: 'folder' | 'webdav', name: string) => !file && chosen?.from === from && chosen.name === name;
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
        setResult(
          await post<RestoreResult>('/api/setup/restore', {
            name: chosen.name,
            password: password || undefined,
            webdav: chosen.from === 'webdav' ? dav : undefined,
          }),
        );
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
                {back ? t('Done. On to the sign-in…') : t('Paperless-AI restarts and puts the backup in place…')}
              </span>
            </Alert>
          ) : (
            <Alert tone="info">{t('Restart Paperless-AI (e.g. docker restart paperless-ai) to put the backup in place.')}</Alert>
          )}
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
                  <BackupChoice
                    key={b.name}
                    backup={b}
                    checked={isChosen('folder', b.name)}
                    onChoose={() => choose('folder', b.name)}
                    icon={<DatabaseBackup className="size-4 shrink-0 text-muted" />}
                  />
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
        {info && (
          <section className="space-y-3" aria-label={t('Backups on a WebDAV server')}>
            <p className="text-sm font-medium">{t('Or from a WebDAV server (Nextcloud …)')}</p>
            <Field label={t('Address of the WebDAV folder')}>
              <Input
                value={dav.url}
                placeholder="https://cloud.example.com/remote.php/dav/files/me/Backups/"
                onChange={(e) => (setDav({ ...dav, url: e.target.value }), setDavList(null))}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t('User name')}>
                <Input value={dav.username} autoComplete="off" onChange={(e) => setDav({ ...dav, username: e.target.value })} />
              </Field>
              <Field label={t('Password')} hint={info.webdav.hasPassword ? t('Empty: the password set for this server.') : undefined}>
                <Input type="password" value={dav.password} autoComplete="off" onChange={(e) => setDav({ ...dav, password: e.target.value })} />
              </Field>
            </div>
            <Button size="sm" icon={<Cloud className="size-4" />} loading={davBusy} disabled={!dav.url.trim()} onClick={() => void connect()}>
              {t('Show the backups there')}
            </Button>
            {davError && <Alert tone="danger">{davError}</Alert>}
            {davList &&
              (davList.backups.length === 0 ? (
                <p className="text-sm text-muted">{t('No backups in this folder.')}</p>
              ) : (
                <div role="radiogroup" className="space-y-2" aria-label={t('Backups in {folder}', { folder: davList.dir })}>
                  {davList.backups.map((b) => (
                    <BackupChoice
                      key={b.name}
                      backup={b}
                      checked={isChosen('webdav', b.name)}
                      onChoose={() => choose('webdav', b.name)}
                      icon={<Cloud className="size-4 shrink-0 text-muted" />}
                    />
                  ))}
                </div>
              ))}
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
            icon={file ? <Upload className="size-4" /> : chosen?.from === 'webdav' ? <Cloud className="size-4" /> : <DatabaseBackup className="size-4" />}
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
