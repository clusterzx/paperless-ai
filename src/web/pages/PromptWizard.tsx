import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import {
  ArrowLeft,
  ArrowRight,
  BookMarked,
  Building2,
  Check,
  Copy,
  FlaskConical,
  Heading,
  Home,
  Languages,
  ListChecks,
  NotebookPen,
  Play,
  Save,
  Search,
  Tags,
  Wand2,
} from 'lucide-react';
import type { AnalysisResult, DocumentSummary, PromptLibrary } from '@shared/api';
import {
  buildWizardPrompt,
  TAG_AVOID_LABELS,
  TITLE_PLACEHOLDERS,
  WIZARD_LANGUAGES,
  type PromptWizardAnswers,
} from '@shared/promptWizard';
import type { Config } from '../components/settingsForms';
import { Page } from '../components/Layout';
import { SavePromptModal } from '../components/promptLibrary';
import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  Input,
  NumberInput,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  TagInput,
  Textarea,
  useConfirm,
  useToast,
} from '../components/ui';
import { errorMessage, get, post, put, qs } from '../lib/api';
import { useAsync, useDebounced, useUnsavedChanges } from '../lib/hooks';
import { cn } from '../lib/format';
import { useMetadata } from '../lib/metadata';
import { t } from '../lib/i18n';

type Processing = Config['processing'];
/** The part of the processing settings the wizard decides. */
type WizardState = {
  answers: PromptWizardAnswers;
  useExistingData: boolean;
  restrict: Processing['restrict'];
  functions: Processing['functions'];
};

interface SettingsResponse {
  config: Config;
  locked: Record<string, string>;
  defaults: { systemPrompt: string };
}

const STEPS = [
  { id: 'archive', title: t('Your archive'), icon: <Home className="size-4" /> },
  { id: 'language', title: t('Language'), icon: <Languages className="size-4" /> },
  { id: 'title', title: t('Titles'), icon: <Heading className="size-4" /> },
  { id: 'tags', title: t('Tags'), icon: <Tags className="size-4" /> },
  { id: 'names', title: t('Correspondents & types'), icon: <Building2 className="size-4" /> },
  { id: 'changes', title: t('What may change'), icon: <ListChecks className="size-4" /> },
  { id: 'extra', title: t('Own rules'), icon: <NotebookPen className="size-4" /> },
  { id: 'test', title: t('Test & save'), icon: <FlaskConical className="size-4" /> },
] as const;

const CONTEXT_EXAMPLES = [
  'Private household in Germany',
  'Family with children, house owner',
  'Freelancer (IT consulting)',
  'Small business with employees',
];
const EXTRA_EXAMPLES = [
  'Bank statements: title “Account statement <bank> <month year>”.',
  'Payslips get the document type “Payslip” and the tag “Salary”.',
  'Medical documents always get the tag “Health”.',
  'Documents about the car always get the tag “Car” plus the licence plate if mentioned.',
];
const TYPE_SUGGESTIONS = [
  'Invoice',
  'Receipt',
  'Contract',
  'Letter',
  'Statement',
  'Notice',
  'Payslip',
  'Insurance policy',
  'Tax assessment',
  'Certificate',
  'Offer',
  'Reminder',
];
/** Names of the languages in WIZARD_LANGUAGES, in the language of the interface (the value stays English: it goes into the prompt). */
const LANGUAGE_NAMES: Record<string, string> = {
  German: t('German'),
  English: t('English'),
  French: t('French'),
  Spanish: t('Spanish'),
  Italian: t('Italian'),
  Dutch: t('Dutch'),
  Portuguese: t('Portuguese'),
  Polish: t('Polish'),
  Swedish: t('Swedish'),
  Danish: t('Danish'),
  Czech: t('Czech'),
  Turkish: t('Turkish'),
};
/** The labels of TAG_AVOID_LABELS in the language of the interface. */
const TAG_AVOID_TEXT: Record<keyof typeof TAG_AVOID_LABELS, string> = {
  years: t('Years and dates (“2024”)'),
  correspondents: t('The correspondent (“Amazon”)'),
  documentTypes: t('The document type (“Invoice”)'),
  generic: t('Meaningless tags (“Document”, “Scan”, “Misc”)'),
};
/** What the placeholders of the title pattern mean – for the hint (the prompt explains them with TITLE_PLACEHOLDERS). */
const PLACEHOLDER_TEXT: Record<string, string> = {
  '{correspondent}': t('sender in short form'),
  '{type}': t('document type'),
  '{subject}': t('what the document is about, in a few words'),
  '{date}': t('month and year of the document'),
  '{reference}': t('invoice, policy, contract or customer number'),
};

/** Example title per style, so the choice is concrete. */
function exampleTitle(a: PromptWizardAnswers): string {
  if (a.titleStyle === 'short') return t('Electricity bill');
  if (a.titleStyle === 'pattern') {
    return a.titlePattern
      .replace('{correspondent}', 'Stadtwerke')
      .replace('{type}', t('Invoice'))
      .replace('{subject}', t('Electricity'))
      .replace('{date}', t('October 2026'))
      .replace('{reference}', t('No. 4711'))
      .replace(/\s+/g, ' ')
      .trim();
  }
  return `${t('Electricity bill')}${a.titleDate ? ` ${t('October 2026')}` : ''}${a.titleReference ? ` – ${t('invoice 4711')}` : ''}`;
}

function Choice<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; title: string; text: ReactNode }[];
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded-xl border p-3 text-left transition',
            value === o.value
              ? 'border-accent bg-accent-soft/50 ring-1 ring-accent'
              : 'border-border hover:border-border-strong hover:bg-surface-2',
          )}
        >
          <div className="flex items-center justify-between text-sm font-medium">
            {o.title}
            {value === o.value && <Check className="size-4 text-accent" />}
          </div>
          <div className="mt-1 text-xs text-muted">{o.text}</div>
        </button>
      ))}
    </div>
  );
}

function TestPanel({ state, prompt }: { state: WizardState; prompt: string }) {
  const meta = useMetadata();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const q = useDebounced(query, 400);
  const docs = useAsync(
    (signal) => get<DocumentSummary[]>(`/api/playground/documents${qs({ limit: 8, query: q || undefined })}`, signal),
    [q],
  );
  const [picked, setPicked] = useState<number[]>([]);
  const [results, setResults] = useState<Record<number, { result?: AnalysisResult; error?: string; running?: boolean }>>({});
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!picked.length && docs.data?.length) setPicked(docs.data.slice(0, 2).map((d) => d.id));
  }, [docs.data, picked.length]);

  const run = async () => {
    setRunning(true);
    const processing = { ...state, promptWizard: { ...state.answers, used: true }, usePromptTags: false };
    for (const id of picked) {
      setResults((r) => ({ ...r, [id]: { running: true } }));
      try {
        const result = await post<AnalysisResult>(`/api/documents/${id}/analyze`, { prompt, processing });
        setResults((r) => ({ ...r, [id]: { result } }));
      } catch (err) {
        setResults((r) => ({ ...r, [id]: { error: errorMessage(err) } }));
      }
    }
    setRunning(false);
    toast.success(t('Test finished – nothing was changed'));
  };

  const byId = new Map((docs.data ?? []).map((d) => [d.id, d]));
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">{t('Try the new prompt on a few documents. Nothing is saved or changed.')}</p>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
        <Input className="pl-9" placeholder={t('Search documents…')} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        {docs.loading && !docs.data && <Skeleton className="h-8 w-full" />}
        {docs.data?.map((d) => {
          const on = picked.includes(d.id);
          return (
            <button
              key={d.id}
              type="button"
              aria-pressed={on}
              onClick={() => setPicked((p) => (on ? p.filter((x) => x !== d.id) : [...p, d.id].slice(-3)))}
              className={cn(
                'max-w-[16rem] truncate rounded-full border px-3 py-1 text-xs transition',
                on ? 'border-accent bg-accent-soft/60 text-fg' : 'border-border text-muted hover:text-fg',
              )}
            >
              #{d.id} {d.title}
            </button>
          );
        })}
      </div>
      <Button variant="primary" icon={<Play className="size-4" />} loading={running} disabled={!picked.length} onClick={run}>
        {picked.length === 1 ? t('Test on {n} document', { n: picked.length }) : t('Test on {n} documents', { n: picked.length })}
      </Button>
      <div className="space-y-3">
        {picked
          .filter((id) => results[id])
          .map((id) => {
            const r = results[id];
            const d = byId.get(id);
            const s = r.result?.suggestion;
            return (
              <div key={id} className="rounded-xl border border-border p-3 text-sm">
                <div className="text-xs text-faint">
                  #{id} · {t('now: {title}', { title: d?.title ?? '…' })}
                  {d?.correspondent ? ` · ${meta.correspondentName(d.correspondent)}` : ''}
                </div>
                {r.running && <Skeleton className="mt-2 h-10" />}
                {r.error && (
                  <Alert tone="danger" className="mt-2">
                    {r.error}
                  </Alert>
                )}
                {s && (
                  <div className="mt-1.5 space-y-1">
                    <div className="font-medium">{s.title ?? '–'}</div>
                    <div className="flex flex-wrap gap-1">
                      {s.correspondent && <Badge tone="accent">{s.correspondent}</Badge>}
                      {s.document_type && <Badge tone="info">{s.document_type}</Badge>}
                      {s.tags.map((tag) => (
                        <Badge key={tag}>{tag}</Badge>
                      ))}
                      {s.document_date && <Badge>{s.document_date}</Badge>}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}

export default function PromptWizardPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [, navigate] = useLocation();
  const library = useAsync((signal) => get<PromptLibrary>('/api/prompts', signal), []);
  const [keeping, setKeeping] = useState(false);
  const meta = useMetadata();
  const [loaded, setLoaded] = useState<SettingsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [state, setState] = useState<WizardState | null>(null);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    get<SettingsResponse>('/api/settings')
      .then((r) => {
        setLoaded(r);
        const p = r.config.processing;
        setState({ answers: p.promptWizard, useExistingData: p.useExistingData, restrict: p.restrict, functions: p.functions });
      })
      .catch((err) => setLoadError(errorMessage(err)));
  }, []);

  const prompt = useMemo(() => (state ? buildWizardPrompt(state.answers) : ''), [state]);
  const initial = useMemo(() => {
    if (!loaded) return null;
    const p = loaded.config.processing;
    return JSON.stringify({
      answers: p.promptWizard,
      useExistingData: p.useExistingData,
      restrict: p.restrict,
      functions: p.functions,
    });
  }, [loaded]);
  const dirty = Boolean(state && initial && !saved && JSON.stringify(state) !== initial);
  useUnsavedChanges(dirty);

  if (loadError) {
    return (
      <Page>
        <Alert tone="danger">{loadError}</Alert>
      </Page>
    );
  }
  if (!loaded || !state) {
    return (
      <Page>
        <Skeleton className="h-96 rounded-xl" />
      </Page>
    );
  }

  const p = loaded.config.processing;
  const locked = loaded.locked;
  const a = state.answers;
  const setA = <K extends keyof PromptWizardAnswers>(key: K, value: PromptWizardAnswers[K]) =>
    setState((s) => s && { ...s, answers: { ...s.answers, [key]: value } });
  // The prompt in the settings was written or edited by hand – saving replaces it.
  const savedPrompt = p.systemPrompt.trim();
  const manualPrompt =
    savedPrompt !== '' &&
    savedPrompt !== buildWizardPrompt(p.promptWizard).trim() &&
    savedPrompt !== loaded.defaults.systemPrompt.trim();
  const promptLocked = locked['processing.systemPrompt'];

  const save = async () => {
    if (manualPrompt) {
      const ok = await confirm({
        title: t('Replace your current prompt?'),
        message: p.promptWizard.used
          ? t('The prompt was edited by hand after the wizard created it. Saving replaces it with the prompt of the wizard.')
          : t(
              'Saving replaces your current system prompt with the prompt of the wizard. You can copy the old one from Settings → Prompt first.',
            ),
        confirmLabel: t('Replace prompt'),
        danger: true,
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      await put('/api/settings', {
        config: {
          processing: {
            systemPrompt: prompt,
            usePromptTags: false,
            promptWizard: { ...a, used: true },
            useExistingData: state.useExistingData,
            restrict: state.restrict,
            functions: state.functions,
          },
        },
      });
      setSaved(true);
      toast.success(t('Prompt saved – new documents are analyzed with it'));
      navigate('/settings?tab=prompt');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const current = STEPS[step];
  const tagNames = meta.tags.map((tag) => tag.name);
  const typeSuggestions = [...new Set([...meta.documentTypes.map((dt) => dt.name), ...TYPE_SUGGESTIONS])];

  const body: Record<(typeof STEPS)[number]['id'], ReactNode> = {
    archive: (
      <div className="space-y-6">
        <Field label={t('What is in your archive?')} hint={t('A short description helps the AI choose fitting titles and tags.')}>
          <Textarea
            rows={3}
            placeholder={t('e.g. Private household in Germany – bills, insurance, taxes, car and health')}
            value={a.context}
            onChange={(e) => setA('context', e.target.value)}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          {CONTEXT_EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              className="rounded-full border border-border px-3 py-1 text-xs text-muted hover:text-fg"
              onClick={() => setA('context', ex)}
            >
              {ex}
            </button>
          ))}
        </div>
        <Field
          label={t('Who owns the archive?')}
          hint={t(
            'Your own name(s) and company. Documents are addressed to you – the AI will never use these names as correspondent. This avoids the most common mistake.',
          )}
        >
          <TagInput
            value={a.owners}
            onChange={(v) => setA('owners', v)}
            placeholder={t('e.g. Max Mustermann, Mustermann GmbH')}
          />
        </Field>
      </div>
    ),
    language: (
      <div className="space-y-6">
        <Choice
          value={a.language}
          onChange={(v) => setA('language', v)}
          options={[
            {
              value: 'document',
              title: t('Like the document'),
              text: t('German letters get German titles and tags, English ones English.'),
            },
            {
              value: 'fixed',
              title: t('Always one language'),
              text: t('Everything in one language – recommended for mixed-language archives, keeps tags consistent.'),
            },
          ]}
        />
        {a.language === 'fixed' && (
          <Field label={t('Language')} hint={t('Title, tags and document type are written in this language.')}>
            <Select
              value={WIZARD_LANGUAGES.includes(a.fixedLanguage) ? a.fixedLanguage : '__other'}
              onChange={(e) => setA('fixedLanguage', e.target.value === '__other' ? '' : e.target.value)}
            >
              {WIZARD_LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {LANGUAGE_NAMES[l] ?? l}
                </option>
              ))}
              <option value="__other">{t('Other…')}</option>
            </Select>
            {!WIZARD_LANGUAGES.includes(a.fixedLanguage) && (
              <Input
                className="mt-2"
                placeholder={t('Language')}
                value={a.fixedLanguage}
                onChange={(e) => setA('fixedLanguage', e.target.value)}
                aria-label={t('Other language')}
              />
            )}
          </Field>
        )}
      </div>
    ),
    title: (
      <div className="space-y-6">
        <Choice
          value={a.titleStyle}
          onChange={(v) => setA('titleStyle', v)}
          options={[
            { value: 'descriptive', title: t('Descriptive'), text: t('Says what the document is about.') },
            { value: 'short', title: t('Short'), text: t('2–5 words.') },
            { value: 'pattern', title: t('Fixed pattern'), text: t('Always the same structure.') },
          ]}
        />
        {a.titleStyle === 'pattern' && (
          <Field
            label={t('Pattern')}
            hint={t('Placeholders: {list}', {
              list: Object.entries(TITLE_PLACEHOLDERS)
                .map(([k, v]) => `${k} (${PLACEHOLDER_TEXT[k] ?? v})`)
                .join(', '),
            })}
          >
            <Input value={a.titlePattern} onChange={(e) => setA('titlePattern', e.target.value)} />
          </Field>
        )}
        {a.titleStyle !== 'pattern' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Switch
              label={t('Include reference numbers')}
              description={t('Invoice, policy, contract or customer numbers.')}
              checked={a.titleReference}
              onChange={(v) => setA('titleReference', v)}
            />
            <Switch
              label={t('Include month and year')}
              description={t('Usually not needed – the date is stored separately.')}
              checked={a.titleDate}
              onChange={(v) => setA('titleDate', v)}
            />
          </div>
        )}
        <Field label={t('Maximum length (characters)')}>
          <NumberInput min={20} max={128} value={a.titleMaxLength} onChange={(v) => setA('titleMaxLength', v)} />
        </Field>
        <div className="rounded-xl border border-dashed border-border p-3 text-sm">
          <span className="text-faint">{t('Example:')} </span>
          <span className="font-medium">{exampleTitle(a)}</span>
        </div>
      </div>
    ),
    tags: (
      <div className="space-y-6">
        <Choice
          value={a.tagStyle}
          onChange={(v) => setA('tagStyle', v)}
          options={[
            { value: 'broad', title: t('Broad categories'), text: t('Few tags like folders: Insurance, Taxes, Car.') },
            { value: 'balanced', title: t('Balanced'), text: t('A category plus a specific topic.') },
            { value: 'specific', title: t('Specific'), text: t('Precise topics, more different tags.') },
          ]}
        />
        <Field label={t('Maximum number of tags per document')}>
          <NumberInput min={1} max={10} value={a.maxTags} onChange={(v) => setA('maxTags', v)} />
        </Field>
        <fieldset>
          <legend className="label">{t('Never use as tag')}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(TAG_AVOID_LABELS) as PromptWizardAnswers['tagAvoid']).map((k) => (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="accent-[var(--accent)]"
                  checked={a.tagAvoid.includes(k)}
                  onChange={(e) => setA('tagAvoid', e.target.checked ? [...a.tagAvoid, k] : a.tagAvoid.filter((x) => x !== k))}
                />
                {TAG_AVOID_TEXT[k]}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="space-y-4 rounded-xl border border-border p-4">
          <Switch
            label={t('Only use existing tags')}
            description={t('The AI picks from the {n} tags of the archive and never creates new ones.', { n: tagNames.length })}
            checked={state.restrict.tags}
            locked={locked['processing.restrict.tags']}
            onChange={(v) => setState({ ...state, restrict: { ...state.restrict, tags: v } })}
          />
        </div>
      </div>
    ),
    names: (
      <div className="space-y-6">
        <div className="space-y-4">
          <Switch
            label={t('Short company names')}
            description={t('“Amazon” instead of “Amazon EU S.à r.l., German branch”.')}
            checked={a.correspondentShort}
            onChange={(v) => setA('correspondentShort', v)}
          />
          <Switch
            label={t('Private persons as correspondent')}
            description={t('Turn off if only companies and authorities should become correspondents.')}
            checked={a.correspondentPersons}
            onChange={(v) => setA('correspondentPersons', v)}
          />
        </div>
        <Field label={t('Document types to use')} hint={t('The AI prefers these types. Existing types are suggested.')}>
          <TagInput
            value={a.documentTypes}
            onChange={(v) => setA('documentTypes', v)}
            suggestions={typeSuggestions}
            placeholder={t('e.g. Invoice, Contract, Letter')}
          />
        </Field>
        <div className="space-y-4 rounded-xl border border-border p-4">
          <Switch
            label={t('Show the AI the existing names')}
            description={t(
              'Tags, correspondents and document types of the archive are listed in the prompt so the AI reuses them (recommended).',
            )}
            checked={state.useExistingData}
            locked={locked['processing.useExistingData']}
            onChange={(v) => setState({ ...state, useExistingData: v })}
          />
          <Switch
            label={t('Only existing correspondents')}
            checked={state.restrict.correspondents}
            locked={locked['processing.restrict.correspondents']}
            onChange={(v) => setState({ ...state, restrict: { ...state.restrict, correspondents: v } })}
          />
          <Switch
            label={t('Only existing document types')}
            checked={state.restrict.documentTypes}
            locked={locked['processing.restrict.documentTypes']}
            onChange={(v) => setState({ ...state, restrict: { ...state.restrict, documentTypes: v } })}
          />
        </div>
      </div>
    ),
    changes: (
      <div className="space-y-4">
        <p className="text-sm text-muted">{t('The AI only fills in what is switched on – everything else stays untouched.')}</p>
        {(
          [
            ['title', t('Title')],
            ['tags', t('Tags')],
            ['correspondent', t('Correspondent')],
            ['documentType', t('Document type')],
            ['documentDate', t('Document date')],
            ['customFields', t('Custom fields (configured in Settings → Custom fields)')],
          ] as const
        ).map(([key, label]) => (
          <Switch
            key={key}
            label={label}
            checked={state.functions[key]}
            locked={locked[`processing.functions.${key}`]}
            onChange={(v) => setState({ ...state, functions: { ...state.functions, [key]: v } })}
          />
        ))}
      </div>
    ),
    extra: (
      <div className="space-y-4">
        <Field
          label={t('Additional rules')}
          hint={t('One rule per line, in your own words. They are added to the prompt as they are.')}
        >
          <Textarea
            rows={7}
            value={a.extra}
            onChange={(e) => setA('extra', e.target.value)}
            placeholder={t('e.g. Payslips get the document type “Payslip”.')}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          {EXTRA_EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              className="rounded-full border border-border px-3 py-1 text-left text-xs text-muted hover:text-fg"
              onClick={() => setA('extra', a.extra.trim() ? `${a.extra.trim()}\n${ex}` : ex)}
            >
              + {ex}
            </button>
          ))}
        </div>
      </div>
    ),
    test: <TestPanel state={state} prompt={prompt} />,
  };

  return (
    <Page wide>
      <PageHeader
        eyebrow={t('Settings → Prompt')}
        title={t('Prompt wizard')}
        description={t(
          'Answer a few questions – the wizard writes the prompt that tells the AI how to name, tag and file your documents.',
        )}
      />
      {promptLocked && (
        <Alert tone="warn" className="mb-4">
          {t('The prompt is set by the environment variable {name} and cannot be replaced here.', { name: promptLocked })}
        </Alert>
      )}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
        <div className="min-w-0 space-y-4">
          <ol className="flex flex-wrap gap-1.5" aria-label={t('Steps')}>
            {STEPS.map((s, i) => (
              <li key={s.id}>
                <button
                  type="button"
                  aria-current={i === step ? 'step' : undefined}
                  onClick={() => setStep(i)}
                  className={cn(
                    'flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition',
                    i === step
                      ? 'border-accent bg-accent text-white'
                      : i < step
                        ? 'border-accent/40 text-accent-text'
                        : 'border-border text-muted hover:text-fg',
                  )}
                >
                  {i < step ? <Check className="size-3.5" /> : s.icon}
                  {s.title}
                </button>
              </li>
            ))}
          </ol>
          <Card title={`${step + 1}. ${current.title}`}>{body[current.id]}</Card>
          <div className="flex items-center justify-between">
            <Button
              variant="ghost"
              icon={<ArrowLeft className="size-4" />}
              disabled={step === 0}
              onClick={() => setStep(step - 1)}
            >
              {t('Back')}
            </Button>
            {step < STEPS.length - 1 ? (
              <Button variant="primary" onClick={() => setStep(step + 1)}>
                {t('Next')} <ArrowRight className="size-4" />
              </Button>
            ) : (
              <div className="flex flex-wrap justify-end gap-2">
                <Button icon={<BookMarked className="size-4" />} onClick={() => setKeeping(true)}>
                  {t('Save in library')}
                </Button>
                <Button
                  variant="primary"
                  icon={<Save className="size-4" />}
                  loading={saving}
                  disabled={Boolean(promptLocked)}
                  onClick={save}
                >
                  {t('Save prompt')}
                </Button>
              </div>
            )}
          </div>
        </div>
        <div className="min-w-0 xl:sticky xl:top-6 xl:self-start">
          <Card
            title={t('Generated prompt')}
            icon={<Wand2 className="size-4" />}
            description={t('Updates live. The required JSON output format is added automatically.')}
            actions={
              <Button
                size="sm"
                variant="ghost"
                icon={<Copy className="size-3.5" />}
                onClick={() =>
                  navigator.clipboard.writeText(prompt).then(
                    () => toast.success(t('Prompt copied')),
                    () => toast.error(t('Copying failed')),
                  )
                }
              >
                {t('Copy')}
              </Button>
            }
          >
            {manualPrompt && (
              <Alert tone="warn" className="mb-3">
                {p.promptWizard.used
                  ? t('Your saved prompt was edited by hand. Saving replaces it.')
                  : t('You currently use your own prompt. Saving replaces it.')}
              </Alert>
            )}
            <pre className="max-h-[65vh] overflow-auto rounded-xl border border-border bg-surface-2 p-3 font-mono text-[12px] leading-relaxed break-words whitespace-pre-wrap">
              {prompt}
            </pre>
          </Card>
        </div>
      </div>
      <SavePromptModal
        open={keeping}
        onClose={() => setKeeping(false)}
        prompt={prompt}
        wizard={{ ...a, used: true }}
        useCases={library.data?.useCases ?? []}
        defaults={{
          name: t('Prompt from the wizard'),
          model: library.data?.current.model,
          provider: library.data?.current.provider,
        }}
      />
    </Page>
  );
}
