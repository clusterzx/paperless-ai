import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SessionInfo } from '@shared/api';
import { get, onUnauthorized, patch } from './api';
import { forgetList } from './documentList';
import { t } from './i18n';

interface SessionContextValue {
  session: SessionInfo | null;
  refresh: () => Promise<SessionInfo | null>;
}

const SessionContext = createContext<SessionContextValue>({ session: null, refresh: async () => null });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const refresh = useCallback(async () => {
    try {
      const s = await get<SessionInfo>('/api/session');
      setSession(s);
      return s;
    } catch {
      const fallback: SessionInfo = {
        authenticated: false,
        setupRequired: false,
        needsUser: false,
        version: '',
        features: { rag: false, calendar: false },
        archive: null,
        login: { password: true, sso: null, appSso: false },
        setupCode: false,
      };
      setSession(fallback);
      return fallback;
    }
  }, []);
  useEffect(() => {
    void refresh();
    return onUnauthorized(() => {
      setSession((s) => (s ? { ...s, authenticated: false, user: undefined } : s));
    });
  }, [refresh]);
  return <SessionContext.Provider value={{ session, refresh }}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);

// ------------------------------------------------------------------ theme

export type ThemePref = 'light' | 'dark' | 'system';

function apply(pref: ThemePref) {
  const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

type ThemeContextValue = [ThemePref, (pref: ThemePref) => void];

const ThemeContext = createContext<ThemeContextValue>(['system', () => undefined]);

export const ACCENTS = [
  { id: 'iris', label: t('Iris'), swatch: '#5b3ff3' },
  { id: 'ocean', label: t('Ocean'), swatch: '#1d5fe0' },
  { id: 'emerald', label: t('Emerald'), swatch: '#04805a' },
  { id: 'amber', label: t('Amber'), swatch: '#c2570c' },
  { id: 'rose', label: t('Rose'), swatch: '#d1204f' },
] as const;
export type Accent = (typeof ACCENTS)[number]['id'];

const AccentContext = createContext<[Accent, (a: Accent) => void]>(['iris', () => undefined]);

function applyAccent(accent: Accent) {
  if (accent === 'iris') delete document.documentElement.dataset.accent;
  else document.documentElement.dataset.accent = accent;
}

/** One theme state for the whole app; keeps "system" in sync with the OS. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [pref, setPref] = useState<ThemePref>(() => {
    try {
      return (localStorage.getItem('pai-theme') as ThemePref) || 'system';
    } catch {
      return 'system';
    }
  });
  useEffect(() => {
    apply(pref);
    if (pref !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => apply('system');
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [pref]);
  const set = useCallback((next: ThemePref) => {
    try {
      localStorage.setItem('pai-theme', next);
    } catch {
      /* ignore */
    }
    setPref(next);
  }, []);
  const value = useMemo<ThemeContextValue>(() => [pref, set], [pref, set]);

  const [accent, setAccentState] = useState<Accent>(() => {
    try {
      const saved = localStorage.getItem('pai-accent');
      return ACCENTS.some((a) => a.id === saved) ? (saved as Accent) : 'iris';
    } catch {
      return 'iris';
    }
  });
  useEffect(() => applyAccent(accent), [accent]);
  const setAccent = useCallback((a: Accent) => {
    try {
      localStorage.setItem('pai-accent', a);
    } catch {
      /* ignore */
    }
    setAccentState(a);
  }, []);
  const accentValue = useMemo<[Accent, (a: Accent) => void]>(() => [accent, setAccent], [accent, setAccent]);

  return (
    <ThemeContext.Provider value={value}>
      <AccentContext.Provider value={accentValue}>{children}</AccentContext.Provider>
    </ThemeContext.Provider>
  );
}

export const useTheme = () => useContext(ThemeContext);
/** Accent colour of the interface (kept in this browser). */
export const useAccent = () => useContext(AccentContext);

// ------------------------------------------------------------------ style (#1116)

/** "Bold & high contrast" or the standard look; kept with the account, so it follows the user to every device. */
export type Contrast = 'standard' | 'high';
const CONTRAST_KEY = 'pai-contrast';

const prefersMore = () => window.matchMedia('(prefers-contrast: more)').matches;

function applyContrast(pref: Contrast | null) {
  if (pref === 'high' || (pref === null && prefersMore())) document.documentElement.dataset.contrast = 'high';
  else delete document.documentElement.dataset.contrast;
}

function storeContrast(pref: Contrast | null) {
  try {
    if (pref) localStorage.setItem(CONTRAST_KEY, pref);
    else localStorage.removeItem(CONTRAST_KEY);
  } catch {
    /* ignore */
  }
}

/** [the style in use, set it] */
const ContrastContext = createContext<[Contrast, (c: Contrast) => void]>(['standard', () => undefined]);

/**
 * The style of the account. This browser keeps a copy, so that the first page (and the sign-in page)
 * already has it; the account decides once it is known. Not chosen yet: as the system asks
 * (`prefers-contrast: more`).
 */
export function ContrastProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const [pref, setPref] = useState<Contrast | null>(() => {
    try {
      const saved = localStorage.getItem(CONTRAST_KEY);
      return saved === 'high' || saved === 'standard' ? saved : null;
    } catch {
      return null;
    }
  });
  const fromAccount = session?.user ? (session.user.contrast ?? null) : undefined;
  useEffect(() => {
    if (fromAccount === undefined) return;
    setPref(fromAccount);
    storeContrast(fromAccount);
  }, [fromAccount]);
  const [system, setSystem] = useState(prefersMore);
  useEffect(() => {
    applyContrast(pref);
    if (pref !== null) return;
    const mq = window.matchMedia('(prefers-contrast: more)');
    const onChange = () => {
      setSystem(mq.matches);
      applyContrast(null);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [pref]);
  const set = useCallback((next: Contrast) => {
    setPref(next);
    storeContrast(next);
    void patch('/api/account/profile', { contrast: next }).catch(() => undefined);
  }, []);
  const effective: Contrast = pref ?? (system ? 'high' : 'standard');
  const value = useMemo<[Contrast, (c: Contrast) => void]>(() => [effective, set], [effective, set]);
  return <ContrastContext.Provider value={value}>{children}</ContrastContext.Provider>;
}

export const useContrast = () => useContext(ContrastContext);

// ------------------------------------------------------------------ sign-out

/** Remove data of the signed-in user kept in this browser (Ask conversations and filters). */
export function clearUserData(): void {
  forgetList();
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) if (key?.startsWith('pai-ask-')) localStorage.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}
