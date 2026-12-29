import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'wouter';
import { CalendarClock, CalendarDays, CalendarPlus, Copy, ExternalLink, Eye, EyeOff, RefreshCw, ScanSearch } from 'lucide-react';
import type { CalendarEvent, CalendarResponse, EventKind } from '@shared/api';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  IconButton,
  Input,
  Modal,
  PageHeader,
  Segmented,
  Select,
  Skeleton,
  Stat,
  useConfirm,
  useToast,
} from '../components/ui';
import { errorMessage, get, post } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { useAsync } from '../lib/hooks';
import { cn, formatNumber } from '../lib/format';
import { locale, t } from '../lib/i18n';

type View = 'upcoming' | 'past' | 'dismissed';

const KIND: Record<EventKind, { label: string; tone: 'warn' | 'danger' | 'accent' | 'info' | 'neutral' }> = {
  due: { label: t('Payment'), tone: 'warn' },
  deadline: { label: t('Deadline'), tone: 'danger' },
  appointment: { label: t('Appointment'), tone: 'accent' },
  expiry: { label: t('Expiry'), tone: 'info' },
  other: { label: t('Date'), tone: 'neutral' },
};

/** YYYY-MM-DD in the browser's time zone. */
function isoDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const asDate = (day: string) => new Date(`${day}T00:00:00`);
const daysBetween = (a: string, b: string) => Math.round((asDate(b).getTime() - asDate(a).getTime()) / 86_400_000);
const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });

export default function CalendarPage() {
  const toast = useToast();
  const [, navigate] = useLocation();
  const [view, setView] = useState<View>('upcoming');
  const cal = useAsync((signal) => get<CalendarResponse>('/api/calendar?dismissed=true', signal), []);
  const [scanOpen, setScanOpen] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const today = isoDay();

  // Follow a running scan.
  const running = cal.data?.scan.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void cal.reload(), 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  const events = useMemo(() => cal.data?.events ?? [], [cal.data]);
  const active = events.filter((e) => !e.dismissed);
  const shown = useMemo(() => {
    if (view === 'dismissed') return events.filter((e) => e.dismissed);
    const list = active.filter((e) => (view === 'upcoming' ? e.date >= today : e.date < today));
    return view === 'past' ? [...list].reverse() : list;
  }, [events, active, view, today]);
  const within = (days: number) => active.filter((e) => e.date >= today && daysBetween(today, e.date) <= days).length;

  const toggle = async (e: CalendarEvent) => {
    try {
      await post(`/api/calendar/${e.id}/${e.dismissed ? 'restore' : 'dismiss'}`);
      cal.setData((d) => d && { ...d, events: d.events.map((x) => (x.id === e.id ? { ...x, dismissed: !x.dismissed } : x)) });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  // Month groups of the list.
  const groups: { key: string; label: string; items: CalendarEvent[] }[] = [];
  for (const e of shown) {
    const key = e.date.slice(0, 7);
    let g = groups.at(-1);
    if (g?.key !== key) {
      g = { key, label: asDate(`${key}-01`).toLocaleDateString(locale, { month: 'long', year: 'numeric' }), items: [] };
      groups.push(g);
    }
    g.items.push(e);
  }

  return (
    <Page>
      <PageHeader
        title={t('Calendar')}
        description={t('Appointments, due dates and deadlines found in your documents.')}
        actions={
          <>
            <Button
              icon={<ScanSearch className="size-4" />}
              onClick={() => setScanOpen(true)}
              disabled={!cal.data?.enabled || running}
            >
              {t('Search documents')}
            </Button>
            <Button variant="primary" icon={<CalendarPlus className="size-4" />} onClick={() => setFeedOpen(true)}>
              {t('Subscribe')}
            </Button>
          </>
        }
      />
      {cal.error && <Alert tone="danger">{cal.error}</Alert>}
      {cal.data && !cal.data.enabled && (
        <Alert
          tone="info"
          className="mb-4"
          action={
            <Button size="sm" onClick={() => navigate('/settings?tab=processing')}>
              {t('Open settings')}
            </Button>
          }
        >
          {t(
            'Date recognition is switched off. Turn on “Appointments & deadlines” in Settings → Processing & fields. New documents are then searched for dates during the AI analysis.',
          )}
        </Alert>
      )}
      {running && cal.data && (
        <Card className="mb-4">
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="flex items-center gap-2">
              <RefreshCw className="size-4 animate-spin text-accent" /> {t('Searching documents for dates…')}
            </span>
            <span className="text-muted tabular-nums">
              {t('{done} / {total} · {found} found', {
                done: cal.data.scan.done,
                total: cal.data.scan.total,
                found: cal.data.scan.found,
              })}
            </span>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-3">
            <div
              className="h-full rounded-full bg-accent transition-all"
              style={{ width: `${cal.data.scan.total ? (cal.data.scan.done / cal.data.scan.total) * 100 : 0}%` }}
            />
          </div>
        </Card>
      )}
      {!running && cal.data?.scan.error && (
        <Alert tone="danger" className="mb-4">
          {t('The search stopped: {error}', { error: cal.data.scan.error })}
        </Alert>
      )}

      {cal.loading && !cal.data ? (
        <Skeleton className="h-96 rounded-2xl" />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t('Today')} value={formatNumber(within(0))} icon={<CalendarClock />} />
            <Stat label={t('Next 7 days')} value={formatNumber(within(7))} icon={<CalendarDays />} />
            <Stat label={t('Next 30 days')} value={formatNumber(within(30))} icon={<CalendarDays />} />
            <Stat label={t('Documents searched')} value={formatNumber(cal.data?.scannedDocuments ?? 0)} icon={<ScanSearch />} />
          </div>
          <div className="mb-4">
            <Segmented
              label={t('Show')}
              value={view}
              onChange={setView}
              options={[
                { value: 'upcoming', label: t('Upcoming') },
                { value: 'past', label: t('Past') },
                { value: 'dismissed', label: t('Hidden ({n})', { n: events.filter((e) => e.dismissed).length }) },
              ]}
            />
          </div>
          {!groups.length ? (
            <Card>
              <EmptyState
                icon={<CalendarDays className="size-6" />}
                title={view === 'upcoming' ? t('No upcoming dates') : view === 'past' ? t('No past dates') : t('Nothing hidden')}
              >
                {view === 'upcoming' && cal.data?.enabled
                  ? t(
                      'Dates appear here when documents are processed. Documents processed earlier can be searched with “Search documents”.',
                    )
                  : undefined}
              </EmptyState>
            </Card>
          ) : (
            <div className="space-y-6">
              {groups.map((g) => (
                <section key={g.key} aria-label={g.label}>
                  <h2 className="mb-2 text-sm font-semibold text-muted">{g.label}</h2>
                  <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
                    {g.items.map((e) => {
                      const diff = daysBetween(today, e.date);
                      const d = asDate(e.date);
                      return (
                        <li key={e.id} className={cn('flex items-center gap-4 px-4 py-3', e.dismissed && 'opacity-60')}>
                          <div
                            className={cn(
                              'flex w-12 shrink-0 flex-col items-center rounded-xl border py-1',
                              diff === 0 ? 'border-accent bg-accent-soft text-accent-text' : 'border-border',
                            )}
                          >
                            <span className="text-[11px] uppercase text-muted">
                              {d.toLocaleDateString(locale, { weekday: 'short' })}
                            </span>
                            <span className="text-lg leading-tight font-semibold tabular-nums">{d.getDate()}</span>
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium">{e.title}</span>
                              <Badge tone={KIND[e.kind].tone}>{KIND[e.kind].label}</Badge>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
                              <span>
                                {e.time ? `${e.time} · ` : ''}
                                {diff === 0 ? t('today') : relative.format(diff, 'day')}
                              </span>
                              <a
                                href={e.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex min-w-0 items-center gap-1 hover:text-fg"
                              >
                                <ExternalLink className="size-3 shrink-0" />
                                <span className="truncate">
                                  #{e.documentId} {e.documentTitle}
                                </span>
                              </a>
                            </div>
                          </div>
                          <IconButton label={e.dismissed ? t('Show again') : t('Hide')} onClick={() => toggle(e)}>
                            {e.dismissed ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                          </IconButton>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </>
      )}

      <ScanModal open={scanOpen} onClose={() => setScanOpen(false)} onStarted={() => void cal.reload()} />
      <FeedModal open={feedOpen} onClose={() => setFeedOpen(false)} />
    </Page>
  );
}

function ScanModal({ open, onClose, onStarted }: { open: boolean; onClose: () => void; onStarted: () => void }) {
  const toast = useToast();
  const [months, setMonths] = useState('12');
  const [busy, setBusy] = useState(false);
  const start = async () => {
    setBusy(true);
    try {
      await post('/api/calendar/scan', { months: Number(months) });
      onStarted();
      onClose();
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
      title={t('Search documents for dates')}
      footer={
        <Button variant="primary" loading={busy} onClick={start}>
          {t('Start')}
        </Button>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {t(
            'For documents processed before the calendar was switched on. Only the dates are asked for – titles, tags and everything else in the archive stay as they are. Each document is one AI request; documents searched before are skipped.',
          )}
        </p>
        <Field label={t('Documents created in the')}>
          <Select value={months} onChange={(e) => setMonths(e.target.value)}>
            <option value="3">{t('last 3 months')}</option>
            <option value="12">{t('last 12 months')}</option>
            <option value="36">{t('last 3 years')}</option>
            <option value="0">{t('all documents')}</option>
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

function FeedModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    if (open && !path)
      get<{ path: string }>('/api/calendar/feed').then(
        (r) => setPath(r.path),
        (err: unknown) => toast.error(errorMessage(err)),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const url = path ? `${window.location.origin}${path}` : '';
  const renew = async () => {
    if (
      !(await confirm({
        title: t('Create a new link?'),
        message: t('Calendars subscribed with the old link stop receiving updates.'),
        confirmLabel: t('Create new link'),
        danger: true,
      }))
    )
      return;
    try {
      setPath((await post<{ path: string }>('/api/calendar/feed/reset')).path);
      toast.success(t('New link created'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <Modal open={open} onClose={onClose} title={t('Subscribe in your calendar app')} size="lg">
      <div className="space-y-4">
        <p className="text-sm text-muted">
          {t('Add this link as a calendar subscription – the dates stay up to date (apps refresh every few hours).')}
        </p>
        <Field label={t('Subscription link')} hint={t('Keep it private: anyone with the link can see the dates.')}>
          <div className="flex gap-2">
            <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <Button
              icon={<Copy className="size-4" />}
              disabled={!url}
              onClick={() =>
                copyText(url).then(
                  () => toast.success(t('Link copied')),
                  () => toast.error(t('Copying failed')),
                )
              }
            >
              {t('Copy')}
            </Button>
          </div>
        </Field>
        <ul className="space-y-1.5 text-sm text-muted">
          <li>
            <span className="font-medium text-fg">Google Calendar:</span> {t('Other calendars → + → From URL')}
          </li>
          <li>
            <span className="font-medium text-fg">Apple Calendar:</span> {t('File → New Calendar Subscription')}
          </li>
          <li>
            <span className="font-medium text-fg">Outlook:</span> {t('Add calendar → Subscribe from web')}
          </li>
        </ul>
        <Alert tone="info">
          {t(
            'The calendar app has to reach Paperless-AI at this address – from outside your network only through a reverse proxy or VPN.',
          )}
        </Alert>
        <Button variant="ghost" size="sm" icon={<RefreshCw className="size-3.5" />} onClick={renew}>
          {t('Create a new link')}
        </Button>
      </div>
    </Modal>
  );
}
