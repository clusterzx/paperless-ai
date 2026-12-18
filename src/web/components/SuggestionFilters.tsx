import { useEffect, useState } from 'react';
import {
  RAG_SUGGESTION_DEADLINE_PERIODS,
  RAG_SUGGESTION_PERIODS,
  type RagSuggestionFilters,
  type RagSuggestionNameFilter,
  type RagSuggestionPreview,
  type RagSuggestionSettings,
} from '@shared/api';
import { Alert, Button, Field, Modal, Segmented, Select, Spinner, TagInput } from './ui';
import { errorMessage, get, post, put } from '../lib/api';
import { useDebounced } from '../lib/hooks';
import { formatNumber } from '../lib/format';
import { t } from '../lib/i18n';

const PERIOD_LABEL: Record<string, string> = {
  '7': t('7 days'),
  '30': t('30 days'),
  '90': t('90 days'),
  '365': t('1 year'),
  any: t('Any time'),
};

const DEADLINE_LABEL: Record<number, string> = {
  0: t('None'),
  7: t('Next 7 days'),
  14: t('Next 14 days'),
  30: t('Next 30 days'),
  90: t('Next 90 days'),
};

function NameFilterField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: RagSuggestionNameFilter;
  options: string[];
  onChange: (v: RagSuggestionNameFilter) => void;
}) {
  return (
    <Field label={label}>
      <div className="space-y-2">
        <Select
          value={value.mode}
          onChange={(e) => onChange({ ...value, mode: e.target.value as RagSuggestionNameFilter['mode'] })}
        >
          <option value="except">{t('All except these')}</option>
          <option value="only">{t('Only these')}</option>
        </Select>
        <TagInput
          value={value.values}
          suggestions={options.filter((o) => !value.values.includes(o))}
          placeholder={value.mode === 'only' ? t('Choose…') : t('None excluded')}
          onChange={(values) => onChange({ ...value, values })}
        />
      </div>
    </Field>
  );
}

/**
 * The own filters of the chat suggestions: which documents the AI writes the questions from. The
 * preview counts the matching documents on the server without asking the AI.
 */
export function SuggestionFiltersDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const [settings, setSettings] = useState<RagSuggestionSettings | null>(null);
  const [draft, setDraft] = useState<RagSuggestionFilters | null>(null);
  const [preview, setPreview] = useState<RagSuggestionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const debounced = useDebounced(draft, 300);

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    setError(null);
    get<RagSuggestionSettings>('/api/rag/suggestions/filters', ac.signal)
      .then((s) => {
        setSettings(s);
        setDraft(s.filters);
      })
      .catch((err: unknown) => !ac.signal.aborted && setError(errorMessage(err)));
    return () => ac.abort();
  }, [open]);

  useEffect(() => {
    if (!open || !debounced) return;
    let current = true;
    post<RagSuggestionPreview>('/api/rag/suggestions/preview', debounced)
      .then((p) => current && setPreview(p))
      .catch(() => current && setPreview(null));
    return () => {
      current = false;
    };
  }, [open, debounced]);

  const set = <K extends keyof RagSuggestionFilters>(key: K, value: RagSuggestionFilters[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      await put('/api/rag/suggestions/filters', draft);
      onSaved();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('Suggestion filters')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button onClick={save} loading={saving} disabled={!draft}>
            {t('Save')}
          </Button>
        </>
      }
    >
      {error && (
        <Alert tone="warn" className="mb-4">
          {error}
        </Alert>
      )}
      {!draft || !settings ? (
        !error && <Spinner />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            {t('The AI reads excerpts of the documents these filters match and suggests questions it can answer from them.')}
          </p>
          <Field label={t('Added within')}>
            <Segmented
              label={t('Added within')}
              value={draft.addedWithinDays === null ? 'any' : String(draft.addedWithinDays)}
              onChange={(v) =>
                set('addedWithinDays', v === 'any' ? null : (Number(v) as RagSuggestionFilters['addedWithinDays']))
              }
              options={RAG_SUGGESTION_PERIODS.map((p) => {
                const key = p === null ? 'any' : String(p);
                return { value: key, label: PERIOD_LABEL[key] };
              })}
            />
          </Field>
          <NameFilterField
            label={t('Document types')}
            value={draft.documentTypes}
            options={settings.options.documentTypes}
            onChange={(v) => set('documentTypes', v)}
          />
          <details className="group rounded-xl border border-border bg-surface-2/50 px-4 py-3">
            <summary className="cursor-pointer text-sm font-medium text-fg select-none">{t('Advanced')}</summary>
            <div className="mt-4 space-y-4">
              <NameFilterField
                label={t('Tags')}
                value={draft.tags}
                options={settings.options.tags}
                onChange={(v) => set('tags', v)}
              />
              <NameFilterField
                label={t('Correspondents')}
                value={draft.correspondents}
                options={settings.options.correspondents}
                onChange={(v) => set('correspondents', v)}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('Minimum documents per correspondent')}>
                  <Select
                    value={String(draft.minDocumentsPerCorrespondent)}
                    onChange={(e) => set('minDocumentsPerCorrespondent', Number(e.target.value))}
                  >
                    {[1, 2, 3, 5, 10, 20].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={t('Maximum suggestions per correspondent')}>
                  <Select
                    value={String(draft.maxPerCorrespondent)}
                    onChange={(e) => set('maxPerCorrespondent', Number(e.target.value))}
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              {settings.calendar && (
                <Field label={t('Upcoming deadlines')} hint={t('Deadlines from the calendar have their own period.')}>
                  <Select
                    value={String(draft.deadlinesWithinDays)}
                    onChange={(e) =>
                      set('deadlinesWithinDays', Number(e.target.value) as RagSuggestionFilters['deadlinesWithinDays'])
                    }
                  >
                    {RAG_SUGGESTION_DEADLINE_PERIODS.map((d) => (
                      <option key={d} value={d}>
                        {DEADLINE_LABEL[d]}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>
          </details>
          <div className="rounded-xl bg-surface-2 px-4 py-3 text-sm" aria-live="polite">
            {preview ? (
              <>
                <span className="font-semibold text-fg tabular-nums">
                  {t('{n} documents', { n: formatNumber(preview.documents) })}
                </span>
                {settings.calendar && draft.deadlinesWithinDays > 0 && (
                  <span className="text-muted"> · {t('{n} deadlines', { n: formatNumber(preview.deadlines) })}</span>
                )}
                {preview.documents === 0 && preview.deadlines === 0 && (
                  <span className="text-muted"> – {t('no suggestions with these filters')}</span>
                )}
              </>
            ) : (
              <span className="text-muted">{t('Counting…')}</span>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
