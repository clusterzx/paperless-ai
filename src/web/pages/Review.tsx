import { useEffect, useMemo, useState } from 'react';
import { useLocation, useSearch } from 'wouter';
import { Check, ExternalLink, FileSearch, MessageSquareText, PanelLeft, Plus, Save, Sparkles, Undo2 } from 'lucide-react';
import type { AnalysisResult, DocumentDetail } from '@shared/api';
import type { MatchedPromptRule } from '@shared/promptRules';
import { DocumentPicker } from '../components/DocumentPicker';
import { fieldDraftValue, formatMonetary } from '../components/customFieldInput';
import { RuleBadge } from '../components/promptRules';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  LinkButton,
  Modal,
  Skeleton,
  TagInput,
  useToast,
} from '../components/ui';
import { during } from '../lib/activity';
import { errorMessage, get, post } from '../lib/api';
import { useAsync } from '../lib/hooks';
import { duration, formatNumber } from '../lib/format';
import { useMetadata, type MetadataLookup } from '../lib/metadata';
import { t } from '../lib/i18n';

interface FormState {
  title: string;
  correspondent: string;
  documentType: string;
  created: string;
  tags: string[];
  customFields: { field_name: string; value: string }[];
}

function fromDocument(doc: DocumentDetail, meta: MetadataLookup): FormState {
  return {
    title: doc.title ?? '',
    correspondent: meta.correspondentName(doc.correspondent) ?? '',
    documentType: meta.documentTypeName(doc.document_type) ?? '',
    created: doc.created ?? '',
    tags: doc.tags.map((tag) => meta.tagName(tag)),
    // Readable values: "134,89 €" instead of "EUR134.89", the label of a choice instead of its id (the server reads both).
    customFields: doc.custom_fields
      .map((f) => {
        const def = meta.customFields.find((c) => c.id === f.field);
        const text = fieldDraftValue(def, f.value);
        return {
          field_name: def?.name ?? `#${f.field}`,
          value: def?.data_type === 'monetary' && text ? formatMonetary(text, def.extra_data?.default_currency) : text,
        };
      })
      .filter((f) => f.value !== ''),
  };
}

function Changed({ on }: { on: boolean }) {
  return on ? <span className="ml-1.5 inline-block size-1.5 rounded-full bg-accent align-middle" title={t('Changed')} /> : null;
}

function ReviewDocument({ documentId }: { documentId: number }) {
  const meta = useMetadata();
  const toast = useToast();
  const [, navigate] = useLocation();
  const doc = useAsync((signal) => get<DocumentDetail>(`/api/documents/${documentId}`, signal), [documentId]);
  // The prompt rule the document would be analysed with (before an analysis).
  const ruleMatch = useAsync(
    (signal) => get<{ rule: MatchedPromptRule | null }>(`/api/prompt-rules/match/${documentId}`, signal),
    [documentId],
  );
  const original = useMemo(() => (doc.data && meta.loaded ? fromDocument(doc.data, meta) : null), [doc.data, meta.loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const [form, setForm] = useState<FormState | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setForm(original), [original]);

  const analyze = async () => {
    if (!form) return;
    setAnalyzing(true);
    setError(null);
    try {
      const res = await during(
        'think',
        t('Analysing {n} document', { n: 1 }),
        post<AnalysisResult>(`/api/documents/${documentId}/analyze`, {}),
      );
      setAnalysis(res);
      const s = res.suggestion;
      setForm(
        (f) =>
          f && {
            ...f,
            title: s.title ?? f.title,
            correspondent: s.correspondent ?? f.correspondent,
            documentType: s.document_type ?? f.documentType,
            created: s.document_date ?? f.created,
            tags: [...f.tags, ...s.tags.filter((tag) => !f.tags.some((x) => x.toLowerCase() === tag.toLowerCase()))],
            customFields: [
              ...f.customFields.filter((c) => !s.custom_fields.some((x) => x.field_name === c.field_name)),
              ...s.custom_fields,
            ],
          },
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const save = async () => {
    if (!form || !original) return;
    setSaving(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {};
      if (form.title !== original.title) body.title = form.title;
      if (form.correspondent !== original.correspondent) body.correspondent = form.correspondent || null;
      if (form.documentType !== original.documentType) body.documentType = form.documentType || null;
      if (form.created !== original.created && form.created) body.created = form.created;
      if (JSON.stringify(form.tags) !== JSON.stringify(original.tags)) body.tags = form.tags;
      if (JSON.stringify(form.customFields) !== JSON.stringify(original.customFields))
        body.customFields = form.customFields.filter((c) => c.value.trim());
      if (analysis?.rule) body.promptId = analysis.rule.promptId;
      const res = await post<{ changed: string[]; notes: string[] }>(`/api/documents/${documentId}/apply`, body);
      toast.success(res.changed.length ? t('Saved: {fields}', { fields: res.changed.join(', ') }) : t('No changes to save'));
      for (const n of res.notes) toast.info(n);
      meta.reload();
      await doc.reload();
      setAnalysis(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (doc.error)
    return (
      <Alert tone="danger" className="m-6">
        {doc.error}
      </Alert>
    );
  if (!doc.data || !form || !original) return <Skeleton className="m-6 h-96 rounded-xl" />;
  const d = doc.data;
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => f && { ...f, [k]: v });
  const dirty = JSON.stringify(form) !== JSON.stringify(original);
  const suggestedMissing =
    analysis?.suggestion.tags.filter((tag) => !form.tags.some((x) => x.toLowerCase() === tag.toLowerCase())) ?? [];

  return (
    <div className="space-y-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-semibold">{d.title}</h2>
          <p className="text-xs text-muted">
            #{d.id}
            {d.original_file_name ? ` · ${d.original_file_name}` : ''}
            {d.user_can_change === false && (
              <Badge tone="warn" className="ml-2">
                {t('read-only for the API user')}
              </Badge>
            )}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="ghost"
            icon={<MessageSquareText className="size-4" />}
            onClick={() => navigate(`/documents/${d.id}?tab=chat`)}
          >
            {t('Chat')}
          </Button>
          <LinkButton href={d.url} size="sm" variant="ghost" icon={<ExternalLink className="size-4" />}>
            {t('Open')}
          </LinkButton>
        </div>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={t('Content')} description={t('{n} characters', { n: formatNumber(d.content.length) })} bodyClassName="p-0">
          {d.content ? (
            <pre className="max-h-[70vh] overflow-auto p-5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-muted">
              {d.content}
            </pre>
          ) : (
            <EmptyState title={t('No text content')} />
          )}
        </Card>
        <Card
          title={t('Metadata')}
          description={
            analysis
              ? `${t('AI suggestion by {model} · {tokens} tokens · {duration}', { model: analysis.model, tokens: formatNumber(analysis.usage.totalTokens), duration: duration(analysis.durationMs) })}${analysis.truncated ? ` · ${t('content truncated')}` : ''}`
              : t('Edit manually or let the AI suggest values')
          }
          actions={
            <Button size="sm" variant="subtle" icon={<Sparkles className="size-4" />} loading={analyzing} onClick={analyze}>
              {analysis ? t('Analyze again') : t('Analyze with AI')}
            </Button>
          }
        >
          <div className="space-y-4">
            {(analysis || ruleMatch.data) && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                <span>{analysis ? t('Analysed with') : t('Will be analysed with')}</span>
                <RuleBadge rule={analysis ? analysis.rule : ruleMatch.data?.rule} />
              </div>
            )}
            <Field
              label={
                <>
                  {t('Title')}
                  <Changed on={form.title !== original.title} />
                </>
              }
            >
              <Input value={form.title} onChange={(e) => set('title', e.target.value)} maxLength={128} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={
                  <>
                    {t('Correspondent')}
                    <Changed on={form.correspondent !== original.correspondent} />
                  </>
                }
              >
                <Input
                  list="review-correspondents"
                  value={form.correspondent}
                  onChange={(e) => set('correspondent', e.target.value)}
                  placeholder={t('None|masculine')}
                />
                <datalist id="review-correspondents">
                  {meta.correspondents.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </Field>
              <Field
                label={
                  <>
                    {t('Document type')}
                    <Changed on={form.documentType !== original.documentType} />
                  </>
                }
              >
                <Input
                  list="review-types"
                  value={form.documentType}
                  onChange={(e) => set('documentType', e.target.value)}
                  placeholder={t('None|masculine')}
                />
                <datalist id="review-types">
                  {meta.documentTypes.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </Field>
            </div>
            <Field
              label={
                <>
                  {t('Document date')}
                  <Changed on={form.created !== original.created} />
                </>
              }
            >
              <Input type="date" value={form.created} onChange={(e) => set('created', e.target.value)} className="max-w-xs" />
            </Field>
            <Field
              label={
                <>
                  {t('Tags')}
                  <Changed on={JSON.stringify(form.tags) !== JSON.stringify(original.tags)} />
                </>
              }
              hint={t('New tags are created when saving.')}
            >
              <TagInput value={form.tags} onChange={(v) => set('tags', v)} suggestions={meta.tags.map((tag) => tag.name)} />
            </Field>
            {suggestedMissing.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-muted">{t('AI suggested:')}</span>
                {suggestedMissing.map((tag) => (
                  <button
                    key={tag}
                    onClick={() => set('tags', [...form.tags, tag])}
                    className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 font-medium text-accent-text hover:brightness-95"
                  >
                    <Plus className="size-3" /> {tag}
                  </button>
                ))}
              </div>
            )}
            {form.customFields.length > 0 && (
              <div>
                <div className="label">
                  {t('Custom fields')}
                  <Changed on={JSON.stringify(form.customFields) !== JSON.stringify(original.customFields)} />
                </div>
                <div className="space-y-2">
                  {form.customFields.map((c, i) => (
                    <div key={c.field_name} className="grid grid-cols-[minmax(0,10rem)_1fr] items-center gap-2">
                      <span className="truncate text-sm text-muted" title={c.field_name}>
                        {c.field_name}
                      </span>
                      <Input
                        value={c.value}
                        onChange={(e) =>
                          set(
                            'customFields',
                            form.customFields.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)),
                          )
                        }
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
              <Button
                variant="ghost"
                icon={<Undo2 className="size-4" />}
                disabled={!dirty || saving}
                onClick={() => setForm(original)}
              >
                {t('Reset')}
              </Button>
              <Button variant="primary" icon={<Save className="size-4" />} disabled={!dirty} loading={saving} onClick={save}>
                {t('Save')}
              </Button>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function ReviewPage() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const fromUrl = Number(new URLSearchParams(search).get('doc')) || null;
  const [pickerOpen, setPickerOpen] = useState(false);
  const meta = useMetadata();
  const select = (id: number) => {
    setPickerOpen(false);
    navigate(`/review?doc=${id}`);
  };
  return (
    <div className="flex h-full min-h-0">
      <aside className="hidden w-80 shrink-0 flex-col border-r border-border bg-surface p-4 lg:flex">
        <h1 className="mb-3 flex items-center gap-2 font-semibold">
          <FileSearch className="size-4 text-accent" /> {t('Manual review')}
        </h1>
        <DocumentPicker selected={fromUrl} onSelect={select} meta={meta} />
      </aside>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="border-b border-border px-4 py-2 lg:hidden">
          <Button size="sm" icon={<PanelLeft className="size-4" />} onClick={() => setPickerOpen(true)}>
            {t('Choose document')}
          </Button>
        </div>
        {fromUrl ? (
          <ReviewDocument key={fromUrl} documentId={fromUrl} />
        ) : (
          <div className="flex h-full items-center justify-center">
            <EmptyState icon={<Check className="size-5" />} title={t('Select a document to review')}>
              {t(
                'Let the AI suggest title, tags, correspondent, type, date and custom fields – then decide what to save. Useful for sensitive documents you do not want to process automatically.',
              )}
            </EmptyState>
          </div>
        )}
      </div>
      <Modal open={pickerOpen} onClose={() => setPickerOpen(false)} title={t('Choose a document')} size="lg">
        <div className="h-[65vh]">
          <DocumentPicker selected={fromUrl} onSelect={select} meta={meta} />
        </div>
      </Modal>
    </div>
  );
}
