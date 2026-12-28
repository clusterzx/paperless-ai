import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'wouter';
import {
  Check,
  ChevronsUpDown,
  Bookmark,
  Trash2,
  ExternalLink,
  Library,
  ArrowRightLeft,
  Workflow as WorkflowIcon,
  FileSearch,
  Files,
  Inbox,
  Link2,
  Tags,
  FlaskConical,
  Heart,
  CalendarDays,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Monitor,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Moon,
  ScanText,
  Search,
  Settings,
  Sparkles,
  Star,
  Sun,
  X,
  Wand2,
  UserCog,
  KeyRound,
} from 'lucide-react';
import type { ProcessingStatus, SavedView } from '@shared/api';
import { searchFromState } from './documents';
import { errorMessage, get, post } from '../lib/api';
import { guideUrl } from '../lib/guide';
import { cn } from '../lib/format';
import { lang, LANGUAGES, setLanguage, t } from '../lib/i18n';
import { hasUnsavedChanges, useInterval, useLocalStorage } from '../lib/hooks';
import { ACCENTS, clearUserData, useAccent, useContrast, useSession, useTheme, type ThemePref } from '../lib/session';
import { IndependentNote, Logo, Wordmark } from './Brand';
import { settingsTabs } from '../lib/settingsTabs';
import { SupportModal, useSupportReminder } from './SupportReminder';
import { CommandPalette, type Command } from './CommandPalette';
import { EditViewButton, SAVED_VIEWS_CHANGED } from './SavedViewEditor';
import { Avatar, rovingKeyDown, Switch, useConfirm, useDialog, useToast } from './ui';
import { useUploads } from '../lib/uploads';

export { Logo } from './Brand';

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
  hidden?: boolean;
  keywords?: string;
  /** A page of another application (opens in a new tab). */
  external?: boolean;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

function ThemeSwitcher() {
  const [pref, setPref] = useTheme();
  const options: { value: ThemePref; icon: ReactNode; label: string }[] = [
    { value: 'light', icon: <Sun className="size-3.5" />, label: t('Light') },
    { value: 'system', icon: <Monitor className="size-3.5" />, label: t('System') },
    { value: 'dark', icon: <Moon className="size-3.5" />, label: t('Dark') },
  ];
  return (
    <div
      className="flex rounded-[10px] bg-surface-3/70 p-[3px]"
      role="radiogroup"
      aria-label={t('Theme')}
      onKeyDown={(e) =>
        rovingKeyDown(
          e,
          options.map((o) => o.value),
          pref,
          setPref,
          true,
        )
      }
    >
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={pref === o.value}
          tabIndex={pref === o.value ? 0 : -1}
          title={o.label}
          onClick={() => setPref(o.value)}
          className={cn(
            'flex flex-1 items-center justify-center gap-1.5 rounded-[8px] py-1.5 text-xs font-medium transition',
            pref === o.value ? 'bg-surface text-fg shadow-xs ring-1 ring-border' : 'text-muted hover:text-fg',
          )}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The bold, high-contrast style (#1116), kept with the account. */
function ContrastSwitch() {
  const [contrast, setContrast] = useContrast();
  return (
    <Switch
      label={t('Bold & high contrast')}
      description={t('Clearer borders, colours and text. Kept with your account.')}
      checked={contrast === 'high'}
      onChange={(v) => setContrast(v ? 'high' : 'standard')}
    />
  );
}

function AccentPicker() {
  const [accent, setAccent] = useAccent();
  return (
    <div
      className="flex items-center gap-2"
      role="radiogroup"
      aria-label={t('Accent colour')}
      onKeyDown={(e) =>
        rovingKeyDown(
          e,
          ACCENTS.map((a) => a.id),
          accent,
          setAccent,
        )
      }
    >
      {ACCENTS.map((a) => (
        <button
          key={a.id}
          role="radio"
          aria-checked={accent === a.id}
          aria-label={a.label}
          title={a.label}
          tabIndex={accent === a.id ? 0 : -1}
          onClick={() => setAccent(a.id)}
          className={cn(
            'flex size-6 items-center justify-center rounded-full shadow-[var(--highlight)] ring-offset-2 ring-offset-surface transition hover:scale-110',
            accent === a.id && 'ring-2 ring-fg/70',
          )}
          style={{ background: a.swatch }}
        >
          {accent === a.id && <Check className="size-3.5 text-white" strokeWidth={3} />}
        </button>
      ))}
    </div>
  );
}

/** The language of the interface (the page loads again in it). */
function LanguagePicker() {
  return (
    <div
      className="grid grid-cols-3 gap-1 rounded-lg bg-surface p-0.5 ring-1 ring-border"
      role="radiogroup"
      aria-label={t('Language')}
    >
      {LANGUAGES.map((l) => (
        <button
          key={l.id}
          type="button"
          role="radio"
          aria-checked={lang === l.id}
          onClick={() => lang !== l.id && setLanguage(l.id)}
          className={cn(
            'rounded-md px-2 py-1 text-xs font-medium transition',
            lang === l.id ? 'bg-accent text-white shadow-sm' : 'text-muted hover:text-fg',
          )}
        >
          {l.label}
        </button>
      ))}
    </div>
  );
}

/** Account button with a menu for appearance, links and sign-out. */
function UserMenu({
  onLogout,
  onSupport,
  onNavigate,
  rail = false,
}: {
  onLogout: () => void;
  onSupport: () => void;
  onNavigate: (href: string) => void;
  /** In the folded sidebar: only the picture. */
  rail?: boolean;
}) {
  const { session } = useSession();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDialog(panel, open, close);
  const name = session?.user?.displayName || session?.user?.username || '';
  return (
    <div className="relative">
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={close} />
          <div
            ref={panel}
            role="dialog"
            aria-label={t('Account and appearance')}
            tabIndex={-1}
            className="animate-pop absolute bottom-full left-0 z-50 mb-2 w-[min(17rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface p-1.5 shadow-pop outline-none"
          >
            <div className="flex items-center gap-3 px-2.5 pt-2 pb-3">
              <Avatar name={name} src={session?.user?.avatarUrl} />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-fg">{name}</div>
                <div className="text-xs text-faint">Paperless-AI v{session?.version}</div>
              </div>
            </div>
            <div className="space-y-3 rounded-xl bg-surface-2 p-3">
              <div>
                <div className="mb-2 text-[11px] font-medium tracking-wide text-faint uppercase">{t('Theme')}</div>
                <ThemeSwitcher />
              </div>
              <ContrastSwitch />
              <div>
                <div className="mb-2 text-[11px] font-medium tracking-wide text-faint uppercase">{t('Accent')}</div>
                <AccentPicker />
              </div>
              <div>
                <div className="mb-2 text-[11px] font-medium tracking-wide text-faint uppercase">{t('Language')}</div>
                <LanguagePicker />
              </div>
            </div>
            <div className="mt-1.5 space-y-0.5">
              {/* Personal settings, where people look for them (#1094). */}
              {[
                { href: '/settings?tab=account', label: t('Account'), icon: <UserCog className="size-4" /> },
                { href: '/settings?tab=keys', label: t('API keys'), icon: <KeyRound className="size-4" /> },
              ].map((l) => (
                <button
                  key={l.href}
                  onClick={() => {
                    close();
                    onNavigate(l.href);
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted transition hover:bg-surface-2 hover:text-fg"
                >
                  {l.icon} {l.label}
                </button>
              ))}
              <a
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted transition hover:bg-surface-2 hover:text-fg"
                href={guideUrl(session?.version)}
                target="_blank"
                rel="noreferrer"
                onClick={close}
              >
                <CircleHelp className="size-4" /> {t('Help')}
              </a>
              <button
                onClick={() => {
                  close();
                  onSupport();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted transition hover:bg-surface-2 hover:text-fg"
              >
                <Heart className="size-4" /> {t('Support the project')}
              </button>
              <a
                className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted transition hover:bg-surface-2 hover:text-fg"
                href="https://github.com/clusterzx/paperless-ai"
                target="_blank"
                rel="noreferrer"
              >
                <Star className="size-4" /> {t('Star on GitHub')}
              </a>
              <button
                onClick={() => {
                  close();
                  onLogout();
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted transition hover:bg-danger-soft hover:text-danger"
              >
                <LogOut className="size-4" /> {t('Sign out')}
              </button>
            </div>
            <IndependentNote className="mt-1.5 border-t border-border px-2.5 pt-2.5 pb-1.5" />
          </div>
        </>
      )}
      <button
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={rail ? `${name} · ${t('Account & appearance')}` : undefined}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-xl p-1.5 text-left transition hover:bg-surface/80',
          rail && 'justify-center',
        )}
      >
        <Avatar name={name} src={session?.user?.avatarUrl} className="size-7 text-[11px]" />
        <span className={cn('min-w-0 flex-1', rail && 'sr-only')}>
          <span className="block truncate text-[13px] font-medium text-fg">{name}</span>
          <span className="block text-[11px] text-faint">{t('Account & appearance')}</span>
        </span>
        {!rail && <ChevronsUpDown className="size-4 text-faint" />}
      </button>
    </div>
  );
}

/** Uploads still running (they go on while other pages are open) – leads to the inbox. */
function UploadPulse({ rail = false }: { rail?: boolean }) {
  const uploads = useUploads();
  const sending = uploads.filter((u) => u.state === 'queued' || u.state === 'sending').length;
  const active = sending + uploads.filter((u) => u.state === 'processing').length;
  if (!active) return null;
  const label = active > 1 ? t('Uploading {n} files', { n: active }) : t('Uploading {n} file', { n: active });
  if (rail) return <RailStatus href="/inbox" dot="bg-accent" live label={label} />;
  return (
    <Link href="/inbox" className="block rounded-xl border border-border bg-surface/70 px-3 py-2.5 transition hover:bg-surface">
      <div className="flex items-center gap-2 text-[13px] font-medium text-fg">
        <span className="status-dot live bg-accent" />
        <span className="truncate">
          {active > 1 ? t('Uploading {n} files', { n: active }) : t('Uploading {n} file', { n: active })}
        </span>
      </div>
      <div className="mt-1 text-[11.5px] text-faint">
        {sending ? t('Keep this tab open until they are sent') : t('Sent – being stored')}
      </div>
    </Link>
  );
}

/** A status of the folded sidebar: only its dot, the text as tooltip. */
function RailStatus({ href, dot, live, label }: { href: string; dot: string; live: boolean; label: string }) {
  return (
    <Link
      href={href}
      title={label}
      aria-label={label}
      className="flex h-9 items-center justify-center rounded-xl border border-border bg-surface/70 transition hover:bg-surface"
    >
      <span className={cn('status-dot', dot, live && 'live')} />
    </Link>
  );
}

/** Small live view of the processing queue at the bottom of the sidebar. */
function ProcessingPulse({ rail = false }: { rail?: boolean }) {
  const [status, setStatus] = useState<ProcessingStatus | null>(null);
  const load = () =>
    get<ProcessingStatus>('/api/processing/status')
      .then(setStatus)
      .catch(() => undefined);
  useEffect(() => void load(), []);
  useInterval(load, status?.running || status?.scanning ? 4000 : 15_000);
  if (!status) return null;
  const busy = status.running || status.scanning || status.current.length > 0;
  const tone = status.paused ? 'bg-warn' : busy ? 'bg-accent' : 'bg-success';
  const label = status.paused
    ? t('Processing paused')
    : status.current.length
      ? status.current.length > 1
        ? t('Analysing {n} documents', { n: status.current.length })
        : t('Analysing {n} document', { n: status.current.length })
      : status.scanning
        ? t('Scanning the archive…')
        : t('All caught up');
  if (rail) return <RailStatus href="/" dot={tone} live={busy} label={`${label} · ${t('Queue {n}', { n: status.queued })}`} />;
  return (
    <Link href="/" className="block rounded-xl border border-border bg-surface/70 px-3 py-2.5 transition hover:bg-surface">
      <div className="flex items-center gap-2 text-[13px] font-medium text-fg">
        <span className={cn('status-dot', tone, busy && 'live')} />
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1 flex gap-3 text-[11.5px] text-faint tabular-nums">
        <span>{t('Queue {n}', { n: status.queued })}</span>
        <span>{t('Today {n}', { n: status.processedToday })}</span>
        {status.counts.failed > 0 && <span className="text-danger">{t('{n} failed', { n: status.counts.failed })}</span>}
      </div>
    </Link>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { session, refresh } = useSession();
  const confirm = useConfirm();
  const toast = useToast();
  const [location, navigate] = useLocation();
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  // The sidebar folded to its icons, for more room (kept in this browser).
  const [folded, setFolded] = useLocalStorage<boolean>('pai-sidebar-folded', false);
  // Asks for support on the dashboard, at most once every 7 days.
  const support = useSupportReminder(location === '/');
  const drawer = useRef<HTMLElement>(null);
  useDialog(drawer, open, () => setOpen(false));
  useEffect(() => setOpen(false), [location]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const confirmDiscard = useCallback(
    () =>
      confirm({
        title: t('Discard unsaved changes?'),
        message: t('Your changes on this page have not been saved yet.'),
        confirmLabel: t('Discard'),
        danger: true,
      }),
    [confirm],
  );

  const rag = Boolean(session?.features.rag);
  // Saved views shown in the navigation (reloaded when the documents page saves one).
  const [views, setViews] = useState<SavedView[]>([]);
  useEffect(() => {
    if (!session?.user || !session.archive) return;
    const load = () =>
      get<SavedView[]>('/api/saved-views').then(
        (v) => setViews(v.filter((x) => x.inNavigation)),
        () => setViews([]),
      );
    void load();
    window.addEventListener(SAVED_VIEWS_CHANGED, load);
    return () => window.removeEventListener(SAVED_VIEWS_CHANGED, load);
  }, [session?.user, session?.archive]);
  /** Members do not see the administration (settings, prompts, logs). */
  const admin = session?.user?.role === 'admin';
  // Three groups (#1094): everyday work, automation, administration.
  const trashItem: NavItem =
    // The built-in archive has its own trash; Paperless-ngx keeps deleted documents in its trash.
    session?.archive?.capabilities.trash === 'external'
      ? {
          href: session.archive.trashUrl ?? '',
          label: t('Trash ({name})', { name: session.archive.label }),
          icon: <Trash2 />,
          hidden: !session.archive.trashUrl,
          external: true,
          keywords: 'deleted restore recycle bin',
        }
      : {
          href: '/trash',
          label: t('Trash'),
          icon: <Trash2 />,
          hidden: session?.archive?.capabilities.trash !== 'native',
          keywords: 'deleted restore recycle bin',
        };
  const nav: NavItem[] = [
    { href: '/', label: t('Dashboard'), icon: <LayoutDashboard />, keywords: 'home overview status' },
    {
      href: '/documents',
      label: t('Documents'),
      icon: <Files />,
      hidden: !session?.archive,
      keywords: 'archive list search browse files',
    },
    { href: '/inbox', label: t('Inbox'), icon: <Inbox />, hidden: !session?.archive, keywords: 'upload scan import add' },
    { href: '/ask', label: t('Ask your archive'), icon: <Sparkles />, hidden: !rag, keywords: 'rag question search' },
    {
      href: '/calendar',
      label: t('Calendar'),
      icon: <CalendarDays />,
      hidden: !session?.features.calendar,
      keywords: 'dates deadlines appointments due ical',
    },
    trashItem,
  ];
  const automation: NavItem[] = [
    { href: '/review', label: t('Manual review'), icon: <FileSearch />, keywords: 'analyse suggest' },
    {
      href: '/workflows',
      label: t('Workflows'),
      icon: <WorkflowIcon />,
      hidden: !session?.archive,
      keywords: 'automation rules triggers actions prompt rules',
    },
    { href: '/history', label: t('History'), icon: <History />, keywords: 'undo changes' },
  ];
  const administration: NavItem[] = [
    {
      href: '/metadata',
      label: t('Tags & metadata'),
      icon: <Tags />,
      hidden: !session?.archive,
      keywords: 'tags correspondents document types custom fields merge rename',
    },
    {
      href: '/libraries',
      label: t('Libraries'),
      icon: <Library />,
      hidden: !session?.archive?.capabilities.libraries,
      keywords: 'members roles share family collections watch folder',
    },
    {
      href: '/share-links',
      label: t('Share links'),
      icon: <Link2 />,
      hidden: !session?.archive?.shareLinkList,
      keywords: 'shared public links revoke expired',
    },
    { href: '/ocr', label: 'OCR', icon: <ScanText />, hidden: !admin, keywords: 'text recognition scan paddleocr quality' },
    { href: '/settings', label: t('Settings'), icon: <Settings />, keywords: 'configuration preferences' },
  ];
  // Out of the sidebar, still at hand with ⌘K: the workbench pages and the one-time migration.
  const elsewhere: NavItem[] = [
    { href: '/playground', label: t('Prompt playground'), icon: <FlaskConical />, hidden: !admin, keywords: 'test prompt' },
    { href: '/prompt-wizard', label: t('Prompt wizard'), icon: <Wand2 />, hidden: !admin, keywords: 'create prompt language titles' },
    {
      href: '/migration',
      // Companion mode: move to the built-in archive; built-in archive: import from Paperless-ngx (new ids).
      label: session?.archive?.mode === 'builtin' ? t('Import from Paperless-ngx') : t('Move to built-in archive'),
      icon: <ArrowRightLeft />,
      hidden: !admin || !session?.archive,
      keywords: 'migration import paperless-ngx standalone switch',
    },
  ];
  // Every settings tab as a target of ⌘K ("Settings: AI provider").
  const settingsTargets: NavItem[] = admin
    ? settingsTabs().map((x) => ({
        href: `/settings?tab=${x.id}`,
        label: `${t('Settings')}: ${x.label}`,
        icon: <Settings />,
        keywords: `settings ${x.group}`,
      }))
    : [
        { href: '/settings?tab=account', label: `${t('Settings')}: ${t('Account')}`, icon: <Settings />, keywords: 'settings profile password' },
        { href: '/settings?tab=keys', label: `${t('Settings')}: ${t('API keys')}`, icon: <Settings />, keywords: 'settings token' },
      ];

  const isActive = (href: string) => (href === '/' ? location === '/' : location === href || location.startsWith(`${href}/`));

  // Pages with unsaved changes (settings) are only left after confirming.
  const go = useCallback(
    async (href: string) => {
      if (hasUnsavedChanges() && !(await confirmDiscard())) return;
      navigate(href);
    },
    [confirmDiscard, navigate],
  );
  const guardedNavigate = async (e: MouseEvent, href: string) => {
    if (!hasUnsavedChanges() || isActive(href)) return;
    e.preventDefault();
    if (await confirmDiscard()) navigate(href);
  };

  const scan = useCallback(async () => {
    try {
      const res = await post<{ queued: number }>('/api/processing/scan');
      toast.success(
        res.queued ? t('{n} new document(s) queued for analysis', { n: res.queued }) : t('Scan finished – no new documents'),
      );
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }, [toast]);

  // The guides are on GitHub: in the account menu and ⌘K (#1182).
  const help: NavItem = {
    href: guideUrl(session?.version),
    label: t('Help'),
    icon: <CircleHelp />,
    external: true,
    keywords: 'guide documentation docs manual handbook',
  };
  const pageCommands: Command[] = useMemo(
    () =>
      [...nav, ...automation, ...administration, ...elsewhere, ...settingsTargets, help]
        .filter((n) => !n.hidden)
        .map((n) => ({
          id: `page-${n.href}`,
          group: t('Go to'),
          label: n.label,
          icon: n.icon,
          keywords: n.keywords,
          run: () => (n.external ? void window.open(n.href, '_blank', 'noopener,noreferrer') : void go(n.href)),
        })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rag, go],
  );

  const navClass =
    'group flex items-center gap-3 rounded-[10px] px-2.5 py-[7px] text-[13.5px] font-medium transition [&_svg]:size-[17px] text-muted hover:bg-surface/60 hover:text-fg';
  // `rail`: the folded sidebar shows only the icon, the name as tooltip (and for screen readers).
  const renderItem = (item: NavItem, rail = false) =>
    item.hidden ? null : item.external ? (
      <a
        key={item.href}
        href={item.href}
        target="_blank"
        rel="noopener noreferrer"
        title={rail ? item.label : undefined}
        className={cn(navClass, rail && 'justify-center px-0')}
      >
        <span className="text-faint transition-colors group-hover:text-fg">{item.icon}</span>
        <span className={cn(rail && 'sr-only')}>{item.label}</span>
        {!rail && <ExternalLink className="ml-auto !size-3.5 text-faint" aria-hidden />}
      </a>
    ) : (
      <Link
        key={item.href}
        href={item.href}
        aria-current={isActive(item.href) ? 'page' : undefined}
        title={rail ? item.label : undefined}
        onClick={(e) => void guardedNavigate(e, item.href)}
        className={cn(
          'group flex items-center gap-3 rounded-[10px] px-2.5 py-[7px] text-[13.5px] font-medium transition [&_svg]:size-[17px]',
          rail && 'justify-center px-0',
          isActive(item.href)
            ? 'bg-surface text-fg shadow-xs ring-1 ring-border contrast:bg-accent contrast:text-on-accent contrast:ring-accent'
            : 'text-muted hover:bg-surface/60 hover:text-fg',
        )}
      >
        <span
          className={cn(
            'transition-colors',
            isActive(item.href) ? 'text-accent contrast:text-on-accent' : 'text-faint group-hover:text-fg',
          )}
        >
          {item.icon}
        </span>
        <span className={cn('truncate', rail && 'sr-only')}>{item.label}</span>
      </Link>
    );

  const logout = async () => {
    if (hasUnsavedChanges() && !(await confirmDiscard())) return;
    const res = await post<{ ok: boolean; redirect?: string | null }>('/api/auth/logout').catch(() => null);
    // Signed in with single sign-on: end the session at the provider too (it sends the browser back to /login).
    if (res?.redirect) {
      clearUserData();
      return window.location.assign(res.redirect);
    }
    await refresh();
    clearUserData();
  };

  const heading = (label: string, rail: boolean, first = false) =>
    rail ? (
      <div className={cn('mx-2 border-t border-border', first ? 'mt-1 mb-2' : 'my-3')} role="separator" aria-label={label} />
    ) : (
      <div className={cn('px-2.5 pb-2 text-[11px] font-medium tracking-wide text-faint uppercase', first ? 'pt-1' : 'pt-5')}>{label}</div>
    );

  /** The sidebar; `rail`: folded to its icons (only on wide screens, the menu of small ones is always whole). */
  const sidebarFor = (rail: boolean) => (
    <div className="flex h-full flex-col">
      <div className={cn('pt-5 pb-4', rail ? 'flex justify-center px-2' : 'px-4')}>
        {rail ? <Logo /> : <Wordmark version={session?.version} />}
      </div>
      <div className={cn('pb-4', rail ? 'px-2' : 'px-3')}>
        <button
          onClick={() => setPalette(true)}
          title={rail ? `${t('Search or jump to…')} (${isMac ? '⌘' : 'Ctrl'} K)` : undefined}
          aria-label={rail ? t('Search or jump to…') : undefined}
          className={cn(
            'flex h-9 w-full items-center gap-2.5 rounded-[10px] border border-border bg-surface/70 text-[13px] text-faint shadow-xs transition hover:border-border-strong hover:bg-surface hover:text-muted',
            rail ? 'justify-center' : 'px-3',
          )}
        >
          <Search className="size-4 shrink-0" />
          {!rail && (
            <>
              <span className="flex-1 text-left">{t('Search or jump to…')}</span>
              <span className="kbd">{isMac ? '⌘' : 'Ctrl'} K</span>
            </>
          )}
        </button>
      </div>
      <nav className={cn('flex flex-1 flex-col gap-0.5 overflow-y-auto', rail ? 'px-2' : 'px-3')} aria-label={t('Main')}>
        {heading(t('Workspace'), rail, true)}
        {nav.map((n) => renderItem(n, rail))}
        {views.length > 0 && (
          <>
            {heading(t('Views'), rail)}
            {views.map((v) => (
              <div key={v.id} className={cn('group/view relative', !rail && v.own && '[&>a]:pr-9')}>
                {renderItem({ href: `/documents${searchFromState(v.filter)}`, label: v.name, icon: <Bookmark /> }, rail)}
                {/* Rename and delete (#1171): on hover or focus, always on touch screens. */}
                {!rail && (
                  <EditViewButton
                    view={v}
                    className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 group-focus-within/view:opacity-100 group-hover/view:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                  />
                )}
              </div>
            ))}
          </>
        )}
        {automation.some((n) => !n.hidden) && heading(t('AI & automation'), rail)}
        {automation.map((n) => renderItem(n, rail))}
        {heading(t('Administration'), rail)}
        {administration.map((n) => renderItem(n, rail))}
      </nav>
      <div className={cn('space-y-2', rail ? 'p-2' : 'p-3')}>
        <UploadPulse rail={rail} />
        <ProcessingPulse rail={rail} />
        <UserMenu rail={rail} onLogout={() => void logout()} onSupport={support.show} onNavigate={(href) => void go(href)} />
      </div>
    </div>
  );

  return (
    <div className="flex h-full" style={{ '--sidebar-w': folded ? '68px' : '252px' } as CSSProperties}>
      <aside className="relative hidden w-[var(--sidebar-w)] shrink-0 transition-[width] duration-200 lg:block">
        {sidebarFor(folded)}
        {/* On the edge to the page, so that neither the name nor the search lose room (wide screens only). */}
        <button
          type="button"
          onClick={() => setFolded(!folded)}
          aria-label={folded ? t('Expand the sidebar') : t('Collapse the sidebar')}
          title={folded ? t('Expand the sidebar') : t('Collapse the sidebar')}
          aria-expanded={!folded}
          className="absolute top-[26px] -right-3 z-30 flex size-6 items-center justify-center rounded-full border border-border bg-surface text-faint shadow-xs transition hover:border-border-strong hover:text-fg"
        >
          {folded ? <ChevronRight className="size-3.5" /> : <ChevronLeft className="size-3.5" />}
        </button>
      </aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div
            className="animate-backdrop absolute inset-0 bg-[rgb(10_10_20/0.35)] backdrop-blur-[2px]"
            onClick={() => setOpen(false)}
          />
          <aside
            ref={drawer}
            role="dialog"
            aria-modal="true"
            aria-label={t('Menu')}
            tabIndex={-1}
            className="animate-in absolute inset-y-0 left-0 w-[280px] max-w-[85vw] border-r border-border bg-canvas shadow-pop outline-none"
          >
            <button
              className="absolute top-5 right-3 rounded-lg p-1.5 text-muted hover:bg-surface"
              onClick={() => setOpen(false)}
              aria-label={t('Close menu')}
            >
              <X className="size-4" />
            </button>
            {sidebarFor(false)}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col lg:py-2 lg:pr-2">
        <header className="flex items-center gap-2 border-b border-border bg-canvas/85 px-3 py-2.5 backdrop-blur lg:hidden">
          <button
            className="rounded-lg p-2 text-muted hover:bg-surface"
            onClick={() => setOpen(true)}
            aria-label={t('Open menu')}
          >
            <Menu className="size-5" />
          </button>
          <Wordmark className="flex-1" />
          <button
            className="rounded-lg p-2 text-muted hover:bg-surface"
            onClick={() => setPalette(true)}
            aria-label={t('Search')}
          >
            <Search className="size-5" />
          </button>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto bg-sheet lg:rounded-[18px] lg:border lg:border-border lg:shadow-card">
          {children}
        </main>
      </div>
      <CommandPalette
        open={palette}
        onClose={() => setPalette(false)}
        pages={pageCommands}
        navigate={(href) => void go(href)}
        rag={rag}
        onScan={() => void scan()}
      />
      <SupportModal open={support.open} onClose={support.close} />
    </div>
  );
}

/** Standard page container. */
export function Page({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('mx-auto w-full px-4 py-6 sm:px-6 lg:px-10 lg:py-9', wide ? 'max-w-[1600px]' : 'max-w-[1280px]')}>
      {children}
    </div>
  );
}
