import { useEffect, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Bot, Cloud, Cpu, Globe, House, KeyRound, Plug, Plus, Server, Sparkle, Trash2, Wand2 } from 'lucide-react';
import type { AppConfig } from '../../server/config/schema';
import type { ConnectionTestResult } from '@shared/api';
import {
  effectiveOcrModel,
  OCR_LANGUAGES,
  OCR_MODEL_SIZES,
  OCR_QUALITY,
  OCR_QUALITY_PRESETS,
  OCR_RELEASE,
  type OcrLanguage,
  type OcrModelSize,
  type OcrQuality,
  type OcrRelease,
} from '@shared/ocr';
import { buildWizardPrompt } from '@shared/promptWizard';
import { retirementOf } from '@shared/aiModels';
import { autoEmbeddingPrompts, DEFAULT_EMBEDDING_MODELS, promptTemplate } from '@shared/embeddingPrompts';
import { ARCHIVE_CHAT_RULES, CHAT_INSTRUCTIONS_MAX, SEARCH_INSTRUCTIONS_MAX, searchTermRules } from '@shared/chatPrompt';
import type { RagStatus } from '@shared/api';
import { errorMessage, get, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { getIn, SECRET_MASK, type Setter } from '../lib/draft';
import { cn, formatDate } from '../lib/format';
import { aiAddress, destinationOf, embeddingDestination, type Destination } from '../lib/dataFlow';
import { t, tr } from '../lib/i18n';
import { Link } from 'wouter';
import {
  Alert,
  Badge,
  Button,
  buttonClass,
  CopySnippet,
  Field,
  HelpTip,
  Input,
  NumberInput,
  Select,
  Switch,
  TagInput,
  Textarea,
} from './ui';

/** The OCR options of src/shared/ocr.ts in the language of the interface (same English texts). */
const OCR_LANGUAGE_TEXT: Record<OcrLanguage, string> = {
  latin: t('Latin script – German, English, French, Spanish, Italian, Dutch, Polish, … (30+ languages)'),
  en: t('English only'),
  multi: t('Chinese, English, Japanese'),
  cyrillic: t('Cyrillic – Russian, Bulgarian, Serbian, …'),
  eslav: t('East Slavic – Russian, Ukrainian, Belarusian'),
  greek: t('Greek'),
  arabic: t('Arabic script'),
  devanagari: t('Devanagari – Hindi, Marathi, Nepali, …'),
  korean: t('Korean'),
  thai: t('Thai'),
  tamil: t('Tamil'),
  telugu: t('Telugu'),
};
const OCR_QUALITY_NAME: Record<OcrQuality, string> = { fast: t('Fast'), balanced: t('Balanced'), accurate: t('Accurate') };
const OCR_QUALITY_TEXT: Record<OcrQuality, string> = {
  fast: t('Fast – good for clean scans and large print'),
  balanced: t('Balanced – recommended'),
  accurate: t('Accurate – small print and difficult scans (larger model, slow on CPU)'),
};
const OCR_MODEL_SIZE_NAME: Record<OcrModelSize, string> = { tiny: t('Tiny'), small: t('Small'), medium: t('Medium') };
const OCR_MODEL_SIZE_TEXT: Record<OcrModelSize, string> = {
  tiny: t('Tiny – fastest, least memory (6 MB download, no Japanese)'),
  small: t('Small – recommended (31 MB download)'),
  medium: t('Medium – most accurate, slow on the CPU (139 MB download)'),
};
const OCR_RELEASE_TEXT: Record<OcrRelease, string> = {
  auto: t('Automatic – GPU: after each document'),
  document: t('After each document'),
  idle: t('After 10 idle minutes'),
};

export type Config = AppConfig;
export type Locked = Record<string, string>;
/** Which endpoints to use for connection tests (wizard before login vs. settings). */
export type ApiBase = 'setup' | 'settings';

interface SectionProps {
  draft: Config;
  set: Setter;
  locked: Locked;
}

function useTest() {
  const [result, setResult] = useState<ConnectionTestResult | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<ConnectionTestResult>) => {
    setBusy(true);
    setResult(null);
    try {
      setResult(await fn());
    } catch (err) {
      setResult({ ok: false, message: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return { result, busy, run, clear: () => setResult(null) };
}

export function TestResult({ result }: { result: ConnectionTestResult | null }) {
  if (!result) return null;
  return (
    <Alert tone={result.ok ? 'accent' : 'danger'} className="mt-3">
      {result.message}
    </Alert>
  );
}

/**
 * Password-style input for secrets; an already stored secret is shown as a placeholder.
 * Emptying the field keeps the stored secret – only "Clear" removes it.
 */
export function SecretInput({
  value,
  onChange,
  disabled,
  placeholder,
  id,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
  id?: string;
}) {
  const stored = value === SECRET_MASK;
  // Remembered while the user types over the stored secret; reset by "Clear", set again by discard/save.
  const [hasStored, setHasStored] = useState(stored);
  const [cleared, setCleared] = useState(false);
  if (stored && !hasStored) {
    setHasStored(true);
    setCleared(false);
  }
  return (
    <div className="flex gap-2">
      <Input
        id={id}
        type="password"
        autoComplete="new-password"
        disabled={disabled}
        value={stored ? '' : value}
        placeholder={
          stored ? t('Stored – leave empty to keep the current value') : cleared ? t('Removed when you save') : placeholder
        }
        onChange={(e) => onChange(e.target.value === '' && hasStored ? SECRET_MASK : e.target.value)}
      />
      {hasStored && !disabled && (
        <Button
          variant="ghost"
          title={t('Remove the stored value')}
          onClick={() => {
            setHasStored(false);
            setCleared(true);
            onChange('');
          }}
        >
          {t('Clear')}
        </Button>
      )}
    </div>
  );
}

function bind(draft: Config, set: Setter, locked: Locked, path: string) {
  return {
    value: (getIn(draft, path) as string | number | undefined) ?? '',
    onChange: (e: { target: { value: string } }) => set(path, e.target.value),
    disabled: Boolean(locked[path]),
  };
}

function bindNumber(draft: Config, set: Setter, locked: Locked, path: string) {
  return { value: Number(getIn(draft, path) ?? 0), onChange: (v: number) => set(path, v), disabled: Boolean(locked[path]) };
}

export function FormGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('grid gap-5 sm:grid-cols-2', className)}>{children}</div>;
}

// ------------------------------------------------------------------ Paperless connection

export function ConnectionSection({ draft, set, locked, apiBase }: SectionProps & { apiBase: ApiBase }) {
  const test = useTest();
  return (
    <div className="space-y-5">
      <FormGrid>
        <Field
          label={t('Paperless-ngx URL')}
          locked={locked['paperless.url']}
          hint={t('Address Paperless-AI uses to reach Paperless-ngx, e.g. http://paperless:8000 (without /api).')}
        >
          <Input placeholder="http://paperless-ngx:8000" {...bind(draft, set, locked, 'paperless.url')} />
        </Field>
        <Field
          label={t('API token')}
          locked={locked['paperless.token']}
          hint={t('Paperless → profile menu → “My Profile” → API Auth Token.')}
        >
          <SecretInput
            value={draft.paperless.token}
            onChange={(v) => set('paperless.token', v)}
            disabled={Boolean(locked['paperless.token'])}
            placeholder={t('Token of the Paperless user')}
          />
        </Field>
        <Field
          label={t('Public URL (optional)')}
          locked={locked['paperless.publicUrl']}
          hint={t('Used for links that open in your browser, if it differs from the URL above.')}
        >
          <Input placeholder="https://paperless.example.com" {...bind(draft, set, locked, 'paperless.publicUrl')} />
        </Field>
      </FormGrid>
      <div>
        <Button
          icon={<Plug className="size-4" />}
          loading={test.busy}
          onClick={() =>
            test.run(() =>
              post<ConnectionTestResult>(`/api/${apiBase}/test-paperless`, {
                url: draft.paperless.url,
                token: draft.paperless.token,
              }),
            )
          }
        >
          {t('Test connection')}
        </Button>
        <TestResult result={test.result} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ AI provider

const PROVIDERS: { id: Config['ai']['provider']; label: string; description: string; icon: ReactNode }[] = [
  { id: 'openai', label: 'OpenAI', description: t('GPT models via api.openai.com'), icon: <Bot className="size-5" /> },
  {
    id: 'anthropic',
    label: 'Anthropic',
    description: t('Claude models via api.anthropic.com'),
    icon: <Sparkle className="size-5" />,
  },
  { id: 'ollama', label: 'Ollama', description: t('Local models, fully private'), icon: <Cpu className="size-5" /> },
  {
    id: 'custom',
    label: t('OpenAI-compatible'),
    description: 'DeepSeek, OpenRouter, LiteLLM, vLLM, Gemini, LM Studio …',
    icon: <Server className="size-5" />,
  },
  { id: 'azure', label: 'Azure OpenAI', description: t('Deployments in Azure'), icon: <Cloud className="size-5" /> },
];

// No fixed model lists (they age within months): the suggestions are the models of the account,
// loaded when the section opens.

const MODEL_PATHS: Record<Config['ai']['provider'], string> = {
  openai: 'ai.openai.model',
  anthropic: 'ai.anthropic.model',
  ollama: 'ai.ollama.model',
  custom: 'ai.custom.model',
  azure: 'ai.azure.deployment',
};

/** The configured model (Azure: the deployment) of the selected provider. */
export function modelOf(ai: Config['ai']): string {
  return String(getIn({ ai }, MODEL_PATHS[ai.provider]) ?? '');
}

function extraBodyError(value: string): string | null {
  if (!value.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? null : t('Must be a JSON object');
  } catch {
    return t('Invalid JSON');
  }
}

/**
 * What an AI setting is used for, what it receives and where that goes (#1150): this server, the
 * local network or the internet, read from the address entered (no request is made for it).
 */
export function DataFlowNote({
  uses,
  receives,
  destination,
  note,
}: {
  uses: string;
  receives: string;
  destination: Destination | null;
  /** Where the address comes from when it is not the one of this setting. */
  note?: string;
}) {
  const where = !destination
    ? null
    : destination.kind === 'server'
      ? { icon: <Server className="size-3.5" />, text: t('Stays on this server.') }
      : destination.kind === 'local'
        ? { icon: <House className="size-3.5" />, text: t('Goes to {host} in your network, not to the internet.', { host: destination.host }) }
        : destination.kind === 'internet'
          ? { icon: <Globe className="size-3.5" />, text: t('Leaves your network: goes to {host}.', { host: destination.host }) }
          : { icon: <Globe className="size-3.5" />, text: t('Goes to the address below once it is filled in.') };
  return (
    <div className="space-y-1 rounded-lg border border-border bg-surface-2/50 px-3 py-2 text-xs text-muted" role="note">
      <p>
        <span className="font-semibold text-fg">{t('Used for:')}</span> {uses}
      </p>
      <p>
        <span className="font-semibold text-fg">{t('Receives:')}</span> {receives}
      </p>
      {where && (
        <p className={cn('flex items-start gap-1.5', destination?.kind === 'internet' && 'text-fg')}>
          <span className="mt-px shrink-0">{where.icon}</span>
          <span>
            {where.text}
            {note ? ` ${note}` : ''}
          </span>
        </p>
      )}
    </div>
  );
}

export function AiSection({
  draft,
  set,
  locked,
  apiBase,
  prefix = 'ai',
  modelsPath,
  testPath,
}: SectionProps & { apiBase: ApiBase; prefix?: 'ai' | 'rag.chat'; modelsPath?: string; testPath?: string }) {
  const test = useTest();
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const ai = prefix === 'rag.chat' ? draft.rag.chat : draft.ai;
  const p = (sub: string) => `${prefix}.${sub}`;
  const datalistId = prefix === 'rag.chat' ? 'rag-chat-model-suggestions' : 'model-suggestions';
  const resolvedModelsPath = modelsPath ?? `/api/${apiBase}/models`;
  const resolvedTestPath = testPath ?? `/api/${apiBase}/test-ai`;
  const provider = ai.provider;
  const modelPath = p(MODEL_PATHS[provider].slice('ai.'.length));

  /** The models of the account; `quiet` (when the section opens): no error shown, no spinner. */
  const loadModels = async (quiet = false) => {
    if (!quiet) setLoadingModels(true);
    setModelError(null);
    try {
      const res = await post<{ models: string[]; error?: string }>(resolvedModelsPath, { ai });
      setModels(res.models);
      if (quiet) return;
      if (res.error) setModelError(res.error);
      else if (!res.models.length) setModelError(t('The provider returned no models'));
    } catch (err) {
      if (!quiet) setModelError(errorMessage(err));
    } finally {
      if (!quiet) setLoadingModels(false);
    }
  };
  // Current suggestions without a click (a stored key or a reachable Ollama is enough).
  useEffect(() => {
    setModels([]);
    if (provider !== 'azure') void loadModels(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);
  const retirement = provider === 'openai' || provider === 'custom' ? retirementOf(modelOf(ai)) : null;

  const suggestions = models;
  const modelInput = (label: string, placeholder: string, hint?: ReactNode) => (
    <Field label={label} locked={locked[modelPath]} hint={modelError ? <span className="text-danger">{modelError}</span> : hint}>
      <div className="flex gap-2">
        <Input list={datalistId} placeholder={placeholder} {...bind(draft, set, locked, modelPath)} />
        {provider !== 'azure' && (
          <Button onClick={() => void loadModels()} loading={loadingModels} title={t('Load the models offered by the provider')}>
            {t('Load')}
          </Button>
        )}
      </div>
      <datalist id={datalistId}>
        {suggestions.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      {retirement && (
        <Alert
          tone={retirement.retired ? 'danger' : 'warn'}
          className="mt-2"
          action={
            !locked[modelPath] && (
              <Button size="sm" onClick={() => set(modelPath, retirement.replacement)}>
                {t('Use {model}', { model: retirement.replacement })}
              </Button>
            )
          }
        >
          {retirement.retired
            ? t('OpenAI shut {model} down on {date} – requests to it fail. Its recommended replacement is {replacement}.', {
                model: retirement.model,
                date: formatDate(retirement.date),
                replacement: retirement.replacement,
              })
            : t('OpenAI shuts {model} down on {date}. Its recommended replacement is {replacement}.', {
                model: retirement.model,
                date: formatDate(retirement.date),
                replacement: retirement.replacement,
              })}
        </Alert>
      )}
    </Field>
  );

  return (
    <div className="space-y-6">
      {prefix === 'ai' ? (
        <DataFlowNote
          uses={t(
            'The analysis of documents (title, tags, correspondent, document type, dates, custom fields), AI questions and AI fields of workflows, and the chat unless it has a provider of its own.',
          )}
          receives={t('The text of each analysed document and the names of your tags, correspondents and document types.')}
          destination={destinationOf(aiAddress(ai))}
        />
      ) : (
        <DataFlowNote
          uses={t('The answers of “Ask your archive”, the chat about one document and the smart search terms.')}
          receives={t('Each question, the conversation so far and the passages found in your documents.')}
          destination={destinationOf(aiAddress(ai))}
        />
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5" role="radiogroup" aria-label={t('AI provider')}>
        {PROVIDERS.map((prov) => (
          <button
            key={prov.id}
            type="button"
            role="radio"
            aria-checked={provider === prov.id}
            disabled={Boolean(locked[p('provider')])}
            onClick={() => {
              set(p('provider'), prov.id);
              setModels([]);
              test.clear();
            }}
            className={cn(
              'flex items-start gap-3 rounded-xl border p-3.5 text-left transition disabled:cursor-not-allowed',
              provider === prov.id
                ? 'border-accent bg-accent-soft/60 ring-4 ring-accent/15'
                : 'border-border bg-surface hover:border-border-strong',
            )}
          >
            <span className={cn('mt-0.5', provider === prov.id ? 'text-accent' : 'text-faint')}>{prov.icon}</span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-fg">{prov.label}</span>
              <span className="mt-0.5 block text-xs text-muted">{prov.description}</span>
            </span>
          </button>
        ))}
      </div>
      {locked[p('provider')] && <Badge tone="warn">{t('Provider set by {name}', { name: locked[p('provider')] })}</Badge>}

      <FormGrid>
        {provider === 'openai' && (
          <>
            <Field label={t('API key')} locked={locked[p('openai.apiKey')]}>
              <SecretInput
                value={ai.openai.apiKey}
                onChange={(v) => set(p('openai.apiKey'), v)}
                disabled={Boolean(locked[p('openai.apiKey')])}
                placeholder="sk-…"
              />
            </Field>
            {modelInput(
              t('Model'),
              'gpt-6-luna',
              t(
                'A small, fast model is enough for document analysis – the suggestions are the models of your account. Reasoning models run with low reasoning effort.',
              ),
            )}
          </>
        )}
        {provider === 'anthropic' && (
          <>
            <Field label={t('API key')} locked={locked[p('anthropic.apiKey')]} hint={t('console.anthropic.com → API keys')}>
              <SecretInput
                value={ai.anthropic.apiKey}
                onChange={(v) => set(p('anthropic.apiKey'), v)}
                disabled={Boolean(locked[p('anthropic.apiKey')])}
                placeholder="sk-ant-…"
              />
            </Field>
            {modelInput(
              t('Model'),
              'claude-haiku-5-5',
              t(
                'Haiku is fast and inexpensive for document analysis; Sonnet and Opus are more thorough for difficult documents – the suggestions are the current models.',
              ),
            )}
            <Field
              label={t('Base URL (optional)')}
              locked={locked[p('anthropic.baseUrl')]}
              hint={t('Only for an API gateway or proxy – leave empty for api.anthropic.com.')}
            >
              <Input placeholder="https://api.anthropic.com" {...bind(draft, set, locked, p('anthropic.baseUrl'))} />
            </Field>
          </>
        )}
        {provider === 'ollama' && (
          <>
            <Field
              label={t('Ollama URL')}
              locked={locked[p('ollama.url')]}
              hint={t('From Docker use e.g. http://host.docker.internal:11434')}
            >
              <Input placeholder="http://localhost:11434" {...bind(draft, set, locked, p('ollama.url'))} />
            </Field>
            {modelInput(
              t('Model'),
              'llama3.2',
              t('Models with JSON / structured output support work best – the suggestions are the models installed in Ollama.'),
            )}
            <Field
              label={t('Context size (num_ctx)')}
              locked={locked[p('ollama.contextSize')]}
              hint={t(
                'Tokens for prompt, thinking and answer. A fixed size keeps the model loaded – Ollama reloads it whenever num_ctx changes. 0 = sized per document. Larger sizes need more (V)RAM.',
              )}
            >
              <NumberInput min={0} step={1024} {...bindNumber(draft, set, locked, p('ollama.contextSize'))} />
            </Field>
            <Field
              label={t('Thinking')}
              locked={locked[p('ollama.think')]}
              hint={t(
                'For thinking models (qwen3, gpt-oss, deepseek-r1 …). Off is much faster and gives non-thinking models the whole context window.',
              )}
            >
              <Select
                value={ai.ollama.think}
                disabled={Boolean(locked[p('ollama.think')])}
                onChange={(e) => set(p('ollama.think'), e.target.value)}
              >
                <option value="auto">{t('Model default')}</option>
                <option value="off">{t('Off')}</option>
                <option value="on">{t('On')}</option>
                <option value="low">{t('Low (gpt-oss)')}</option>
                <option value="medium">{t('Medium (gpt-oss)')}</option>
                <option value="high">{t('High (gpt-oss)')}</option>
              </Select>
            </Field>
            <Field
              label={t('Keep model loaded (optional)')}
              locked={locked[p('ollama.keepAlive')]}
              hint={t('Ollama keep_alive, e.g. "5m", "1h" or "0" to unload right after each request.')}
            >
              <Input placeholder={t('Ollama default')} {...bind(draft, set, locked, p('ollama.keepAlive'))} />
            </Field>
            {prefix === 'ai' && (
              // The chat has no queue: "Keep model loaded" decides when its model is unloaded.
              <div className="sm:col-span-2">
                <Switch
                  label={t('Unload the model when the queue is empty')}
                  checked={ai.ollama.unloadWhenIdle}
                  locked={locked[p('ollama.unloadWhenIdle')]}
                  onChange={(v) => set(p('ollama.unloadWhenIdle'), v)}
                />
              </div>
            )}
          </>
        )}
        {provider === 'custom' && (
          <>
            <Field
              label={t('Base URL')}
              locked={locked[p('custom.baseUrl')]}
              hint={t(
                'OpenAI-compatible endpoint including the version, e.g. https://api.deepseek.com/v1 or https://openrouter.ai/api/v1',
              )}
            >
              <Input placeholder="https://api.example.com/v1" {...bind(draft, set, locked, p('custom.baseUrl'))} />
            </Field>
            <Field label={t('API key')} locked={locked[p('custom.apiKey')]} hint={t('Leave empty if the endpoint needs no key.')}>
              <SecretInput
                value={ai.custom.apiKey}
                onChange={(v) => set(p('custom.apiKey'), v)}
                disabled={Boolean(locked[p('custom.apiKey')])}
              />
            </Field>
            {modelInput(t('Model'), 'deepseek-chat')}
            <Field
              className="sm:col-span-2"
              label={t('Extra request parameters (optional)')}
              locked={locked[p('custom.extraBody')]}
              error={extraBodyError(ai.custom.extraBody)}
              hint={
                <>
                  {tr(
                    'JSON object added to every request. Turn off thinking on vLLM / llama.cpp: {vllm}, OpenRouter: {openrouter}',
                    {
                      vllm: <code>{'{"chat_template_kwargs": {"enable_thinking": false}}'}</code>,
                      openrouter: <code>{'{"reasoning": {"effort": "low"}}'}</code>,
                    },
                  )}
                </>
              }
            >
              <Textarea
                rows={3}
                className="font-mono text-xs"
                placeholder='{"top_k": 20}'
                {...bind(draft, set, locked, p('custom.extraBody'))}
              />
            </Field>
          </>
        )}
        {provider === 'azure' && (
          <>
            <Field label={t('Endpoint')} locked={locked[p('azure.endpoint')]}>
              <Input placeholder="https://my-resource.openai.azure.com" {...bind(draft, set, locked, p('azure.endpoint'))} />
            </Field>
            <Field label={t('API key')} locked={locked[p('azure.apiKey')]}>
              <SecretInput
                value={ai.azure.apiKey}
                onChange={(v) => set(p('azure.apiKey'), v)}
                disabled={Boolean(locked[p('azure.apiKey')])}
              />
            </Field>
            {modelInput(t('Deployment name'), 'my-deployment')}
            <Field label={t('API version')} locked={locked[p('azure.apiVersion')]}>
              <Input placeholder="2024-10-21" {...bind(draft, set, locked, p('azure.apiVersion'))} />
            </Field>
          </>
        )}
      </FormGrid>

      <details className="group rounded-xl border border-border bg-surface-2/50 px-4 py-3">
        <summary className="cursor-pointer text-sm font-medium text-fg select-none">{t('Advanced model settings')}</summary>
        <FormGrid className="mt-4 lg:grid-cols-4">
          <Field
            label={t('Context window (tokens)')}
            locked={locked[p('tokenLimit')]}
            hint={t('Long documents are truncated to fit.')}
          >
            <NumberInput min={1024} {...bindNumber(draft, set, locked, p('tokenLimit'))} />
          </Field>
          <Field label={t('Answer tokens')} locked={locked[p('responseTokens')]} hint={t("Reserved for the model's answer.")}>
            <NumberInput min={100} {...bindNumber(draft, set, locked, p('responseTokens'))} />
          </Field>
          <Field label={t('Temperature')} locked={locked[p('temperature')]} hint={t('Low values = consistent results.')}>
            <NumberInput min={0} max={2} step={0.1} {...bindNumber(draft, set, locked, p('temperature'))} />
          </Field>
          <Field
            label={t('Timeout (seconds)')}
            locked={locked[p('timeoutSeconds')]}
            hint={t('The whole request. With a local model this includes loading the model and reading the document before the first word.')}
          >
            <NumberInput min={10} {...bindNumber(draft, set, locked, p('timeoutSeconds'))} />
          </Field>
        </FormGrid>
      </details>

      <div>
        <Button
          icon={<Plug className="size-4" />}
          loading={test.busy}
          onClick={() => test.run(() => post<ConnectionTestResult>(resolvedTestPath, { ai }))}
        >
          {t('Test AI connection')}
        </Button>
        <TestResult result={test.result} />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ processing

const SCAN_PRESETS = [
  { label: t('Every 5 minutes'), value: '*/5 * * * *' },
  { label: t('Every 15 minutes'), value: '*/15 * * * *' },
  { label: t('Every 30 minutes'), value: '*/30 * * * *' },
  { label: t('Hourly'), value: '0 * * * *' },
  { label: t('Daily at 02:00'), value: '0 2 * * *' },
];

export function ProcessingSection({ draft, set, locked, tagSuggestions = [] }: SectionProps & { tagSuggestions?: string[] }) {
  const p = draft.processing;
  return (
    <div className="space-y-6">
      <Switch
        label={t('Process new documents automatically')}
        description={t(
          'Off: no document goes to the AI by itself, also not a new one in the built-in archive. It is stored and read; “Scan now” analyses the documents that wait.',
        )}
        checked={p.automatic}
        locked={locked['processing.automatic']}
        onChange={(v) => set('processing.automatic', v)}
      />
      <FormGrid>
        <Field
          label={t('Scan interval (cron)')}
          locked={locked['processing.scanInterval']}
          hint={t(
            'Five-field cron expression in server time, e.g. */30 * * * * = every 30 minutes, 0 * * * * = at every full hour.',
          )}
        >
          <div className="flex gap-2">
            <Input className="font-mono" {...bind(draft, set, locked, 'processing.scanInterval')} />
            <Select
              className="w-44 shrink-0"
              value=""
              disabled={Boolean(locked['processing.scanInterval'])}
              onChange={(e) => e.target.value && set('processing.scanInterval', e.target.value)}
              aria-label={t('Presets')}
            >
              <option value="">{t('Presets…')}</option>
              {SCAN_PRESETS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </Select>
          </div>
        </Field>
        <Field
          label={t('Parallel analyses')}
          locked={locked['processing.concurrency']}
          hint={t('Use 1 for local models; cloud APIs can handle 2–4.')}
        >
          <NumberInput min={1} max={8} {...bindNumber(draft, set, locked, 'processing.concurrency')} />
        </Field>
      </FormGrid>

      <div className="space-y-4 rounded-xl border border-border p-4">
        <Switch
          label={t('Only process documents with specific tags')}
          checked={p.onlyTagged}
          locked={locked['processing.onlyTagged']}
          onChange={(v) => set('processing.onlyTagged', v)}
        />
        {p.onlyTagged && (
          <div className="space-y-4 pl-0 sm:pl-1">
            <Field
              label={t('Trigger tags')}
              locked={locked['processing.tags']}
              hint={t('Documents with at least one of these tags are processed.')}
            >
              <TagInput
                value={p.tags}
                onChange={(v) => set('processing.tags', v)}
                suggestions={tagSuggestions}
                placeholder={t('e.g. pre-process')}
                disabled={Boolean(locked['processing.tags'])}
              />
            </Field>
            <Switch
              label={t('Remove trigger tags after processing')}
              description={t('Re-adding a trigger tag later processes the document again.')}
              checked={p.removeTriggerTags}
              locked={locked['processing.removeTriggerTags']}
              onChange={(v) => set('processing.removeTriggerTags', v)}
            />
          </div>
        )}
        {!p.onlyTagged && (
          <Alert tone="warn">
            {t('All documents of your archive will be analyzed. With large archives and paid APIs this can be expensive.')}
          </Alert>
        )}
        <Field
          label={t('Exclude tags')}
          locked={locked['processing.excludeTags']}
          hint={t(
            'Documents with any of these tags are never sent to the AI automatically (scan, Paperless workflow, new in the built-in archive), even if they match the filters above. Manual review and the OCR page still work.',
          )}
        >
          <TagInput
            value={p.excludeTags}
            onChange={(v) => set('processing.excludeTags', v)}
            suggestions={tagSuggestions}
            placeholder={t('e.g. do-not-ai')}
            disabled={Boolean(locked['processing.excludeTags'])}
          />
        </Field>
      </div>

      <div className="space-y-4 rounded-xl border border-border p-4">
        <Switch
          label={t('Mark processed documents with a tag')}
          checked={p.addProcessedTag}
          locked={locked['processing.addProcessedTag']}
          onChange={(v) => set('processing.addProcessedTag', v)}
        />
        {p.addProcessedTag && (
          <Field label={t('Tag name')} locked={locked['processing.processedTagName']}>
            <Input className="max-w-sm" {...bind(draft, set, locked, 'processing.processedTagName')} />
          </Field>
        )}
      </div>

      <FormGrid>
        <Field label={t('Retries for failed documents')} locked={locked['processing.maxAttempts']}>
          <NumberInput min={1} max={20} {...bindNumber(draft, set, locked, 'processing.maxAttempts')} />
        </Field>
      </FormGrid>
    </div>
  );
}

// ------------------------------------------------------------------ functions & restrictions

const FUNCTIONS: { key: keyof Config['processing']['functions']; label: string; description: string }[] = [
  { key: 'title', label: t('Title'), description: t('Generate a meaningful title') },
  { key: 'tags', label: t('Tags'), description: t('Assign thematic tags (existing tags are kept)') },
  { key: 'correspondent', label: t('Correspondent'), description: t('Detect the sender') },
  { key: 'documentType', label: t('Document type'), description: t('Classify the document') },
  { key: 'documentDate', label: t('Document date'), description: t('Extract the date of the document') },
  { key: 'customFields', label: t('Custom fields'), description: t('Fill the custom fields configured below') },
  {
    key: 'events',
    label: t('Appointments & deadlines'),
    description: t('Find due dates, appointments and deadlines for the calendar (iCal subscription)'),
  },
];

export function FunctionsSection({ draft, set, locked }: SectionProps) {
  const p = draft.processing;
  return (
    <div className="space-y-6">
      <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {FUNCTIONS.map((f) => (
          <Switch
            key={f.key}
            label={f.label}
            description={f.description}
            checked={p.functions[f.key]}
            locked={locked[`processing.functions.${f.key}`]}
            onChange={(v) => set(`processing.functions.${f.key}`, v)}
          />
        ))}
      </div>
      <div className="grid gap-x-8 gap-y-4 border-t border-border pt-5 sm:grid-cols-2">
        <Switch
          label={t('Overwrite existing correspondents')}
          description={t("Off: the AI only fills in empty correspondents and keeps the ones set by you or Paperless' matching.")}
          checked={p.overwriteCorrespondent}
          locked={locked['processing.overwriteCorrespondent']}
          onChange={(v) => set('processing.overwriteCorrespondent', v)}
        />
        <Switch
          label={t('Share created tags, correspondents and types')}
          description={t(
            'New objects get no owner, so every Paperless user can see and use them. Off: they belong to the API user.',
          )}
          checked={p.shareCreatedObjects}
          locked={locked['processing.shareCreatedObjects']}
          onChange={(v) => set('processing.shareCreatedObjects', v)}
        />
      </div>
      <div className="border-t border-border pt-5">
        <h3 className="mb-4 flex items-center gap-1.5 text-sm font-semibold text-fg">
          {t('Restrict the AI to existing values')}
          <HelpTip>{t('The AI only uses values that already exist in Paperless instead of creating new ones.')}</HelpTip>
        </h3>
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-3">
          <Switch
            label={t('Tags')}
            checked={p.restrict.tags}
            locked={locked['processing.restrict.tags']}
            onChange={(v) => set('processing.restrict.tags', v)}
          />
          <Switch
            label={t('Correspondents')}
            checked={p.restrict.correspondents}
            locked={locked['processing.restrict.correspondents']}
            onChange={(v) => set('processing.restrict.correspondents', v)}
          />
          <Switch
            label={t('Document types')}
            checked={p.restrict.documentTypes}
            locked={locked['processing.restrict.documentTypes']}
            onChange={(v) => set('processing.restrict.documentTypes', v)}
          />
        </div>
      </div>
      <div className="border-t border-border pt-5">
        <Switch
          label={t('Send existing tags, correspondents and document types to the AI')}
          description={t('Helps the AI to reuse existing values. Increases the prompt size for large archives.')}
          checked={p.useExistingData}
          locked={locked['processing.useExistingData']}
          onChange={(v) => set('processing.useExistingData', v)}
        />
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ prompt

export function PromptSection({
  draft,
  set,
  locked,
  defaultPrompt,
  tagSuggestions = [],
}: SectionProps & { defaultPrompt: string; tagSuggestions?: string[] }) {
  const p = draft.processing;
  const fromWizard = p.promptWizard.used && p.systemPrompt.trim() === buildWizardPrompt(p.promptWizard).trim();
  const ruleCount = p.promptRules.filter((r) => r.enabled).length;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/30 bg-accent-soft/40 p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Wand2 className="size-4 text-accent" /> {t('Prompt wizard')}
            {fromWizard ? (
              <Badge tone="success">{t('in use')}</Badge>
            ) : p.promptWizard.used ? (
              <Badge tone="warn">{t('edited by hand')}</Badge>
            ) : null}
          </div>
        </div>
        <Link href="/prompt-wizard" className={buttonClass({ variant: 'primary', size: 'sm' })}>
          <Wand2 className="size-3.5" />
          {p.promptWizard.used ? t('Open wizard') : t('Start wizard')}
        </Link>
      </div>
      {p.promptRules.some((r) => r.enabled) && (
        <Alert tone="info">
          {ruleCount === 1
            ? t(
                '{n} prompt rule analyse matching documents with other prompts and settings – the system prompt applies to all other documents.',
                { n: ruleCount },
              )
            : t(
                '{n} prompt rules analyse matching documents with other prompts and settings – the system prompt applies to all other documents.',
                { n: ruleCount },
              )}{' '}
          <a href="#prompt-library" className="font-medium underline">
            {t('Prompt library')}
          </a>
        </Alert>
      )}
      <Field
        label={t('System prompt')}
        locked={locked['processing.systemPrompt']}
        hint={
          <>
            {t(
              'Describe how documents should be analyzed. The required JSON output format is appended automatically. Placeholders:',
            )}{' '}
            <code className="kbd">%RESTRICTED_TAGS%</code> <code className="kbd">%RESTRICTED_CORRESPONDENTS%</code>{' '}
            <code className="kbd">%RESTRICTED_DOCUMENT_TYPES%</code> <code className="kbd">%CUSTOMFIELDS%</code>
          </>
        }
      >
        <Textarea
          rows={16}
          className={cn('font-mono text-[0.8rem]', p.usePromptTags && 'opacity-50')}
          value={p.systemPrompt}
          disabled={Boolean(locked['processing.systemPrompt']) || p.usePromptTags}
          onChange={(e) => set('processing.systemPrompt', e.target.value)}
        />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          icon={<Wand2 className="size-3.5" />}
          disabled={p.usePromptTags}
          onClick={() => {
            set('processing.systemPrompt', defaultPrompt);
            // The wizard's language rule belongs to the wizard prompt.
            set('processing.promptWizard.used', false);
          }}
        >
          {t('Use default prompt')}
        </Button>
      </div>
      <div className="space-y-4 rounded-xl border border-border p-4">
        <Switch
          label={t('Only use a fixed list of tags')}
          description={t('Replaces the system prompt with a prompt that only assigns tags from this list.')}
          checked={p.usePromptTags}
          locked={locked['processing.usePromptTags']}
          onChange={(v) => set('processing.usePromptTags', v)}
        />
        {p.usePromptTags && (
          <Field label={t('Allowed tags')} locked={locked['processing.promptTags']}>
            <TagInput
              value={p.promptTags}
              onChange={(v) => set('processing.promptTags', v)}
              suggestions={tagSuggestions}
              disabled={Boolean(locked['processing.promptTags'])}
            />
          </Field>
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ custom fields

const FIELD_TYPES: { value: Config['processing']['customFields'][number]['type']; label: string }[] = [
  { value: 'string', label: t('Text') },
  { value: 'longtext', label: t('Long text') },
  { value: 'select', label: t('Select|field type') },
  { value: 'integer', label: t('Integer') },
  { value: 'float', label: t('Number') },
  { value: 'monetary', label: t('Monetary') },
  { value: 'date', label: t('Date') },
  { value: 'boolean', label: t('Yes / No') },
  { value: 'url', label: t('URL') },
];
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'JPY', 'AUD', 'CAD', 'CNY', 'INR', 'NZD', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK'];

export function CustomFieldsSection({ draft, set, locked }: SectionProps) {
  const fields = draft.processing.customFields;
  const disabled = Boolean(locked['processing.customFields']);
  const update = (next: typeof fields) => set('processing.customFields', next);
  const move = (i: number, d: number) => {
    const next = [...fields];
    const [item] = next.splice(i, 1);
    next.splice(i + d, 0, item);
    update(next);
  };
  return (
    <div className="space-y-4">
      {locked['processing.customFields'] && (
        <Badge tone="warn">{t('Set by {name}', { name: locked['processing.customFields'] })}</Badge>
      )}
      {!fields.length && (
        <p className="text-sm text-muted">
          {t('No custom fields configured. Add fields the AI should fill (e.g. invoice amount, invoice number, due date).')}
        </p>
      )}
      <div className="space-y-3">
        {fields.map((f, i) => (
          <div
            key={i}
            className="grid items-end gap-3 rounded-xl border border-border p-3 sm:grid-cols-[1.2fr_0.8fr_0.6fr_2fr_auto]"
          >
            <Field label={t('Name')}>
              <Input
                value={f.name}
                disabled={disabled}
                onChange={(e) => update(fields.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                placeholder={t('Invoice amount')}
              />
            </Field>
            <Field label={t('Type')}>
              <Select
                value={f.type}
                disabled={disabled}
                onChange={(e) => update(fields.map((x, j) => (j === i ? { ...x, type: e.target.value as typeof f.type } : x)))}
              >
                {FIELD_TYPES.map((ft) => (
                  <option key={ft.value} value={ft.value}>
                    {ft.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('Currency')}>
              <Select
                value={f.currency ?? ''}
                disabled={disabled || f.type !== 'monetary'}
                onChange={(e) => update(fields.map((x, j) => (j === i ? { ...x, currency: e.target.value || undefined } : x)))}
              >
                <option value="">–</option>
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t('Hint for the AI (optional)')}>
              <Input
                value={f.description}
                disabled={disabled}
                onChange={(e) => update(fields.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))}
                placeholder={t('Total amount incl. VAT')}
              />
            </Field>
            <div className="flex gap-1 pb-0.5">
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || i === 0}
                onClick={() => move(i, -1)}
                aria-label={t('Move up')}
              >
                <ArrowUp className="size-3.5" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || i === fields.length - 1}
                onClick={() => move(i, 1)}
                aria-label={t('Move down')}
              >
                <ArrowDown className="size-3.5" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => update(fields.filter((_, j) => j !== i))}
                aria-label={t('Remove')}
              >
                <Trash2 className="size-3.5 text-danger" />
              </Button>
            </div>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Button
          icon={<Plus className="size-4" />}
          disabled={disabled}
          onClick={() => update([...fields, { name: '', type: 'string', description: '' }])}
        >
          {t('Add custom field')}
        </Button>
        <HelpTip>
          {t(
            'Fields that do not exist in Paperless yet are created when you save. Select fields must exist in Paperless – the AI picks one of their options.',
          )}
        </HelpTip>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ external API

export function ExternalApiSection({ draft, set, locked }: SectionProps) {
  const e = draft.externalApi;
  const test = useTest();
  const [preview, setPreview] = useState<string | null>(null);
  return (
    <div className="space-y-5">
      <Switch
        label={t('Add data from an external API to the prompt')}
        checked={e.enabled}
        locked={locked['externalApi.enabled']}
        onChange={(v) => set('externalApi.enabled', v)}
      />
      {e.enabled && (
        <>
          <FormGrid className="sm:grid-cols-[1fr_8rem_9rem]">
            <Field label={t('URL')} locked={locked['externalApi.url']}>
              <Input placeholder="https://api.example.com/customers" {...bind(draft, set, locked, 'externalApi.url')} />
            </Field>
            <Field label={t('Method')} locked={locked['externalApi.method']}>
              <Select {...bind(draft, set, locked, 'externalApi.method')}>
                <option>GET</option>
                <option>POST</option>
                <option>PUT</option>
              </Select>
            </Field>
            <Field label={t('Timeout (ms)')} locked={locked['externalApi.timeoutMs']}>
              <NumberInput min={100} {...bindNumber(draft, set, locked, 'externalApi.timeoutMs')} />
            </Field>
          </FormGrid>
          <FormGrid>
            <Field label={t('Headers (JSON)')} locked={locked['externalApi.headers']}>
              <Textarea
                rows={4}
                className="font-mono text-xs"
                {...bind(draft, set, locked, 'externalApi.headers')}
                placeholder='{"Authorization": "Bearer …"}'
              />
            </Field>
            <Field label={t('Body (JSON, POST/PUT only)')} locked={locked['externalApi.body']}>
              <Textarea rows={4} className="font-mono text-xs" {...bind(draft, set, locked, 'externalApi.body')} />
            </Field>
          </FormGrid>
          <Field
            label={t('Transformation (optional)')}
            locked={locked['externalApi.transform']}
            hint={t(
              'JavaScript receiving the response as `data`, e.g. `return data.items.map(i => i.name)`. It runs in a sandbox (QuickJS): it sees only the response – no files, network or server – within 2 s and 64 MB.',
            )}
          >
            <Textarea
              rows={4}
              className="font-mono text-xs"
              {...bind(draft, set, locked, 'externalApi.transform')}
              placeholder="return data;"
            />
          </Field>
          <div>
            <Button
              icon={<Plug className="size-4" />}
              loading={test.busy}
              onClick={() =>
                test.run(async () => {
                  const res = await post<ConnectionTestResult>('/api/settings/test-external-api', { externalApi: e });
                  setPreview((res.details?.preview as string) ?? null);
                  return res;
                })
              }
            >
              {t('Test request')}
            </Button>
            <TestResult result={test.result} />
            {preview && test.result?.ok && (
              <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-surface-2 p-3 text-xs">{preview}</pre>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ RAG

/**
 * Prompts in front of questions and passages when embedding. Shows what "automatic" means for the
 * chosen model, and offers to switch an older index to the prompts its model expects.
 */
function EmbeddingPromptFields({ draft, set, locked }: SectionProps) {
  const r = draft.rag;
  const model = r.embeddingModel || DEFAULT_EMBEDDING_MODELS[r.embeddingProvider] || '';
  const auto = autoEmbeddingPrompts(r.embeddingProvider, model);
  const status = useAsync((signal) => get<RagStatus>('/api/rag/status', signal), []);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const upgrade = status.data?.embeddingPrompts.upgrade;
  // Only for the saved model – a changed model is embedded again anyway.
  const saved =
    status.data && status.data.embeddingProvider === r.embeddingProvider && status.data.embeddingModel === (model || null);
  const switchOn = async () => {
    setSwitching(true);
    setSwitchError(null);
    try {
      await post('/api/rag/embedding-prompts');
      await status.reload();
    } catch (err) {
      setSwitchError(errorMessage(err));
    } finally {
      setSwitching(false);
    }
  };
  return (
    <div className="space-y-3">
      <FormGrid>
        <Field
          label={t('Prompt for questions')}
          help={tr(
            'Some embedding models expect a prompt in front of the text. In a prompt, {query} stands for the question, {text} for the passage and {title} for the document title. Example EmbeddingGemma: {queryExample} and {documentExample}. Changing a prompt embeds all documents again.',
            {
              query: <code className="font-mono">{'{query}'}</code>,
              text: <code className="font-mono">{'{text}'}</code>,
              title: <code className="font-mono">{'{title}'}</code>,
              queryExample: <code className="font-mono">task: search result | query: {'{query}'}</code>,
              documentExample: <code className="font-mono">title: none | text: {'{text}'}</code>,
            },
          )}
          locked={locked['rag.queryPrompt']}
          hint={
            auto.query
              ? t('Empty: automatic (shown) for this model.')
              : t('Empty: no prompt – this model gets none automatically.')
          }
        >
          <Input
            placeholder={auto.query ? promptTemplate(auto.query, '{query}') : '{query}'}
            spellCheck={false}
            {...bind(draft, set, locked, 'rag.queryPrompt')}
          />
        </Field>
        <Field
          label={t('Prompt for documents')}
          locked={locked['rag.documentPrompt']}
          hint={
            auto.document
              ? t('Empty: automatic (shown) for this model.')
              : t('Empty: no prompt – this model gets none automatically.')
          }
        >
          <Input
            placeholder={auto.document ? promptTemplate(auto.document, '{text}') : '{text}'}
            spellCheck={false}
            {...bind(draft, set, locked, 'rag.documentPrompt')}
          />
        </Field>
      </FormGrid>

      {saved && upgrade && (
        <Alert tone="accent">
          <div className="space-y-2">
            <p>
              {tr(
                'Your index was built without the prompts this model works better with ({prompts}). Switching to them embeds all documents again; until that is done, the search finds fewer documents by meaning.',
                {
                  prompts: (
                    <>
                      <code className="font-mono">{promptTemplate(upgrade.query, '{query}')}</code>
                      {upgrade.document && (
                        <>
                          {' '}
                          / <code className="font-mono">{promptTemplate(upgrade.document, '{text}')}</code>
                        </>
                      )}
                    </>
                  ),
                },
              )}
            </p>
            {switchError && <p className="text-danger">{switchError}</p>}
            <Button size="sm" loading={switching} onClick={switchOn}>
              {t('Use the prompts and re-embed')}
            </Button>
          </div>
        </Alert>
      )}
    </div>
  );
}

export function RagSection({ draft, set, locked, localEmbeddings }: SectionProps & { localEmbeddings: boolean }) {
  const r = draft.rag;
  const hints: Record<Config['rag']['embeddingProvider'], string> = {
    local: t('Built-in multilingual model (runs on the CPU, no external service). Default: Xenova/multilingual-e5-small'),
    ollama: t('Uses the Ollama URL from the AI settings. Default: nomic-embed-text (run "ollama pull nomic-embed-text")'),
    openai: t('Uses the OpenAI API key. Default: text-embedding-3-small'),
    custom: t('Uses the base URL / key of the OpenAI-compatible provider. Default: text-embedding-3-small'),
    azure: t('Uses the Azure endpoint and key; enter the name of your embedding deployment as model.'),
    none: t('Keyword search only (BM25). Smallest footprint, no semantic search.'),
  };
  return (
    <div className="space-y-6">
      <Switch
        label={t('Enable “Ask your archive”')}
        checked={r.enabled}
        locked={locked['rag.enabled']}
        onChange={(v) => set('rag.enabled', v)}
      />
      {r.enabled && (
        <>
          <FormGrid>
            <Field
              label={t('Embeddings (semantic search)')}
              locked={locked['rag.embeddingProvider']}
              hint={hints[r.embeddingProvider]}
            >
              <Select {...bind(draft, set, locked, 'rag.embeddingProvider')}>
                <option value="local" disabled={!localEmbeddings}>
                  {!localEmbeddings ? t('Local model (not installed)') : t('Local model')}
                </option>
                <option value="ollama">Ollama</option>
                <option value="openai">OpenAI</option>
                <option value="custom">{t('OpenAI-compatible provider')}</option>
                <option value="azure">Azure OpenAI</option>
                <option value="none">{t('None (keyword search only)')}</option>
              </Select>
            </Field>
            {r.embeddingProvider !== 'none' && (
              <Field
                label={t('Embedding model')}
                locked={locked['rag.embeddingModel']}
                hint={t('Leave empty for the default. Changing the model re-embeds all documents.')}
              >
                <Input placeholder={t('Default')} {...bind(draft, set, locked, 'rag.embeddingModel')} />
              </Field>
            )}
          </FormGrid>
          {r.embeddingProvider !== 'none' && r.embeddingProvider !== 'local' && (
            <FormGrid>
              <Field
                label={t('Embedding server (optional)')}
                locked={locked['rag.embeddingUrl']}
                hint={t('Empty: the address of the AI provider.')}
              >
                <Input
                  placeholder={r.embeddingProvider === 'ollama' ? 'http://ollama:11434' : 'http://llama-cpp:8080/v1'}
                  {...bind(draft, set, locked, 'rag.embeddingUrl')}
                />
              </Field>
              <Field
                label={t('API key of the embedding server (optional)')}
                locked={locked['rag.embeddingApiKey']}
                hint={t('Empty: the key of the AI provider.')}
              >
                <SecretInput
                  value={r.embeddingApiKey}
                  onChange={(v) => set('rag.embeddingApiKey', v)}
                  disabled={Boolean(locked['rag.embeddingApiKey'])}
                />
              </Field>
            </FormGrid>
          )}
          {r.embeddingProvider !== 'none' && (
            <DataFlowNote
              uses={t('The search index of “Ask your archive” and the search for each question.')}
              receives={t('The text of all documents, in passages, and each question.')}
              destination={embeddingDestination(r, draft.ai)}
              note={
                r.embeddingProvider !== 'local' && !r.embeddingUrl.trim()
                  ? t('(The embedding server is empty: the address and key of the AI provider are used.)')
                  : undefined
              }
            />
          )}
          {r.embeddingProvider !== 'none' && <EmbeddingPromptFields draft={draft} set={set} locked={locked} />}
          <FormGrid className="lg:grid-cols-3">
            <Field
              label={t('Documents per answer')}
              locked={locked['rag.topK']}
              hint={t('How many documents are given to the AI.')}
            >
              <NumberInput min={2} max={40} {...bindNumber(draft, set, locked, 'rag.topK')} />
            </Field>
            <Field
              label={t('Context budget (tokens)')}
              locked={locked['rag.contextTokens']}
              hint={t('Maximum size of the document excerpts.')}
            >
              <NumberInput min={1000} {...bindNumber(draft, set, locked, 'rag.contextTokens')} />
            </Field>
            <div className="flex items-end pb-2">
              <Switch
                label={t('Keep index up to date automatically')}
                checked={r.autoSync}
                locked={locked['rag.autoSync']}
                onChange={(v) => set('rag.autoSync', v)}
              />
            </div>
          </FormGrid>
          <Switch
            label={t('Smart search terms')}
            description={t(
              'One short additional AI request per question extracts keywords, synonyms and translations (e.g. “rental agreement” → “Mietvertrag”). Noticeably better results; turn off for very slow local models.',
            )}
            checked={r.queryExpansion}
            locked={locked['rag.queryExpansion']}
            onChange={(v) => set('rag.queryExpansion', v)}
          />
          <Field
            label={t('Chat instructions (optional)')}
            locked={locked['rag.chatInstructions']}
            hint={t(
              'Added to the built-in rules of the chat and of the chat about one document: language, tone, format or what the AI may answer. The citations [n] and the date of today stay.',
            )}
          >
            <Textarea
              rows={5}
              maxLength={CHAT_INSTRUCTIONS_MAX}
              placeholder={t(
                'e.g. Never give an estimated amount: say that you cannot find it. For a balance, look for the line that states it instead of adding up transactions.',
              )}
              value={r.chatInstructions}
              disabled={Boolean(locked['rag.chatInstructions'])}
              onChange={(e) => set('rag.chatInstructions', e.target.value)}
            />
          </Field>
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer text-sm text-muted">{t('Built-in rules of the chat')}</summary>
            <pre className="mt-3 whitespace-pre-wrap font-sans text-xs text-muted">{ARCHIVE_CHAT_RULES}</pre>
          </details>
          <Field
            label={t('Search instructions (optional)')}
            locked={locked['rag.searchInstructions']}
            hint={
              r.queryExpansion
                ? t(
                    'Added to the built-in rules of the step that turns a question into search terms, before anything is searched: the words your documents use, how they write dates. They apply to every question.',
                  )
                : t('Used for follow-up questions only while “Smart search terms” is off.')
            }
          >
            <Textarea
              rows={4}
              maxLength={SEARCH_INSTRUCTIONS_MAX}
              placeholder={t(
                'e.g. For a balance on a day that is not the end of a month, also search for the last day of that month (statements close at month end) and for “closing balance”.',
              )}
              value={r.searchInstructions}
              disabled={Boolean(locked['rag.searchInstructions'])}
              onChange={(e) => set('rag.searchInstructions', e.target.value)}
            />
          </Field>
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer text-sm text-muted">{t('Built-in rules of the search terms')}</summary>
            <pre className="mt-3 whitespace-pre-wrap font-sans text-xs text-muted">{searchTermRules(false)}</pre>
          </details>
        </>
      )}
      <div className="space-y-4 rounded-xl border border-border bg-surface-2/50 px-4 py-4">
        <Switch
          label={t('Separate AI provider for the chat')}
          description={t(
            'Document processing keeps the AI provider and model from the AI settings. When enabled, the chat and its smart search terms use only the settings below. Nothing is inherited from the main AI settings.',
          )}
          checked={r.chatLlmEnabled}
          locked={locked['rag.chatLlmEnabled']}
          onChange={(v) => set('rag.chatLlmEnabled', v)}
        />
        {!r.chatLlmEnabled && (
          <DataFlowNote
            uses={t('The answers of “Ask your archive”, the chat about one document and the smart search terms.')}
            receives={t('Each question, the conversation so far and the passages found in your documents.')}
            destination={destinationOf(aiAddress(draft.ai))}
            note={t('(The AI provider of the AI settings.)')}
          />
        )}
        {r.chatLlmEnabled && (
          <AiSection
            draft={draft}
            set={set}
            locked={locked}
            apiBase="settings"
            prefix="rag.chat"
            modelsPath="/api/settings/rag-chat-models"
            testPath="/api/settings/test-rag-chat"
          />
        )}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ OCR

const OCR_MODE_OPTIONS: { value: Config['ocr']['mode']; label: string; hint: string }[] = [
  {
    value: 'poor',
    label: t('Automatic – no text or poor text'),
    hint: t('Recommended. Before the AI analysis, documents without text or with garbled text are read with OCR.'),
  },
  {
    value: 'missing',
    label: t('Automatic – only documents without text'),
    hint: t('Only documents for which Paperless has (almost) no text are read before the AI analysis.'),
  },
  {
    value: 'always',
    label: t('Automatic – every document'),
    hint: t('Every document is read with OCR before the AI analysis. Best text, but costs time for every document.'),
  },
  {
    value: 'manual',
    label: t('Manual'),
    hint: t('OCR only runs when you start it on the OCR page (or via the API). The documents are analyzed by the AI afterwards.'),
  },
];

/** How to use the OCR API server: Paperless-ngx (remote OCR engine "azureai") and other apps. */
function OcrApiSetup() {
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const createKey = async () => {
    setBusy(true);
    setError(null);
    try {
      setKey((await post<{ key: string }>('/api/me/api-keys', { name: 'OCR API', scopes: ['ocr'] })).key);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const origin = window.location.origin;
  const shownKey = key ?? t('<API key with the permission "OCR API">');
  const paperless = [
    'PAPERLESS_REMOTE_OCR_ENGINE=azureai',
    `PAPERLESS_REMOTE_OCR_ENDPOINT=${origin}`,
    `PAPERLESS_REMOTE_OCR_API_KEY=${shownKey}`,
  ].join('\n');
  const curl = `curl -H "x-api-key: ${shownKey}" -F file=@scan.pdf "${origin}/api/ocr/read?format=pdf" -o scan-searchable.pdf`;
  return (
    <div className="space-y-3 rounded-xl border border-border p-4 text-sm">
      <div className="font-medium">Paperless-ngx</div>
      <p className="text-muted">
        {tr(
          'Add these lines to the environment of Paperless-ngx (e.g. its {file}) and restart it: it then sends the scans and photos it consumes here instead of reading them with Tesseract. The endpoint is the address at which Paperless-ngx reaches Paperless-AI – in the same Docker network for example {url}.',
          { file: <code className="kbd">docker-compose.yml</code>, url: <code className="kbd">http://paperless-ai:3000</code> },
        )}
      </p>
      <CopySnippet text={paperless} />
      <p className="text-xs text-muted">
        {t(
          'Digital PDFs keep their own text and are not sent. While Paperless-AI cannot be reached, Paperless-ngx cannot consume scans – it stops with an error instead of storing a document without text.',
        )}
      </p>
      <div className="pt-1 font-medium">{t('Other apps')}</div>
      <p className="text-muted">
        {tr(
          'Send a file to {endpoint} and get its text back ({json} with the lines and where they are, {text}, or {pdf} for the searchable PDF). Apps that support Azure AI Document Intelligence use the address of Paperless-AI as their endpoint (model {model}).',
          {
            endpoint: <code className="kbd">POST /api/ocr/read</code>,
            json: <code className="kbd">format=json</code>,
            text: <code className="kbd">text</code>,
            pdf: <code className="kbd">pdf</code>,
            model: <code className="kbd">prebuilt-read</code>,
          },
        )}
      </p>
      <CopySnippet text={curl} />
      {error && <Alert tone="danger">{error}</Alert>}
      {key ? (
        <p className="text-xs text-muted">
          {t(
            'The key is shown only now – copy the lines. It can only have files read, nothing else; revoke it under Settings → API keys.',
          )}
        </p>
      ) : (
        <Button size="sm" icon={<KeyRound className="size-3.5" />} onClick={createKey} disabled={busy}>
          {t('Create the API key')}
        </Button>
      )}
      <p className="text-xs text-muted">
        {t('Save the settings first. Files are read one after the other; Max. pages per document applies.')}
      </p>
    </div>
  );
}

export function OcrSection({
  draft,
  set,
  locked,
  available,
  cudaAvailable,
}: SectionProps & { available: boolean; cudaAvailable: boolean }) {
  const o = draft.ocr;
  const mode = OCR_MODE_OPTIONS.find((m) => m.value === o.mode) ?? OCR_MODE_OPTIONS[0];
  // The model really used (PP-OCRv6 falls back to v5 for languages it cannot read).
  const model = effectiveOcrModel(o.modelVersion, o.modelSize, o.language);
  const builtin = draft.archive.mode === 'builtin';
  return (
    <div className="space-y-6">
      {!available && (
        <Alert tone="danger" title={t('OCR is not available')}>
          {o.engine === 'vision'
            ? t('The libraries for the page images (sharp, @hyzyla/pdfium) are not installed in this installation.')
            : t('The OCR libraries (onnxruntime-node, sharp, @hyzyla/pdfium) are not installed in this installation.')}
        </Alert>
      )}
      <Switch
        label={t('Enable OCR')}
        checked={o.enabled}
        locked={locked['ocr.enabled']}
        onChange={(v) => set('ocr.enabled', v)}
      />
      {o.enabled && (
        <>
          <Field
            label={t('Engine')}
            locked={locked['ocr.engine']}
            hint={
              o.engine === 'vision'
                ? undefined
                : t(
                    'Runs on this server. The models (6 to 140 MB, depending on the choice below) are downloaded on first use into the data directory.',
                  )
            }
          >
            <Select {...bind(draft, set, locked, 'ocr.engine')}>
              <option value="paddle">{t('PaddleOCR (local, on this server)')}</option>
              <option value="vision">{t('Vision model (Ollama or OpenAI-compatible API)')}</option>
            </Select>
          </Field>
          {o.engine === 'vision' && <VisionOcrSettings draft={draft} set={set} locked={locked} />}
          <Field label={t('When should OCR run?')} locked={locked['ocr.mode']} hint={mode.hint}>
            <Select {...bind(draft, set, locked, 'ocr.mode')}>
              {OCR_MODE_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>
          {/* The built-in archive always keeps the better OCR text (with undo) – the switch would do nothing there. */}
          {!builtin && (
            <Switch
              label={t('Save the OCR text in Paperless')}
              description={t(
                'Replaces the document text in Paperless with the OCR result when it scores better than the existing text – the Paperless full-text search improves too. The previous text is kept and can be restored on the OCR page.',
              )}
              checked={o.writeBack}
              locked={locked['ocr.writeBack']}
              onChange={(v) => set('ocr.writeBack', v)}
            />
          )}
          <Switch
            label={t('Make searchable PDFs')}
            description={
              builtin
                ? undefined
                : t(
                    'Lays the OCR text into the PDF as an invisible text layer, exactly where it was read, and uploads it to Paperless-ngx as a new version of the document (needs a Paperless-ngx with document versions). Paperless-ngx then shows that PDF, searchable and selectable, and takes its text; the original stays as the first version.',
                  )
            }
            checked={o.searchablePdf && o.engine !== 'vision'}
            disabled={o.engine === 'vision'}
            locked={locked['ocr.searchablePdf']}
            onChange={(v) => set('ocr.searchablePdf', v)}
          />
        </>
      )}
      <Switch
        label={t('OCR API server')}
        description={t(
          'Other applications send files here and get the text and a searchable PDF back – Paperless-ngx as its remote OCR engine, or any app through a simple API. Works on its own, whatever the archive and the setting above: the models load with the first file and are unloaded as set below.',
        )}
        checked={o.apiServer}
        locked={locked['ocr.apiServer']}
        onChange={(v) => set('ocr.apiServer', v)}
      />
      {o.apiServer && <OcrApiSetup />}
      {((o.enabled && o.engine === 'paddle') || o.apiServer) && (
        <>
          {o.enabled && o.engine === 'vision' && (
            <p className="text-sm text-muted">
              {t('PaddleOCR settings for the OCR API server (it always reads with PaddleOCR):')}
            </p>
          )}
          <FormGrid>
            <Field
              label={t('Language / script')}
              locked={locked['ocr.language']}
              hint={t('The recognition model. “Latin script” covers German, English and most European languages.')}
            >
              <Select {...bind(draft, set, locked, 'ocr.language')}>
                {OCR_LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {OCR_LANGUAGE_TEXT[l]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field
              label={t('Quality')}
              locked={locked['ocr.quality']}
              hint={
                model.version === 'v6'
                  ? t('{quality} – with PP-OCRv6 it sets the resolution, the model size sets the models', {
                      quality: OCR_QUALITY_TEXT[o.quality],
                    })
                  : OCR_QUALITY_TEXT[o.quality]
              }
            >
              <Select {...bind(draft, set, locked, 'ocr.quality')}>
                {OCR_QUALITY.map((q) => (
                  <option key={q} value={q}>
                    {OCR_QUALITY_NAME[q]} ({OCR_QUALITY_PRESETS[q].dpi} dpi)
                  </option>
                ))}
              </Select>
            </Field>
          </FormGrid>
          <FormGrid>
            <Field label={t('Model')} locked={locked['ocr.modelVersion']}>
              <Select {...bind(draft, set, locked, 'ocr.modelVersion')}>
                <option value="v5">{t('PP-OCRv5 – all languages')}</option>
                <option value="v6">{t('PP-OCRv6 – Latin, Chinese, Japanese')}</option>
              </Select>
            </Field>
            {o.modelVersion === 'v6' && (
              <Field label={t('Model size')} locked={locked['ocr.modelSize']} hint={OCR_MODEL_SIZE_TEXT[o.modelSize]}>
                <Select {...bind(draft, set, locked, 'ocr.modelSize')}>
                  {OCR_MODEL_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {OCR_MODEL_SIZE_NAME[size]}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </FormGrid>
          {model.note && (
            <Alert tone="info">
              {o.language === 'multi' && o.modelSize === 'tiny' && o.modelVersion === 'v6'
                ? t('PP-OCRv6 tiny does not read Japanese – PP-OCRv5 is used (small and medium do)')
                : t('PP-OCRv6 does not read {language} – PP-OCRv5 is used', {
                    language: OCR_LANGUAGE_TEXT[o.language].split(' – ')[0],
                  })}
            </Alert>
          )}
          <FormGrid className="lg:grid-cols-3">
            <Field
              label={t('Device')}
              locked={locked['ocr.device']}
              hint={
                cudaAvailable
                  ? t('NVIDIA GPU support (CUDA) is installed.')
                  : t('GPU needs the CUDA image (:latest-cuda) – otherwise the CPU is used.')
              }
            >
              <Select {...bind(draft, set, locked, 'ocr.device')}>
                <option value="auto">{t('Automatic (GPU if available)')}</option>
                <option value="cpu">CPU</option>
                <option value="cuda">{t('NVIDIA GPU (CUDA)')}</option>
              </Select>
            </Field>
            <Field label={t('CPU threads')} locked={locked['ocr.threads']} hint={t('0 = automatic (all cores, at most 8).')}>
              <NumberInput min={0} max={64} {...bindNumber(draft, set, locked, 'ocr.threads')} />
            </Field>
            {!(o.enabled && o.engine === 'vision') && (
              <Field label={t('Max. pages per document')} locked={locked['ocr.maxPages']} hint={t('0 = all pages.')}>
                <NumberInput min={0} max={2000} {...bindNumber(draft, set, locked, 'ocr.maxPages')} />
              </Field>
            )}
          </FormGrid>
          <FormGrid>
            <Field
              label={t('Unload the OCR models')}
              locked={locked['ocr.release']}
              hint={t(
                'Frees their memory. Automatic: on the GPU after each document – before the AI analysis, so that a local model (Ollama, llama.cpp) on the same GPU gets it; on the CPU after 10 idle minutes. Loading them again takes a few seconds.',
              )}
            >
              <Select {...bind(draft, set, locked, 'ocr.release')}>
                {OCR_RELEASE.map((r) => (
                  <option key={r} value={r}>
                    {OCR_RELEASE_TEXT[r]}
                  </option>
                ))}
              </Select>
            </Field>
          </FormGrid>
          <FormGrid>
            <Switch
              label={t('Straighten rotated pages')}
              description={t('Detects pages scanned sideways or upside down.')}
              checked={o.autoRotate}
              locked={locked['ocr.autoRotate']}
              onChange={(v) => set('ocr.autoRotate', v)}
            />
            {o.enabled && o.engine === 'paddle' && (
              <Field
                label={t('“Poor text” below score')}
                locked={locked['ocr.poorBelow']}
                hint={t('Text quality is rated 0–100. Lower values read fewer documents automatically.')}
              >
                <NumberInput min={1} max={99} {...bindNumber(draft, set, locked, 'ocr.poorBelow')} />
              </Field>
            )}
          </FormGrid>
        </>
      )}
    </div>
  );
}

/** OCR with a vision model (#1055): connection, model, test. */
function VisionOcrSettings({ draft, set, locked }: SectionProps) {
  const v = draft.ocr.vision;
  const [test, setTest] = useState<{ ok: boolean; message: string; text?: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const run = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await post<{ ok: boolean; message: string; text?: string }>('/api/settings/test-ocr-vision', { vision: v }));
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };
  const ollama = v.provider === 'ollama';
  return (
    <div className="space-y-4 rounded-xl border border-border bg-surface-2 p-4">
      <DataFlowNote
        uses={t('Reading the pages of documents without a good text layer (OCR).')}
        receives={t('An image of each page that is read.')}
        destination={destinationOf(v.url)}
      />
      <FormGrid>
        <Field label={t('Provider')} locked={locked['ocr.vision.provider']}>
          <Select {...bind(draft, set, locked, 'ocr.vision.provider')}>
            <option value="ollama">Ollama</option>
            <option value="openai">{t('OpenAI-compatible API (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI …)')}</option>
          </Select>
        </Field>
        <Field label={t('Address')} locked={locked['ocr.vision.url']} hint={ollama ? undefined : t('The base address with /v1.')}>
          <Input
            placeholder={ollama ? 'http://ollama:11434' : 'http://llm-server:8000/v1'}
            {...bind(draft, set, locked, 'ocr.vision.url')}
          />
        </Field>
        <Field
          label={t('Model')}
          locked={locked['ocr.vision.model']}
          hint={t('A model that reads images, e.g. glm-ocr, qwen2.5vl, minicpm-v.')}
        >
          <Input placeholder="glm-ocr" {...bind(draft, set, locked, 'ocr.vision.model')} />
        </Field>
        {!ollama && (
          <Field label={t('API key')} locked={locked['ocr.vision.apiKey']} hint={t('Empty for servers without a key.')}>
            <SecretInput
              value={v.apiKey}
              onChange={(x) => set('ocr.vision.apiKey', x)}
              disabled={Boolean(locked['ocr.vision.apiKey'])}
            />
          </Field>
        )}
        <Field label={t('Time per page (seconds)')} locked={locked['ocr.vision.timeoutSeconds']}>
          <NumberInput min={10} max={1800} {...bindNumber(draft, set, locked, 'ocr.vision.timeoutSeconds')} />
        </Field>
        <Field
          label={t('Time between pages (seconds)')}
          locked={locked['ocr.vision.pageDelaySeconds']}
          hint={t('For services with a rate limit, e.g. 4 for at most 15 pages a minute. 0: no pause.')}
          help={t(
            'At least this long between the starts of two page requests. After a rate limit (HTTP 429) the pages slow down by themselves, a page is tried again, and a document continues after the pages it has already read.',
          )}
        >
          <NumberInput min={0} max={600} step={0.5} {...bindNumber(draft, set, locked, 'ocr.vision.pageDelaySeconds')} />
        </Field>
        <Field label={t('Temperature')} locked={locked['ocr.vision.temperature']} hint={t('0 reads most exactly.')}>
          <NumberInput min={0} max={2} step={0.1} {...bindNumber(draft, set, locked, 'ocr.vision.temperature')} />
        </Field>
        <Field
          label={t('Max. page size (px)')}
          locked={locked['ocr.vision.maxSide']}
          hint={t('Longest side of a page image. Smaller needs less GPU memory.')}
        >
          <NumberInput min={512} max={7000} step={100} {...bindNumber(draft, set, locked, 'ocr.vision.maxSide')} />
        </Field>
        <Field
          label={t('Max. text per page (tokens)')}
          locked={locked['ocr.vision.maxOutputTokens']}
          hint={t(
            'Most text the model may write for one page. 4096 is enough for most pages; dense ones (registers, tables) may need 8192. On Ollama a higher value needs more GPU memory.',
          )}
        >
          <NumberInput min={256} max={32768} step={512} {...bindNumber(draft, set, locked, 'ocr.vision.maxOutputTokens')} />
        </Field>
        <Field label={t('Max. pages per document')} locked={locked['ocr.maxPages']} hint={t('0 = all pages.')}>
          <NumberInput min={0} max={2000} {...bindNumber(draft, set, locked, 'ocr.maxPages')} />
        </Field>
      </FormGrid>
      <Field
        label={t('Instruction (optional)')}
        locked={locked['ocr.vision.prompt']}
        hint={t(
          'Empty: transcribe the page exactly, nothing else. Models made for OCR often want their own short instruction, e.g. glm-ocr: Text Recognition:',
        )}
      >
        <Textarea rows={2} {...bind(draft, set, locked, 'ocr.vision.prompt')} />
      </Field>
      <Alert tone="info">
        {t('The pages are sent as images to this server. With a cloud service, your documents leave your network.')}
      </Alert>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          icon={<Plug className="size-4" />}
          loading={testing}
          disabled={!v.url.trim() || !v.model.trim()}
          onClick={() => void run()}
        >
          {t('Test with a sample page')}
        </Button>
        {test && <span className={cn('text-sm', test.ok ? 'text-success' : 'text-danger')}>{test.message}</span>}
      </div>
      {test?.text && (
        <pre
          className="max-h-40 overflow-auto rounded-lg bg-surface p-3 font-mono text-xs whitespace-pre-wrap ring-1 ring-border"
          aria-label={t('Answer of the model')}
        >
          {test.text}
        </pre>
      )}
    </div>
  );
}

/** Sign-in: password and single sign-on with an OpenID Connect provider. */
export function SignInSection({ draft, set, locked, linked }: SectionProps & { linked: boolean }) {
  const a = draft.auth;
  const o = a.oidc;
  const [test, setTest] = useState<(ConnectionTestResult & { callbackUrl?: string }) | null>(null);
  const [testing, setTesting] = useState(false);
  // Without a public address the server derives it from the request (behind a proxy from its
  // X-Forwarded-* headers): show exactly what the sign-in will use, not what the browser sees.
  const [server, setServer] = useState<{ callbackUrl: string; postLogoutUrl: string } | null>(null);
  useEffect(() => {
    if (!o.enabled) return;
    get<{ callbackUrl: string; postLogoutUrl: string }>('/api/settings/oidc-urls')
      .then(setServer)
      .catch(() => setServer(null));
  }, [o.enabled]);
  const configured = a.publicUrl.replace(/\/+$/, '');
  const callbackUrl = configured
    ? `${configured}/api/auth/oidc/callback`
    : (server?.callbackUrl ?? `${window.location.origin}/api/auth/oidc/callback`);
  const logoutUrl = configured ? `${configured}/login` : (server?.postLogoutUrl ?? `${window.location.origin}/login`);
  // The server sees another address than the browser (a proxy without X-Forwarded-Proto/-Host).
  const mismatch =
    !configured && server && new URL(server.callbackUrl).origin !== window.location.origin
      ? new URL(server.callbackUrl).origin
      : null;
  const lockedOidc = (key: keyof typeof o) => locked[`auth.oidc.${key}`];
  const runTest = async () => {
    setTesting(true);
    try {
      setTest(
        await post<ConnectionTestResult>('/api/settings/test-oidc', {
          issuer: o.issuer,
          clientId: o.clientId,
          clientSecret: o.clientSecret,
        }),
      );
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="space-y-6">
      <Switch
        label={t('Single sign-on (OpenID Connect)')}
        description={t('Sign in with Authentik, Keycloak, Authelia, Zitadel, Pocket ID or any other OpenID Connect provider.')}
        checked={o.enabled}
        locked={lockedOidc('enabled')}
        onChange={(v) => set('auth.oidc.enabled', v)}
      />
      {o.enabled && (
        <>
          <FormGrid>
            <Field
              label={t('Issuer URL')}
              locked={lockedOidc('issuer')}
              hint={t(
                'e.g. https://auth.example.com/application/o/paperless-ai/ (Authentik) or https://sso.example.com/realms/home (Keycloak)',
              )}
            >
              <Input placeholder="https://auth.example.com/…" {...bind(draft, set, locked, 'auth.oidc.issuer')} />
            </Field>
            <Field
              label={t('Public address of Paperless-AI')}
              locked={locked['auth.publicUrl']}
              hint={t('As your browser opens it. Empty: the address of the current request.')}
            >
              <Input placeholder={window.location.origin} {...bind(draft, set, locked, 'auth.publicUrl')} />
            </Field>
            <Field label={t('Client ID')} locked={lockedOidc('clientId')}>
              <Input {...bind(draft, set, locked, 'auth.oidc.clientId')} />
            </Field>
            <Field label={t('Client secret')} locked={lockedOidc('clientSecret')} hint={t('Empty for a public client.')}>
              <SecretInput
                value={o.clientSecret}
                onChange={(v) => set('auth.oidc.clientSecret', v)}
                disabled={Boolean(lockedOidc('clientSecret'))}
              />
            </Field>
          </FormGrid>
          <div className="rounded-xl border border-border bg-surface-2 p-3 text-sm">
            <div className="text-xs text-muted">{t('Redirect URI to register at the provider')}</div>
            <code className="mt-1 block font-mono text-[13px] break-all" aria-label={t('Redirect URI')}>
              {callbackUrl}
            </code>
            <div className="mt-2 text-xs text-muted">
              {tr('Post-logout redirect URI (if the provider asks for one): {url}', {
                url: <code className="font-mono">{logoutUrl}</code>,
              })}
            </div>
          </div>
          {mismatch && (
            <Alert tone="warn">
              {tr(
                'Paperless-AI sees itself as {server}, your browser opens {browser} – the sign-in would come back to the wrong address. Enter the public address above (or {env}), or let the reverse proxy send X-Forwarded-Proto and X-Forwarded-Host.',
                {
                  server: <code className="font-mono">{mismatch}</code>,
                  browser: <code className="font-mono">{window.location.origin}</code>,
                  env: <code className="font-mono">PAPERLESS_AI_URL</code>,
                },
              )}
            </Alert>
          )}
          <div>
            <Button size="sm" icon={<Plug className="size-3.5" />} loading={testing} disabled={!o.issuer} onClick={runTest}>
              {t('Test provider')}
            </Button>
            <TestResult result={test} />
          </div>
          <FormGrid>
            <Field label={t('Button label')} locked={lockedOidc('buttonLabel')}>
              <Input {...bind(draft, set, locked, 'auth.oidc.buttonLabel')} />
            </Field>
            <Field
              label={t('Scopes')}
              locked={lockedOidc('scopes')}
              hint={t('Add “groups” if your provider needs it for the groups claim.')}
            >
              <Input {...bind(draft, set, locked, 'auth.oidc.scopes')} />
            </Field>
            <Field
              label={t('User name claim')}
              locked={lockedOidc('usernameClaim')}
              hint={t('For new accounts; falls back to email, name and sub.')}
            >
              <Input {...bind(draft, set, locked, 'auth.oidc.usernameClaim')} />
            </Field>
            <Field label={t('Groups claim')} locked={lockedOidc('groupsClaim')}>
              <Input {...bind(draft, set, locked, 'auth.oidc.groupsClaim')} />
            </Field>
          </FormGrid>
          <Field
            label={t('Allowed groups')}
            locked={lockedOidc('allowedGroups')}
            hint={t('Only members of one of these groups may sign in. Empty: everyone your provider lets through.')}
          >
            <TagInput
              value={o.allowedGroups}
              onChange={(v) => set('auth.oidc.allowedGroups', v)}
              placeholder={t('e.g. paperless-admins')}
              disabled={Boolean(lockedOidc('allowedGroups'))}
            />
          </Field>
          {!o.allowedGroups.length && (
            <Alert tone="warn">
              {t(
                'Without allowed groups, everyone your provider lets through for this application can sign in – and every Paperless-AI account can change all settings. Restrict access at the provider (e.g. application bindings in Authentik) or name allowed groups here.',
              )}
            </Alert>
          )}
          <FormGrid>
            <Switch
              label={t('Create accounts automatically')}
              description={t('On the first sign-in. Off: only accounts linked in Settings → Account can sign in.')}
              checked={o.autoCreate}
              locked={lockedOidc('autoCreate')}
              onChange={(v) => set('auth.oidc.autoCreate', v)}
            />
            <Switch
              label={t('Sign out at the provider too')}
              description={t('Signing out of Paperless-AI also ends the session at the provider (if it supports it).')}
              checked={o.providerLogout}
              locked={lockedOidc('providerLogout')}
              onChange={(v) => set('auth.oidc.providerLogout', v)}
            />
          </FormGrid>
          <Field
            label={t('Apps that may sign in with single sign-on')}
            locked={lockedOidc('appRedirectUris')}
            hint={t('The address the app returns to, as its documentation names it. Empty: apps sign in with a password or an API key.')}
            help={t(
              'The app opens the sign-in of your provider in the browser; afterwards you confirm in Paperless-AI that the app may sign in, and it gets a personal API key (Settings → API keys). Only add addresses of apps you trust: the sign-in goes to whatever app waits at the address.',
            )}
          >
            <TagInput
              value={o.appRedirectUris}
              onChange={(v) => set('auth.oidc.appRedirectUris', v)}
              placeholder={t('e.g. paperlessai://auth')}
              disabled={Boolean(lockedOidc('appRedirectUris'))}
            />
          </Field>
        </>
      )}
      <div className="border-t border-border pt-5">
        <Switch
          label={t('Sign in with user name and password')}
          description={
            o.enabled
              ? linked
                ? t('Off: only single sign-on. Two-factor authentication applies to the password login only.')
                : t(
                    'To switch it off, link your account with single sign-on first (Settings → Account) – otherwise you could not sign in any more.',
                  )
              : t('Can be switched off once single sign-on is set up.')
          }
          checked={a.passwordLogin}
          locked={locked['auth.passwordLogin']}
          onChange={(v) => set('auth.passwordLogin', v)}
        />
      </div>
    </div>
  );
}
