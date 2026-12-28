/**
 * Migration assistant: Paperless-ngx → built-in archive (administrators). Paperless-ngx is only read
 * until the switch; the import can be repeated (sync) as often as needed.
 */
import { useEffect, useState } from 'react';
import { ArrowRightLeft, CheckCircle2, Database, Pause, Play, RefreshCw, Search, Trash2, Undo2, Users } from 'lucide-react';
import type {
  MigrationOptions,
  MigrationPlan,
  MigrationReport,
  MigrationRule,
  MigrationState,
  MigrationStatus,
  MigrationSyncResult,
  MigrationStrategy,
} from '@shared/migration';
import type { LibraryRole } from '@shared/api';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  IconButton,
  Input,
  NumberInput,
  PageHeader,
  Segmented,
  Skeleton,
  Switch,
  useConfirm,
  useToast,
} from '../components/ui';
import { errorMessage, get, post } from '../lib/api';
import { formatDate, formatNumber } from '../lib/format';
import { t, tr } from '../lib/i18n';
import { useSession } from '../lib/session';

function bytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

const STATE_LABEL: Record<MigrationState, string> = {
  idle: t('idle'),
  importing: t('importing'),
  paused: t('paused'),
  imported: t('imported'),
  failed: t('failed'),
  cutover: t('cutover'),
};
const ROLE_LABEL: Record<LibraryRole, string> = { owner: t('owner'), editor: t('editor'), viewer: t('viewer') };

export default function MigrationPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { refresh } = useSession();
  const [status, setStatus] = useState<MigrationStatus | null>(null);
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [plan, setPlan] = useState<MigrationPlan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [kind, setKind] = useState<MigrationStrategy['kind']>('single');
  const [single, setSingle] = useState(t('Archive'));
  const [shared, setShared] = useState(t('Shared'));
  const [rules, setRules] = useState<MigrationRule[]>([]);
  const [fallback, setFallback] = useState(t('Archive'));
  const [options, setOptions] = useState<MigrationOptions>({ archived: false, createUsers: true, concurrency: 4 });
  // Cutover: analyse the documents Paperless-AI never processed (as in companion mode), or leave them as imported.
  const [analyzeUnprocessed, setAnalyzeUnprocessed] = useState(true);
  const strategy: MigrationStrategy =
    kind === 'single'
      ? { kind, libraryName: single }
      : kind === 'owner'
        ? { kind, sharedName: shared }
        : { kind, rules, defaultLibrary: fallback };

  const load = async () => setStatus(await get<MigrationStatus>('/api/migration/status'));
  useEffect(() => {
    void load();
  }, []);
  // Libraries of the built-in archive: an import into an archive in use goes into one of them.
  const [libraries, setLibraries] = useState<string[]>([]);
  useEffect(() => {
    get<{ name: string }[]>('/api/libraries')
      .then((l) => setLibraries(l.map((x) => x.name)))
      .catch(() => setLibraries([]));
  }, []);
  useEffect(() => {
    if (status?.ids === 'new' && libraries.length && !libraries.some((l) => l.toLowerCase() === single.toLowerCase()))
      setSingle(libraries[0]);
    // Only once the libraries are known (not on every edit of the field).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.ids, libraries]);
  // While the import runs, the progress is polled.
  useEffect(() => {
    if (!status?.running) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [status?.running]);

  const run = async <T,>(name: string, fn: () => Promise<T>, done?: (r: T) => string | null) => {
    setBusy(name);
    try {
      const r = await fn();
      const msg = done?.(r);
      if (msg) toast.success(msg);
      await load();
      return r;
    } catch (err) {
      toast.error(errorMessage(err));
      return null;
    } finally {
      setBusy(null);
    }
  };

  const s = status;
  const started = Boolean(s && s.counts.total > 0);
  const switched = s?.state === 'cutover' || s?.mode === 'builtin';
  /** Switched by this assistant (not an installation that started with the built-in archive). */
  const cutover = s?.state === 'cutover';
  // The built-in archive has documents of its own: the imported documents get new ids.
  const newIds = s?.ids === 'new';
  // …unless Paperless-ngx is connected: then the import (same ids) cannot run next to them.
  const blocked = Boolean(s && !newIds && s.mode !== 'builtin' && s.ownDocuments > 0);
  const progress =
    s && s.counts.total
      ? Math.round(((s.counts.imported + s.counts.failed + s.counts.skipped + s.counts.deleted) / s.counts.total) * 100)
      : 0;

  return (
    <Page>
      <PageHeader
        title={newIds ? t('Import from Paperless-ngx') : t('Move to the built-in archive')}
        description={
          newIds
            ? t(
                'Paperless-AI copies your documents from Paperless-ngx into this archive, next to the documents that are here already. Paperless-ngx is only read.',
              )
            : t(
                'Paperless-AI copies your documents from Paperless-ngx into its own archive – with the same ids, so the AI history, OCR results, the calendar and “Ask your archive” stay as they are. Paperless-ngx is only read until you switch.',
              )
        }
      />
      {!s ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : (
        <div className="space-y-5">
          {blocked && (
            <Alert
              tone="warn"
              title={t('The built-in archive has {n} document(s) of its own', { n: formatNumber(s.ownDocuments) })}
            >
              {t(
                'With Paperless-ngx connected the import keeps the document ids, so it cannot run next to them. Import from the built-in archive instead – there the documents get new ids.',
              )}
            </Alert>
          )}
          {newIds && (
            <Alert
              tone="info"
              title={t('Import into this archive ({n} document(s) are here already)', { n: formatNumber(s.ownDocuments) })}
            >
              {t(
                'The imported documents get new ids next to them and keep title, date, tags, correspondent, type, custom fields and their text from Paperless-ngx. Libraries, tags, correspondents and types with the same name are used, not created twice. An AI history of another Paperless-AI installation is not carried over. Address and token of Paperless-ngx: Settings → Paperless-ngx (import).',
              )}
            </Alert>
          )}
          {cutover && (
            <Alert tone="success" title={t('The built-in archive is in use')}>
              {t(
                'Switched {date}. Keep Paperless-ngx (read-only) for a while before you shut it down – switching back is possible as long as it exists.',
                {
                  date: s.cutoverAt ? formatDate(s.cutoverAt, true) : '',
                },
              )}
            </Alert>
          )}

          <Card
            title={t('1. Analyse')}
            icon={<Search className="size-4" />}
            description={t('What is in Paperless-ngx, how much space it needs and what cannot be moved.')}
            actions={
              <Button
                size="sm"
                loading={busy === 'analyse'}
                onClick={() =>
                  void run(
                    'analyse',
                    () => post<MigrationReport>('/api/migration/analyse'),
                    (r) => (setReport(r), null),
                  )
                }
              >
                {t('Analyse')}
              </Button>
            }
          >
            {!report ? (
              <p className="text-sm text-muted">{t('Nothing is changed – this only reads Paperless-ngx.')}</p>
            ) : (
              <div className="space-y-4 text-sm">
                {!report.superuser && (
                  <Alert tone="warn">{t('The token is not a superuser: only the documents it can see are moved.')}</Alert>
                )}
                <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {(
                    [
                      [t('Documents'), report.counts.documents],
                      [t('Pages'), report.counts.pages],
                      [t('Tags'), report.counts.tags],
                      [t('Correspondents'), report.counts.correspondents],
                      [t('Document types'), report.counts.documentTypes],
                      [t('Custom fields'), report.counts.customFields],
                      [t('Users'), report.counts.users ?? '–'],
                      [t('Groups'), report.counts.groups ?? '–'],
                    ] as [string, number | string][]
                  ).map(([l, v]) => (
                    <div key={l} className="rounded-xl bg-surface-2 px-3 py-2 ring-1 ring-border">
                      <dd className="font-semibold tabular-nums">{typeof v === 'number' ? formatNumber(v) : v}</dd>
                      <dt className="text-xs text-muted">{l}</dt>
                    </div>
                  ))}
                </dl>
                <p>
                  {tr('Space needed: about {size}', { size: <strong>{bytes(report.storage.estimatedBytes)}</strong> })}
                  {report.storage.freeBytes !== null && <> – {t('{size} free', { size: bytes(report.storage.freeBytes) })}</>}
                  {report.storage.freeBytes !== null && report.storage.freeBytes < report.storage.estimatedBytes * 1.2 && (
                    <Badge tone="danger" className="ml-2">
                      {t('not enough')}
                    </Badge>
                  )}
                </p>
                <div>
                  <div className="font-medium">{t('Not moved')}</div>
                  <ul className="mt-1 list-disc pl-5 text-muted">
                    <li>
                      {t('{workflows} Paperless-ngx workflows and {rules} matching rules – rebuild them as workflows here', {
                        workflows: report.notTransferred.workflows ?? '?',
                        rules: report.notTransferred.matchingRules,
                      })}
                    </li>
                    <li>
                      {t('{accounts} mail accounts, {rules} mail rules – set them up under Libraries → E-mail', {
                        accounts: report.notTransferred.mailAccounts ?? '?',
                        rules: report.notTransferred.mailRules ?? '?',
                      })}
                    </li>
                    <li>
                      {t('{views} saved views, {links} share links', {
                        views: report.notTransferred.savedViews ?? '?',
                        links: report.notTransferred.shareLinks ?? '?',
                      })}
                    </li>
                  </ul>
                </div>
                {report.fieldProblems.length > 0 && (
                  <Alert
                    tone="warn"
                    title={t('{n} custom field value(s) do not fit their type – they are kept as text', {
                      n: report.fieldProblems.length,
                    })}
                  >
                    {report.fieldProblems
                      .slice(0, 5)
                      .map((p) => `#${p.documentId} ${p.field}: “${p.value}”`)
                      .join(' · ')}
                  </Alert>
                )}
              </div>
            )}
          </Card>

          <Card
            title={t('2. Libraries and people')}
            icon={<Users className="size-4" />}
            description={t(
              'Paperless-ngx has permissions per document; libraries are coarser on purpose. Check who will see what before importing.',
            )}
          >
            <div className="space-y-4">
              <Segmented
                label={t('Strategy')}
                value={kind}
                onChange={setKind}
                options={[
                  { value: 'single', label: t('One library') },
                  { value: 'owner', label: t('A library per owner') },
                  { value: 'rules', label: t('Rules') },
                ]}
              />
              {kind === 'single' && (
                <Field
                  label={t('Library')}
                  hint={
                    newIds
                      ? t('An existing library or a new one. Everyone gets access – admins as owners, the others as editors.')
                      : t('Everyone gets access – admins as owners, the others as editors.')
                  }
                >
                  <Input list="migration-libraries" value={single} onChange={(e) => setSingle(e.target.value)} />
                  <datalist id="migration-libraries">
                    {libraries.map((l) => (
                      <option key={l} value={l} />
                    ))}
                  </datalist>
                </Field>
              )}
              {kind === 'owner' && (
                <Field
                  label={t('Library for documents without owner')}
                  hint={t('Each owner gets their library; people with permissions on their documents become viewers or editors.')}
                >
                  <Input value={shared} onChange={(e) => setShared(e.target.value)} />
                </Field>
              )}
              {kind === 'rules' && (
                <div className="space-y-2">
                  {rules.map((r, i) => (
                    <div
                      key={i}
                      className="grid gap-2 rounded-lg bg-surface-2 p-2 ring-1 ring-border sm:grid-cols-[1fr_1fr_1fr_1fr_auto]"
                    >
                      <Input
                        aria-label={t('Owner')}
                        placeholder={t('Owner (user name)')}
                        value={r.owner ?? ''}
                        onChange={(e) =>
                          setRules(rules.map((x, j) => (j === i ? { ...x, owner: e.target.value || undefined } : x)))
                        }
                      />
                      <Input
                        aria-label={t('Tag')}
                        placeholder={t('Tag')}
                        value={r.tag ?? ''}
                        onChange={(e) =>
                          setRules(rules.map((x, j) => (j === i ? { ...x, tag: e.target.value || undefined } : x)))
                        }
                      />
                      <Input
                        aria-label={t('Storage path')}
                        placeholder={t('Storage path')}
                        value={r.storagePath ?? ''}
                        onChange={(e) =>
                          setRules(rules.map((x, j) => (j === i ? { ...x, storagePath: e.target.value || undefined } : x)))
                        }
                      />
                      <Input
                        aria-label={t('Library')}
                        placeholder={`→ ${t('Library')}`}
                        value={r.library}
                        onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, library: e.target.value } : x)))}
                      />
                      <IconButton label={t('Remove rule')} onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </div>
                  ))}
                  <Button size="sm" variant="ghost" onClick={() => setRules([...rules, { library: '' }])}>
                    {t('Add rule')}
                  </Button>
                  <Field label={t('Everything else goes to')}>
                    <Input value={fallback} onChange={(e) => setFallback(e.target.value)} />
                  </Field>
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-3">
                <Switch
                  checked={options.archived}
                  onChange={(archived) => setOptions({ ...options, archived })}
                  label={t('Archived PDFs too')}
                  description={t('Paperless-ngx’s OCR’d PDF/A (more space; the text is imported anyway).')}
                />
                <Switch
                  checked={options.createUsers}
                  onChange={(createUsers) => setOptions({ ...options, createUsers })}
                  label={t('Create missing accounts')}
                  description={t('Disabled, without password – activate them or link them to single sign-on.')}
                />
                <Field label={t('Documents at the same time')}>
                  <NumberInput
                    min={1}
                    max={16}
                    value={options.concurrency}
                    onChange={(concurrency) => setOptions({ ...options, concurrency })}
                  />
                </Field>
                {newIds && (
                  <Switch
                    checked={Boolean(options.analyze)}
                    onChange={(analyze) => setOptions({ ...options, analyze })}
                    label={t('Analyse with the AI')}
                    description={t(
                      'Off: the documents keep the metadata from Paperless-ngx (no AI costs). On: every imported document is analysed again.',
                    )}
                  />
                )}
              </div>
              <Button
                loading={busy === 'plan'}
                disabled={started && !switched && s.state !== 'idle'}
                onClick={() =>
                  void run(
                    'plan',
                    () => post<MigrationPlan>('/api/migration/plan', { strategy, options }),
                    (p) => (setPlan(p), null),
                  )
                }
              >
                {t('Show who will see what')}
              </Button>
              {plan && (
                <div className="space-y-3">
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="w-full text-sm">
                      <thead className="bg-surface-2 text-left text-xs text-muted">
                        <tr>
                          <th className="px-3 py-2">{t('Library')}</th>
                          <th className="px-3 py-2">{t('Documents')}</th>
                          <th className="px-3 py-2">{t('Members')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {plan.libraries.map((l) => (
                          <tr key={l.name}>
                            <td className="px-3 py-2 font-medium">{l.name}</td>
                            <td className="px-3 py-2 tabular-nums">{formatNumber(l.documents)}</td>
                            <td className="px-3 py-2">
                              {l.members.map((m) => `${m.user} (${ROLE_LABEL[m.role] ?? m.role})`).join(', ') || '–'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-muted">
                    {t('Accounts: {list}. Administrators of Paperless-AI become owners of every library.', {
                      list:
                        plan.users
                          .map(
                            (u) =>
                              `${u.ngx} → ${u.action === 'match' ? u.local : u.action === 'create' ? t('new (disabled)') : t('not moved')}`,
                          )
                          .join(' · ') || t('none readable with this token'),
                    })}
                  </p>
                  {plan.widened.length > 0 && (
                    <Alert tone="warn" title={t('Some people would see more than in Paperless-ngx')}>
                      {t('{list}. Use rules to put those documents into a separate library if that is not wanted.', {
                        list: plan.widened
                          .map((w) =>
                            t('{user}: {n} more document(s) in “{library}”', {
                              user: w.user,
                              n: w.documents,
                              library: w.library,
                            }),
                          )
                          .join(' · '),
                      })}
                    </Alert>
                  )}
                </div>
              )}
            </div>
          </Card>

          <Card
            title={t('3. Import')}
            icon={<Database className="size-4" />}
            description={t(
              'Documents are copied one by one; you can pause and continue at any time. Errors do not stop the import.',
            )}
          >
            <div className="space-y-3">
              {started && (
                <>
                  <div
                    className="h-2 overflow-hidden rounded-full bg-surface-2"
                    role="progressbar"
                    aria-valuenow={progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={t('Import progress')}
                  >
                    <div className="h-full bg-accent transition-all" style={{ width: `${progress}%` }} />
                  </div>
                  <p className="text-sm">
                    {t('{n} of {total} imported', { n: formatNumber(s.counts.imported), total: formatNumber(s.counts.total) })}
                    {s.counts.failed ? `, ${t('{n} failed', { n: s.counts.failed })}` : ''}
                    {s.counts.deleted ? `, ${t('{n} deleted in Paperless-ngx', { n: s.counts.deleted })}` : ''} ·{' '}
                    {s.running ? t('running') : (STATE_LABEL[s.state] ?? s.state)}
                    {s.lastSyncAt ? ` · ${t('last sync {date}', { date: formatDate(s.lastSyncAt, true) })}` : ''}
                  </p>
                  {s.problem && !s.running && (
                    <Alert tone="danger" title={t('The import stopped before its end')}>
                      {s.problem}
                    </Alert>
                  )}
                  {s.errors.length > 0 && (
                    <Alert tone="danger">
                      {s.errors
                        .slice(0, 5)
                        .map((e) => `#${e.id}: ${e.error}`)
                        .join(' · ')}
                    </Alert>
                  )}
                </>
              )}
              <div className="flex flex-wrap gap-2">
                {!started && (
                  <Button
                    variant="primary"
                    icon={<Play className="size-4" />}
                    disabled={!plan || blocked}
                    loading={busy === 'start'}
                    onClick={() =>
                      void run(
                        'start',
                        () => post('/api/migration/start', { strategy, options }),
                        () => t('Import started'),
                      )
                    }
                  >
                    {t('Start the import')}
                  </Button>
                )}
                {s.running && (
                  <Button
                    icon={<Pause className="size-4" />}
                    onClick={() => void run('pause', () => post('/api/migration/pause'))}
                  >
                    {t('Pause')}
                  </Button>
                )}
                {started && !s.running && (s.counts.pending > 0 || ['importing', 'paused', 'failed'].includes(s.state)) && (
                  <Button
                    icon={<Play className="size-4" />}
                    onClick={() => void run('resume', () => post('/api/migration/resume'))}
                  >
                    {t('Continue')}
                  </Button>
                )}
                {started && !s.running && (
                  <Button
                    icon={<RefreshCw className="size-4" />}
                    loading={busy === 'sync'}
                    onClick={() =>
                      void run(
                        'sync',
                        () => post<MigrationSyncResult>('/api/migration/sync'),
                        (r) =>
                          [
                            t('{added} new, {updated} changed, {deleted} deleted', {
                              added: r.added,
                              updated: r.updated,
                              deleted: r.deleted,
                            }),
                            r.missing
                              ? t(
                                  '{n} documents are not in Paperless-ngx any more. That many are hardly deletions: they stay here.',
                                  {
                                    n: r.missing,
                                  },
                                )
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · '),
                      )
                    }
                  >
                    {t('Sync changes from Paperless-ngx')}
                  </Button>
                )}
                {started && (!switched || newIds) && !s.running && (
                  <Button
                    variant="ghost"
                    icon={<Trash2 className="size-4" />}
                    onClick={async () => {
                      const message = newIds
                        ? t(
                            'The imported documents and their files are removed from this archive; the documents that were here before stay. Paperless-ngx is not affected.',
                          )
                        : t(
                            'All imported documents and files are removed from the built-in archive. Paperless-ngx is not affected.',
                          );
                      if (
                        !(await confirm({ title: t('Discard the import?'), message, confirmLabel: t('Discard'), danger: true }))
                      )
                        return;
                      await run(
                        'discard',
                        () => post('/api/migration/discard'),
                        () => t('Import discarded'),
                      );
                      setPlan(null);
                    }}
                  >
                    {t('Discard')}
                  </Button>
                )}
              </div>
            </div>
          </Card>

          {!(newIds && s.mode === 'builtin') && (
            <Card
              title={t('4. Switch')}
              icon={<ArrowRightLeft className="size-4" />}
              description={t('Processing pauses, a last sync runs, then Paperless-AI uses the built-in archive.')}
            >
              {switched ? (
                <div className="flex flex-wrap items-center gap-3">
                  <CheckCircle2 className="size-5 text-success" />
                  <span className="text-sm">{t('The built-in archive is in use.')}</span>
                  {cutover && (
                    <Button
                      variant="ghost"
                      icon={<Undo2 className="size-4" />}
                      onClick={async () => {
                        if (
                          !(await confirm({
                            title: t('Switch back to Paperless-ngx?'),
                            message: t('Changes made in the built-in archive since the switch are not in Paperless-ngx.'),
                            confirmLabel: t('Switch back'),
                            danger: true,
                          }))
                        )
                          return;
                        await run(
                          'rollback',
                          () => post<{ changes: number }>('/api/migration/rollback'),
                          (r) =>
                            t('Back on Paperless-ngx – {n} change(s) since the switch stay in the built-in archive', {
                              n: r.changes,
                            }),
                        );
                        await refresh();
                      }}
                    >
                      {t('Switch back')}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {!newIds && (
                    <Switch
                      checked={analyzeUnprocessed}
                      onChange={setAnalyzeUnprocessed}
                      label={t('Analyse documents never analysed')}
                      description={t(
                        'Only documents Paperless-AI has not processed yet (e.g. automatic processing was off), also those later syncs bring in. Off: they keep the metadata from Paperless-ngx (no AI costs), even when a trigger tag is added later. On: they are analysed after the switch.',
                      )}
                    />
                  )}
                  <Button
                    variant="primary"
                    disabled={!started || s.running || s.counts.imported === 0}
                    loading={busy === 'cutover'}
                    onClick={async () => {
                      if (
                        !(await confirm({
                          title: t('Switch to the built-in archive?'),
                          message: [
                            t('From now on documents are stored and changed in Paperless-AI. Paperless-ngx stays as it is.'),
                            s.counts.failed
                              ? t('{n} document(s) could not be imported and will be missing here. They stay in Paperless-ngx.', {
                                  n: s.counts.failed,
                                })
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' '),
                          confirmLabel: s.counts.failed ? t('Switch without them') : t('Switch'),
                          danger: s.counts.failed > 0,
                        }))
                      )
                        return;
                      await run(
                        'cutover',
                        () => post('/api/migration/cutover', { analyze: analyzeUnprocessed, leaveFailed: s.counts.failed > 0 }),
                        () => t('The built-in archive is in use now'),
                      );
                      await refresh();
                    }}
                  >
                    {t('Switch to the built-in archive')}
                  </Button>
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </Page>
  );
}
