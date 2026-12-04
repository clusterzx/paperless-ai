/**
 * Parts of the prompt wizard that its page and the setup share: the choice cards, the names of the
 * languages, the language choice, and the basics the setup asks (owners, language, titles). The
 * setup makes the first prompt with them, the wizard refines it later.
 */
import type { ReactNode } from 'react';
import { Check } from 'lucide-react';
import { WIZARD_LANGUAGES, type PromptWizardAnswers } from '@shared/promptWizard';
import { Field, Input, Select, TagInput } from './ui';
import { cn } from '../lib/format';
import { t } from '../lib/i18n';

/** Names of the languages in WIZARD_LANGUAGES, in the language of the interface (the value stays English: it goes into the prompt). */
export const LANGUAGE_NAMES: Record<string, string> = {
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

export function Choice<T extends string>({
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

type SetAnswer = <K extends keyof PromptWizardAnswers>(key: K, value: PromptWizardAnswers[K]) => void;

/** Title, tags and document type in the language of the document, or always in one language. */
export function LanguageChoice({ answers: a, onChange }: { answers: PromptWizardAnswers; onChange: SetAnswer }) {
  return (
    <div className="space-y-6">
      <Choice
        value={a.language}
        onChange={(v) => onChange('language', v)}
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
            onChange={(e) => onChange('fixedLanguage', e.target.value === '__other' ? '' : e.target.value)}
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
              onChange={(e) => onChange('fixedLanguage', e.target.value)}
              aria-label={t('Other language')}
            />
          )}
        </Field>
      )}
    </div>
  );
}

/** What the setup asks for the first prompt: whose archive it is, the language and the kind of titles. */
export function PromptBasics({ answers: a, onChange }: { answers: PromptWizardAnswers; onChange: SetAnswer }) {
  return (
    <div className="space-y-7">
      <Field
        label={t('Who owns the archive?')}
        hint={t(
          'Your own name(s) and company. Documents are addressed to you – the AI will never use these names as correspondent. This avoids the most common mistake.',
        )}
      >
        <TagInput value={a.owners} onChange={(v) => onChange('owners', v)} placeholder={t('e.g. Max Mustermann, Mustermann GmbH')} />
      </Field>
      <section className="space-y-3" aria-label={t('Language')}>
        <h3 className="text-sm font-semibold">{t('Language')}</h3>
        <LanguageChoice answers={a} onChange={onChange} />
      </section>
      <section className="space-y-3" aria-label={t('Titles')}>
        <h3 className="text-sm font-semibold">{t('Titles')}</h3>
        <Choice
          value={a.titleStyle === 'short' ? 'short' : 'descriptive'}
          onChange={(v) => onChange('titleStyle', v)}
          options={[
            { value: 'descriptive', title: t('Descriptive'), text: t('Says what the document is about.') },
            { value: 'short', title: t('Short'), text: t('2–5 words.') },
          ]}
        />
      </section>
    </div>
  );
}
