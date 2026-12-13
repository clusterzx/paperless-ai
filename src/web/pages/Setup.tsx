import { useEffect, useMemo, useState } from 'react';
import { Archive, ArrowLeft, ArrowRight, Bot, Check, Languages, Plug, Rocket, Sparkles, Workflow } from 'lucide-react';
import type { ConnectionTestResult, SessionInfo } from '@shared/api';
import { AuthShell, OrDivider } from './Login';
import { SsoButton } from '../components/singleSignOn';
import { RestoreBackup } from '../components/restoreBackup';
import { LANGUAGE_NAMES, PromptBasics } from '../components/promptWizardParts';
import { buildWizardPrompt, type PromptWizardAnswers } from '@shared/promptWizard';
import {
  AiSection,
  ConnectionSection,
  FunctionsSection,
  modelOf,
  ProcessingSection,
  type Config,
  type Locked,
} from '../components/settingsForms';
import { Alert, Button, Field, IconChip, Input, Spinner } from '../components/ui';
import { ApiError, currentSetupCode, errorMessage, get, post, setSetupCode } from '../lib/api';
import { useDraft } from '../lib/draft';
import { cn } from '../lib/format';
import { t, tr } from '../lib/i18n';
import { useSession } from '../lib/session';

interface Defaults {
  config: Config;
  locked: Locked;
  defaults: { systemPrompt: string; previousSystemPrompt?: string };
  localEmbeddings: boolean;
  needsUser: boolean;
  archive?: { defaultStorageDir: string; networkWarning: string | null };
}

function ModeCard({
  active,
  onClick,
  icon,
  title,
  children,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex h-full flex-col gap-3 rounded-2xl border p-5 text-left transition disabled:opacity-60',
        active ? 'border-accent bg-accent-soft/40 ring-4 ring-accent/15' : 'border-border bg-surface hover:border-border-strong',
      )}
    >
      <div className="flex items-center gap-3">
        <IconChip tone={active ? 'accent' : 'neutral'}>{icon}</IconChip>
        <span className="font-semibold text-fg">{title}</span>
        {active && <Check className="ml-auto size-4 text-accent" />}
      </div>
      <div className="text-sm text-muted">{children}</div>
    </button>
  );
}

function passwordScore(pw: string): { score: number; label: string } {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  const labels = [t('Too short'), t('Weak'), t('Fair'), t('Good'), t('Strong'), t('Very strong')];
  return { score, label: pw.length < 8 ? labels[0] : labels[score] };
}

export default function SetupPage() {
  const { session, refresh } = useSession();
  const [defaults, setDefaults] = useState<Defaults | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [needsCode, setNeedsCode] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const load = () =>
    get<Defaults>('/api/setup/defaults')
      .then((d) => {
        setNeedsCode(false);
        setDefaults(d);
      })
      .catch((err) => {
        // Credentials were configured before the first account: the setup asks for the code from the log.
        if (err instanceof ApiError && err.body?.code === 'setup_code_required') {
          if (currentSetupCode()) setLoadError(t('This setup code is not right – copy it from the log again.'));
          setNeedsCode(true);
          return;
        }
        setLoadError(errorMessage(err));
      });
  useEffect(() => {
    void load();
  }, []);

  if (needsCode)
    return <SetupCodeForm error={loadError} onCode={(code) => (setLoadError(null), setSetupCode(code), void load())} />;
  if (loadError) {
    return (
      <AuthShell title={t('Setup')}>
        <Alert tone="danger">{loadError}</Alert>
      </AuthShell>
    );
  }
  if (!defaults) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-6" />
      </div>
    );
  }
  // A fresh installation can also come back from a backup (#1076).
  if (restoring && defaults.needsUser) return <RestoreBackup onBack={() => setRestoring(false)} />;
  return (
    <Wizard
      defaults={defaults}
      login={session?.login ?? { password: true, sso: null, appSso: false }}
      onDone={refresh}
      onRestore={defaults.needsUser ? () => setRestoring(true) : undefined}
    />
  );
}

/** The code from the server log that protects credentials configured before the first account. */
function SetupCodeForm({ error, onCode }: { error: string | null; onCode: (code: string) => void }) {
  const [code, setCode] = useState('');
  return (
    <AuthShell title={t('Setup code')}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) onCode(code.trim());
        }}
      >
        <p className="text-sm text-muted">
          {tr(
            'Paperless-AI was already given credentials (e.g. the Paperless-ngx token) before its first account. To make sure that only you create the administrator who gets them, enter the setup code. It is in the log of Paperless-AI – {command} – and in the file {file}.',
            {
              command: <code className="kbd">docker logs paperless-ai</code>,
              file: <code className="kbd">data/setup-code</code>,
            },
          )}
        </p>
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label={t('Setup code')}>
          <Input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="XXXX-XXXX-XXXX"
            autoFocus
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Button type="submit" variant="primary" className="w-full" disabled={!code.trim()}>
          {t('Continue')}
        </Button>
      </form>
    </AuthShell>
  );
}

type StepId = 'account' | 'archive' | 'paperless' | 'ai' | 'processing' | 'prompt' | 'finish';

function Wizard({
  defaults,
  login,
  onDone,
  onRestore,
}: {
  defaults: Defaults;
  login: SessionInfo['login'];
  onDone: () => Promise<unknown>;
  onRestore?: () => void;
}) {
  const [draft, set] = useDraft<Config>(defaults.config);
  const locked = defaults.locked;
  const builtin = draft.archive.mode === 'builtin';
  const [libraryName, setLibraryName] = useState(t('Archive'));
  // The first prompt comes from the prompt wizard's basics (#1083), unless a prompt is already set:
  // by an environment variable, or one kept from an earlier installation.
  const askPrompt =
    !locked['processing.systemPrompt'] && defaults.config.processing.systemPrompt.trim() === defaults.defaults.systemPrompt.trim();
  const answers = draft.processing.promptWizard;
  const steps = useMemo<{ id: StepId; label: string }[]>(
    () => [
      ...(defaults.needsUser ? [{ id: 'account' as const, label: t('Account') }] : []),
      { id: 'archive', label: t('Archive') },
      ...(builtin ? [] : [{ id: 'paperless' as const, label: 'Paperless-ngx' }]),
      { id: 'ai', label: t('AI provider') },
      { id: 'processing', label: t('Processing') },
      ...(askPrompt ? [{ id: 'prompt' as const, label: t('Prompt') }] : []),
      { id: 'finish', label: t('Finish') },
    ],
    [defaults.needsUser, builtin, askPrompt],
  );
  const [index, setIndex] = useState(0);
  const step = steps[index].id;
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  // A failed single sign-on on a fresh installation comes back as /setup?sso_error=…
  const [error, setError] = useState<string | null>(() => new URLSearchParams(window.location.search).get('sso_error'));
  const [busy, setBusy] = useState(false);
  const [canForce, setCanForce] = useState(false);
  /** Without the password login the first account can only come from single sign-on. */
  const ssoOnly = !login.password && Boolean(login.sso);
  const pw = passwordScore(password);

  const next = async () => {
    setError(null);
    if (step === 'account') {
      if (!username.trim()) return setError(t('Please choose a username'));
      if (password.length < 8) return setError(t('The password must be at least 8 characters long'));
      if (password !== confirm) return setError(t('The passwords do not match'));
    }
    if (step === 'paperless') {
      setBusy(true);
      try {
        const res = await post<ConnectionTestResult>('/api/setup/test-paperless', {
          url: draft.paperless.url,
          token: draft.paperless.token,
        });
        if (!res.ok) return setError(res.message);
      } catch (err) {
        return setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
    }
    setIndex((i) => Math.min(i + 1, steps.length - 1));
  };

  const finish = async (force = false) => {
    setBusy(true);
    setError(null);
    try {
      await post('/api/setup', {
        username: defaults.needsUser ? username.trim() : undefined,
        password: defaults.needsUser ? password : undefined,
        config: {
          archive: draft.archive,
          ...(builtin
            ? { libraryName, ocr: locked['ocr.enabled'] ? {} : { enabled: true, mode: draft.ocr.mode } }
            : { paperless: draft.paperless }),
          ai: draft.ai,
          processing: askPrompt
            ? { ...draft.processing, promptWizard: { ...answers, used: true }, systemPrompt: buildWizardPrompt(answers) }
            : draft.processing,
          rag: draft.rag,
        },
        force,
      });
      await onDone();
    } catch (err) {
      setError(errorMessage(err));
      setCanForce(err instanceof ApiError && Boolean(err.body?.canForce));
    } finally {
      setBusy(false);
    }
  };

  const titles: Record<StepId, string> = {
    account: t('Create your account'),
    archive: t('Where do your documents live?'),
    paperless: t('Connect Paperless-ngx'),
    ai: t('Choose your AI provider'),
    processing: t('Processing'),
    prompt: t('How should the AI write?'),
    finish: t('Ready to go'),
  };
  const descriptions: Record<StepId, string> = {
    account: t('Protects the web interface'),
    archive: t('Paperless-ngx or the built-in archive'),
    paperless: t('URL and API token'),
    ai: t('Cloud, compatible API or local'),
    processing: t('What the AI may change'),
    prompt: t('Owners, language and titles'),
    finish: t('Review and start'),
  };
  const stepper = (
    <div className="max-w-sm">
      <h2 className="text-[30px] leading-[1.1] font-semibold tracking-[-0.035em] text-fg">
        {tr("Let's get you {setUp}", { setUp: <span className="text-gradient">{t('set up.')}</span> })}
      </h2>
      <p className="mt-3 text-[15px] text-muted">
        {t('A few steps and Paperless-AI starts organising your documents – no restart needed.')}
      </p>
      <ol className="mt-10">
        {steps.map((s, i) => (
          <li key={s.id} className="relative flex gap-4 pb-7 last:pb-0">
            {i < steps.length - 1 && (
              <span className={cn('absolute top-8 bottom-1 left-[13px] w-px', i < index ? 'bg-accent' : 'bg-white/12')} />
            )}
            <span
              className={cn(
                'relative flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold ring-1 transition',
                i < index
                  ? 'bg-accent text-on-accent ring-accent'
                  : i === index
                    ? 'bg-accent-soft text-accent-text ring-accent/60'
                    : 'text-faint ring-white/15',
              )}
            >
              {i < index ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <div className="pt-0.5">
              <div className={cn('text-sm font-medium', i <= index ? 'text-fg' : 'text-faint')}>{s.label}</div>
              <div className="text-xs text-faint">{descriptions[s.id]}</div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );

  return (
    <AuthShell
      title={titles[step]}
      subtitle={t('Step {n} of {total} · {description}', { n: index + 1, total: steps.length, description: descriptions[step] })}
      wide
      aside={stepper}
    >
      <div className="mb-8 h-1 overflow-hidden rounded-full bg-surface-3 lg:hidden">
        <div
          className="h-full rounded-full bg-accent transition-all"
          style={{ width: `${((index + 1) / steps.length) * 100}%` }}
        />
      </div>

      <div>
        {step === 'account' && login.sso && (
          <div className="max-w-md">
            <p className="mb-4 text-sm text-muted">
              {ssoOnly
                ? t(
                    'Sign in with your single sign-on account – it becomes the first Paperless-AI account. You come back here afterwards.',
                  )
                : t('Sign in with your single sign-on account – or create a local account with a password below.')}
            </p>
            <SsoButton label={login.sso} next="/setup" primary={ssoOnly} setupCode={currentSetupCode()} />
            {!ssoOnly && <OrDivider />}
          </div>
        )}
        {step === 'account' && !ssoOnly && (
          <div className="max-w-md space-y-4">
            <Field label={t('Username')}>
              <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoFocus />
            </Field>
            <Field
              label={t('Password')}
              hint={password ? t('Strength: {label}', { label: pw.label }) : t('At least 8 characters')}
            >
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
              <div className="mt-2 flex gap-1">
                {[0, 1, 2, 3, 4].map((i) => (
                  <span
                    key={i}
                    className={cn(
                      'h-1 flex-1 rounded-full',
                      i < pw.score ? (pw.score >= 3 ? 'bg-accent' : 'bg-warn') : 'bg-surface-3',
                    )}
                  />
                ))}
              </div>
            </Field>
            <Field label={t('Confirm password')} error={confirm && confirm !== password ? t('The passwords do not match') : null}>
              <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
            </Field>
          </div>
        )}
        {step === 'account' && onRestore && (
          <button type="button" className="mt-6 text-sm text-accent-text hover:underline" onClick={onRestore}>
            {t('Restore from a backup instead')}
          </button>
        )}
        {step === 'archive' && (
          <div className="space-y-6">
            <div role="radiogroup" aria-label={t('Archive')} className="grid gap-4 sm:grid-cols-2">
              <ModeCard
                active={!builtin}
                onClick={() => set('archive.mode', 'paperless')}
                icon={<Plug />}
                title={t('With Paperless-ngx')}
                disabled={Boolean(locked['archive.mode'])}
              >
                {t(
                  'Paperless-AI runs next to your Paperless-ngx: it analyses, enriches and searches the documents there. Nothing changes in how you use Paperless-ngx.',
                )}
              </ModeCard>
              <ModeCard
                active={builtin}
                onClick={() => set('archive.mode', 'builtin')}
                icon={<Archive />}
                title={t('Built-in archive')}
                disabled={Boolean(locked['archive.mode'])}
              >
                {t(
                  'Paperless-AI is the archive: upload, watch folder, e-mail and WebDAV, versions, libraries for several users, workflows. No Paperless-ngx, Redis or Postgres needed.',
                )}
              </ModeCard>
            </div>
            {builtin && (
              <div className="space-y-4">
                {defaults.archive?.networkWarning && <Alert tone="warn">{defaults.archive.networkWarning}</Alert>}
                <Field
                  label={t('Name of the first library')}
                  hint={t('More libraries (e.g. per family member) can be added later.')}
                >
                  <Input value={libraryName} onChange={(e) => setLibraryName(e.target.value)} />
                </Field>
                <Field
                  label={t('File storage')}
                  hint={t('Where the files are kept. Empty: {dir}', {
                    dir: defaults.archive?.defaultStorageDir ?? 'data/library',
                  })}
                  locked={locked['archive.builtin.storageDir']}
                >
                  <Input
                    value={draft.archive.builtin.storageDir}
                    onChange={(e) => set('archive.builtin.storageDir', e.target.value)}
                    placeholder={defaults.archive?.defaultStorageDir}
                    disabled={Boolean(locked['archive.builtin.storageDir'])}
                  />
                </Field>
                <Field
                  label={t('Watch folder (optional)')}
                  hint={t('Files dropped here (e.g. by a scanner) are imported and removed from the folder.')}
                  locked={locked['archive.builtin.consumeDir']}
                >
                  <Input
                    value={draft.archive.builtin.consumeDir}
                    onChange={(e) => set('archive.builtin.consumeDir', e.target.value)}
                    placeholder="/consume"
                    disabled={Boolean(locked['archive.builtin.consumeDir'])}
                  />
                </Field>
                <p className="text-xs text-muted">
                  {t(
                    'OCR is switched on for the built-in archive: scans are read with PaddleOCR, digital PDFs keep their own text.',
                  )}
                </p>
              </div>
            )}
          </div>
        )}
        {step === 'paperless' && (
          <div className="space-y-4">
            <div>
              <p className="text-sm text-muted">
                {t(
                  'Works with Paperless-ngx 2.x and 3.x. The API user needs permission to view and change documents, tags, correspondents, document types and custom fields.',
                )}
              </p>
            </div>
            <ConnectionSection draft={draft} set={set} locked={locked} apiBase="setup" />
          </div>
        )}
        {step === 'ai' && (
          <div className="space-y-4">
            <div>
              <p className="text-sm text-muted">
                {t('Use a local model with Ollama for full privacy, or any OpenAI-compatible service.')}
              </p>
            </div>
            <AiSection draft={draft} set={set} locked={locked} apiBase="setup" />
          </div>
        )}
        {step === 'processing' && (
          <div className="space-y-6">
            <div>
              <p className="text-sm text-muted">
                {t(
                  'Decide which documents are analyzed and what the AI may change. You can refine everything later in the settings.',
                )}
              </p>
            </div>
            <ProcessingSection draft={draft} set={set} locked={locked} />
            <div className="border-t border-border pt-6">
              <h3 className="mb-4 text-sm font-semibold">{t('What should the AI fill in?')}</h3>
              <FunctionsSection draft={draft} set={set} locked={locked} />
            </div>
          </div>
        )}
        {step === 'prompt' && (
          <div className="space-y-6">
            <p className="text-sm text-muted">
              {t('These answers make the prompt the AI works with. Tags, document types and own rules can be refined later with the prompt wizard (Settings → Prompts & rules).')}
            </p>
            <PromptBasics
              answers={answers}
              onChange={<K extends keyof PromptWizardAnswers>(key: K, value: PromptWizardAnswers[K]) => set(`processing.promptWizard.${key}`, value)}
            />
          </div>
        )}
        {step === 'finish' && (
          <div className="space-y-5">
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
              {[
                builtin
                  ? {
                      icon: <Archive />,
                      label: t('Archive'),
                      value: draft.archive.builtin.consumeDir
                        ? t('Built-in · library “{name}” · watch folder {dir}', {
                            name: libraryName,
                            dir: draft.archive.builtin.consumeDir,
                          })
                        : t('Built-in · library “{name}”', { name: libraryName }),
                    }
                  : { icon: <Plug />, label: 'Paperless-ngx', value: draft.paperless.url },
                {
                  icon: <Bot />,
                  label: t('AI provider'),
                  value: `${draft.ai.provider} · ${modelOf(draft.ai)}`,
                },
                {
                  icon: <Workflow />,
                  label: t('Automatic processing'),
                  value: draft.processing.automatic
                    ? draft.processing.onlyTagged
                      ? t('On ({interval}) · only documents tagged {tags}', {
                          interval: draft.processing.scanInterval,
                          tags: draft.processing.tags.join(', ') || '–',
                        })
                      : t('On ({interval}) · all documents', { interval: draft.processing.scanInterval })
                    : t('Off'),
                },
                ...(askPrompt
                  ? [
                      {
                        icon: <Languages />,
                        label: t('Prompt'),
                        value:
                          answers.language === 'fixed' && answers.fixedLanguage.trim()
                            ? t('Always in {language}', { language: LANGUAGE_NAMES[answers.fixedLanguage] ?? answers.fixedLanguage })
                            : t('In the language of the document'),
                      },
                    ]
                  : []),
                {
                  icon: <Sparkles />,
                  label: t('Ask your archive'),
                  value: draft.rag.enabled
                    ? t('On · embeddings: {provider}', { provider: draft.rag.embeddingProvider })
                    : t('Off'),
                },
              ].map((r) => (
                <li key={r.label} className="flex items-center gap-3.5 px-4 py-3.5">
                  <IconChip tone="accent">{r.icon}</IconChip>
                  <div className="min-w-0">
                    <div className="text-xs text-muted">{r.label}</div>
                    <div className="truncate text-sm font-medium text-fg">{r.value}</div>
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-sm text-muted">{t('No restart required – processing and indexing start right after saving.')}</p>
          </div>
        )}

        {error && (
          <Alert tone="danger" className="mt-5">
            {error}
          </Alert>
        )}

        <div className="mt-8 flex items-center justify-between gap-3 border-t border-border pt-6">
          <Button
            variant="ghost"
            icon={<ArrowLeft className="size-4" />}
            disabled={index === 0 || busy}
            onClick={() => setIndex((i) => i - 1)}
          >
            {t('Back')}
          </Button>
          {step === 'finish' ? (
            <div className="flex gap-2">
              {canForce && (
                <Button variant="ghost" onClick={() => finish(true)} disabled={busy}>
                  {t('Save anyway')}
                </Button>
              )}
              <Button
                variant="primary"
                size="lg"
                icon={<Rocket className="size-4" />}
                loading={busy}
                onClick={() => finish(false)}
              >
                {t('Finish setup')}
              </Button>
            </div>
          ) : step === 'account' && ssoOnly ? null : (
            <Button variant="primary" size="lg" loading={busy} onClick={next}>
              {t('Continue')} <ArrowRight className="size-4" />
            </Button>
          )}
        </div>
      </div>
    </AuthShell>
  );
}
