import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'wouter';
import { BookMarked, BookmarkPlus, Check, FileText, FlaskConical, Play, Save, Square, Wand2 } from 'lucide-react';
import type { AnalysisResult, DocumentSummary, PromptLibrary } from '@shared/api';
import type { MatchedPromptRule } from '@shared/promptRules';
import { Page } from '../components/Layout';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  PageHeader,
  Skeleton,
  Textarea,
  useConfirm,
  useToast,
} from '../components/ui';
import { importLegacyPrompts, SavePromptModal, ScoreBadge } from '../components/promptLibrary';
import { RuleBadge } from '../components/promptRules';
import { INVERT_THUMB } from '../components/documents';
import { during } from '../lib/activity';
import { errorMessage, get, post, put, qs } from '../lib/api';
import { useAsync, useDebounced } from '../lib/hooks';
import { cn, duration, formatDate, formatNumber } from '../lib/format';
import { useMetadata } from '../lib/metadata';
import { t, tr } from '../lib/i18n';

type RunState = { status: 'pending' | 'running' | 'done' | 'error'; result?: AnalysisResult; error?: string };

/**
 * The prompt rule the automatic processing uses for the document. The test takes its settings
 * (fields, custom fields, allowed tags and types, model) with the prompt of the playground (#1105).
 */
function AutomaticRule({ documentId }: { documentId: number }) {
  const match = useAsync(
    (signal) => get<{ rule: MatchedPromptRule | null }>(`/api/prompt-rules/match/${documentId}`, signal),
    [documentId],
  );
  if (!match.data) return null;
  const rule = match.data.rule;
  return (
    <div
      className="flex flex-wrap items-center gap-1 text-[11px] text-faint"
      title={
        rule
          ? t(
              'Tested with the settings of this prompt rule (fields, custom fields, allowed tags and document types, model) and the prompt above. Load the prompt of the rule to test exactly what the processing does.',
            )
          : undefined
      }
    >
      {rule ? t('Settings of:') : t('Automatic:')} <RuleBadge rule={rule} />
    </div>
  );
}

function Diff({ label, before, after }: { label: string; before: string | null; after: string | null }) {
  if (!after) return null;
  const changed = (before ?? '') !== after;
  return (
    <div className="text-xs">
      <span className="text-faint">{label}: </span>
      {changed ? (
        <>
          <span className="font-medium text-accent-text">{after}</span>
          {before && <span className="ml-1 text-faint line-through">{before}</span>}
        </>
      ) : (
        <span className="text-muted">{after}</span>
      )}
    </div>
  );
}

export default function PlaygroundPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const meta = useMetadata();
  const [, navigate] = useLocation();
  const library = useAsync((signal) => get<PromptLibrary>('/api/prompts', signal), []);
  const settings = useAsync(
    () => get<{ config: { processing: { systemPrompt: string } }; defaults: { systemPrompt: string } }>('/api/settings'),
    [],
  );
  const [prompt, setPrompt] = useState('');
  const [query, setQuery] = useState('');
  const q = useDebounced(query, 400);
  const docs = useAsync(
    (signal) => get<DocumentSummary[]>(`/api/playground/documents${qs({ limit: 16, query: q })}`, signal),
    [q],
  );
  // Selected documents (kept across searches once the user picked them) – shown first and analyzed.
  const [selected, setSelected] = useState<Map<number, DocumentSummary>>(new Map());
  const pickedManually = useRef(false);
  const [runs, setRuns] = useState<Record<number, RunState>>({});
  const [running, setRunning] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const [saving, setSaving] = useState(false);
  // A prompt of the library to test (?prompt=<id>), otherwise the system prompt in use.
  const [requested] = useState(() => Number(new URLSearchParams(window.location.search).get('prompt')) || null);

  useEffect(() => {
    importLegacyPrompts().then(
      (n) => {
        if (n) void library.reload();
      },
      () => undefined,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (prompt) return;
    if (requested) {
      if (!library.data) return;
      const p = library.data.prompts.find((x) => x.id === requested);
      if (p) return setPrompt(p.prompt);
    }
    if (settings.data) setPrompt(settings.data.config.processing.systemPrompt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.data, library.data]);
  useEffect(() => {
    if (docs.data && !pickedManually.current) setSelected(new Map(docs.data.slice(0, 6).map((d) => [d.id, d])));
  }, [docs.data]);
  const pick = (fn: (prev: Map<number, DocumentSummary>) => Map<number, DocumentSummary>) => {
    pickedManually.current = true;
    setSelected(fn);
  };
  const results = docs.data ?? [];
  const shownDocs = [...[...selected.values()].filter((d) => !results.some((r) => r.id === d.id)), ...results];

  const stopRef = useRef(false);
  // Leaving the page stops a running batch (no more model calls in the background).
  useEffect(
    () => () => {
      stopRef.current = true;
    },
    [],
  );
  const run = async () => {
    const ids = [...selected.keys()];
    if (!ids.length) return toast.info(t('Select at least one document'));
    setRunning(true);
    setStopRequested(false);
    stopRef.current = false;
    setRuns(Object.fromEntries(ids.map((id) => [id, { status: 'pending' } as RunState])));
    for (const id of ids) {
      if (stopRef.current) break;
      setRuns((r) => ({ ...r, [id]: { status: 'running' } }));
      try {
        // With the settings of the prompt rule that applies to the document, as the processing (#1105).
        const result = await during(
          'think',
          t('Analysing {n} document', { n: 1 }),
          post<AnalysisResult>(`/api/documents/${id}/analyze`, { prompt, ruleSettings: true }),
        );
        setRuns((r) => ({ ...r, [id]: { status: 'done', result } }));
      } catch (err) {
        setRuns((r) => ({ ...r, [id]: { status: 'error', error: errorMessage(err) } }));
      }
    }
    setRunning(false);
  };

  // The model of the last test run is the one the rating is for.
  const lastResult = Object.values(runs).find((r) => r.result)?.result;
  const testedDocs = Object.entries(runs)
    .filter(([, r]) => r.status === 'done')
    .map(([id]) => Number(id));
  const libraryEntry = library.data?.prompts.find((p) => p.prompt.trim() === prompt.trim());

  const totals = Object.values(runs).reduce(
    (acc, r) =>
      r.result ? { tokens: acc.tokens + r.result.usage.totalTokens, ms: acc.ms + r.result.durationMs, n: acc.n + 1 } : acc,
    { tokens: 0, ms: 0, n: 0 },
  );

  const useAsSystemPrompt = async () => {
    if (
      !(await confirm({
        title: t('Use this prompt?'),
        message: t('The prompt replaces the system prompt used for automatic processing.'),
        confirmLabel: t('Save'),
      }))
    )
      return;
    try {
      await put('/api/settings', { config: { processing: { systemPrompt: prompt } } });
      toast.success(t('System prompt saved'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <Page wide>
      <PageHeader
        title={t('Prompt playground')}
        description={t("Try prompts on real documents. Nothing is saved – compare the AI's suggestions with the current values.")}
        actions={
          <>
            <Button icon={<BookmarkPlus className="size-4" />} onClick={() => setSaving(true)} disabled={!prompt.trim()}>
              {t('Save & rate')}
            </Button>
            <Button icon={<Save className="size-4" />} onClick={useAsSystemPrompt} disabled={!prompt.trim()}>
              {t('Use as system prompt')}
            </Button>
          </>
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Card
            title={t('Prompt')}
            icon={<FlaskConical className="size-4" />}
            actions={
              <Button
                size="sm"
                variant="ghost"
                icon={<Wand2 className="size-3.5" />}
                onClick={() => settings.data && setPrompt(settings.data.defaults.systemPrompt)}
              >
                {t('Default')}
              </Button>
            }
          >
            {settings.loading ? (
              <Skeleton className="h-80" />
            ) : (
              <Textarea rows={18} className="font-mono text-xs" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            )}
            <p className="hint">
              {t(
                'The output format (JSON fields, custom fields) is appended automatically, exactly like during processing. A document with a prompt rule is tested with the settings of the rule.',
              )}
            </p>
            <div className="mt-4 flex items-center gap-2">
              {running ? (
                <Button
                  variant="danger"
                  icon={<Square className="size-4" />}
                  onClick={() => {
                    stopRef.current = true;
                    setStopRequested(true);
                  }}
                  disabled={stopRequested}
                >
                  {t('Stop after current')}
                </Button>
              ) : (
                <Button variant="primary" icon={<Play className="size-4" />} onClick={run}>
                  {selected.size === 1
                    ? t('Analyze {n} document', { n: selected.size })
                    : t('Analyze {n} documents', { n: selected.size })}
                </Button>
              )}
              {totals.n > 0 && (
                <span className="text-xs text-muted">
                  {t('{tokens} tokens · avg. {duration}', {
                    tokens: formatNumber(totals.tokens),
                    duration: duration(Math.round(totals.ms / totals.n)),
                  })}
                </span>
              )}
            </div>
          </Card>
          <Card
            title={t('Prompt library')}
            icon={<BookMarked className="size-4" />}
            actions={
              <Button size="sm" variant="ghost" onClick={() => navigate('/settings?tab=prompt')}>
                {t('Open library')}
              </Button>
            }
          >
            {libraryEntry && (
              <p className="mb-3 text-xs text-muted">
                {tr('This prompt is in the library as “{name}” – saving adds a rating to it.', {
                  name: <span className="font-medium text-fg">{libraryEntry.name}</span>,
                })}
              </p>
            )}
            {!library.data?.prompts.length ? (
              <p className="text-sm text-muted">
                {t('Rate prompts after a test run and keep the good ones – per use case and model.')}
              </p>
            ) : (
              <ul className="space-y-2">
                {[...library.data.prompts]
                  .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.updatedAt - a.updatedAt)
                  .slice(0, 8)
                  .map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium" title={p.name}>
                          {p.name}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <ScoreBadge score={p.score} count={p.ratings.length} />
                          {p.useCase && <Badge tone="accent">{p.useCase}</Badge>}
                          {p.models[0]?.model && (
                            <span className="truncate text-[11px] text-faint">
                              {t('best: {model}', { model: p.models[0].model })}
                            </span>
                          )}
                        </div>
                      </div>
                      <Button
                        size="sm"
                        variant="subtle"
                        onClick={() => setPrompt(p.prompt)}
                        disabled={p.prompt.trim() === prompt.trim()}
                      >
                        {t('Load')}
                      </Button>
                    </li>
                  ))}
              </ul>
            )}
          </Card>
        </div>

        <Card
          title={t('Documents')}
          description={t('Select the documents to test with')}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="h-8 w-full py-1 text-xs sm:w-48"
                placeholder={t('Text, or #12, #34…')}
                title={t('Words of title and text, or document ids: 12 or #12, 34, 56')}
                aria-label={t('Search documents')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => pick((sel) => new Map([...sel, ...results.map((d) => [d.id, d] as const)]))}
              >
                {t('All')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => pick(() => new Map())}>
                {t('None')}
              </Button>
            </div>
          }
        >
          {docs.error && <Alert tone="danger">{docs.error}</Alert>}
          {docs.loading && !docs.data ? (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-64 rounded-xl" />
              ))}
            </div>
          ) : !shownDocs.length ? (
            <EmptyState title={t('No documents found')} />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-4">
              {shownDocs.map((d) => {
                const r = runs[d.id];
                const s = r?.result?.suggestion;
                const currentTags = d.tags.map((id) => meta.tagName(id).toLowerCase());
                const isSel = selected.has(d.id);
                return (
                  <div
                    key={d.id}
                    className={cn(
                      'relative flex flex-col overflow-hidden rounded-xl border bg-surface transition',
                      isSel ? 'border-accent' : 'border-border opacity-80 hover:opacity-100',
                      r?.status === 'running' && 'ring-4 ring-accent/15',
                    )}
                  >
                    <button
                      className="relative isolate h-32 overflow-hidden bg-surface-2"
                      onClick={() =>
                        pick((sel) => {
                          const n = new Map(sel);
                          if (n.has(d.id)) n.delete(d.id);
                          else n.set(d.id, d);
                          return n;
                        })
                      }
                      aria-pressed={isSel}
                    >
                      <img
                        src={`/api/documents/${d.id}/thumb`}
                        alt=""
                        loading="lazy"
                        className={cn('relative z-10 size-full object-cover object-top', INVERT_THUMB)}
                        onError={(e) => {
                          e.currentTarget.style.display = 'none';
                        }}
                      />
                      <FileText className="absolute top-1/2 left-1/2 -z-0 size-8 -translate-x-1/2 -translate-y-1/2 text-border-strong" />
                      <span
                        className={cn(
                          'absolute top-2 right-2 flex size-5 items-center justify-center rounded-md border',
                          isSel ? 'border-accent bg-accent text-on-accent' : 'border-border-strong bg-surface/80',
                        )}
                      >
                        {isSel && <Check className="size-3.5" />}
                      </span>
                      {r?.status === 'running' && <span className="absolute inset-x-0 bottom-0 h-1 animate-pulse bg-accent" />}
                    </button>
                    <div className="flex flex-1 flex-col gap-1.5 p-3">
                      <div className="line-clamp-2 text-sm font-medium" title={d.title}>
                        {d.title}
                      </div>
                      <div className="text-[11px] text-faint">
                        #{d.id} · {formatDate(d.created)}
                      </div>
                      {isSel && <AutomaticRule documentId={d.id} />}
                      {r?.status === 'error' && <p className="text-xs text-danger">{r.error}</p>}
                      {s && (
                        <div className="mt-1 space-y-1 border-t border-border pt-2">
                          <Diff label={t('Title')} before={d.title} after={s.title} />
                          <Diff
                            label={t('Correspondent')}
                            before={meta.correspondentName(d.correspondent)}
                            after={s.correspondent}
                          />
                          <Diff label={t('Type')} before={meta.documentTypeName(d.document_type)} after={s.document_type} />
                          <Diff label={t('Date')} before={d.created} after={s.document_date} />
                          {s.tags.length > 0 && (
                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {s.tags.map((tag) => (
                                <Badge key={tag} tone={currentTags.includes(tag.toLowerCase()) ? 'neutral' : 'accent'}>
                                  {tag}
                                </Badge>
                              ))}
                            </div>
                          )}
                          {s.custom_fields.map((c) => (
                            <div key={c.field_name} className="text-xs">
                              <span className="text-faint">{c.field_name}: </span>
                              {c.value}
                            </div>
                          ))}
                          <div className="pt-1 text-[10px] text-faint">
                            {t('{tokens} tokens · {duration}', {
                              tokens: formatNumber(r.result!.usage.totalTokens),
                              duration: duration(r.result!.durationMs),
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      <SavePromptModal
        open={saving}
        onClose={() => setSaving(false)}
        prompt={prompt}
        documents={testedDocs}
        useCases={library.data?.useCases ?? []}
        defaults={{
          name: libraryEntry?.name ?? t('Prompt {date}', { date: formatDate(Date.now()) }),
          useCase: libraryEntry?.useCase,
          model: lastResult?.model ?? library.data?.current.model,
          provider: lastResult?.provider ?? library.data?.current.provider,
          score: lastResult ? 7 : 0,
        }}
        onSaved={() => void library.reload()}
      />
    </Page>
  );
}
