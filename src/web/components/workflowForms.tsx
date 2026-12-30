/**
 * Forms of workflows shared by the list editor (workflowEditor.tsx) and the canvas
 * (workflowCanvas.tsx): trigger, conditions (nested groups), actions, their labels and defaults.
 */
import { useState } from 'react';
import { Copy, ListTree, Plus, RefreshCw, X } from 'lucide-react';
import type { LibraryCandidates, LibraryInfo, LibraryPrompt, UserInfo, GroupInfo } from '@shared/api';
import { EVENT_KINDS } from '@shared/api';
import type { PromptRulesInfo } from '@shared/promptRules';
import { emptyOverrides } from '@shared/promptRules';
import {
  HTTP_METHODS,
  INTAKE_CHANNELS,
  isGroup,
  OCR_OUTCOMES,
  TEMPLATE_FIELDS,
  VALUE_OPS,
  type Action,
  type ActionType,
  type Condition,
  type ConditionGroup,
  type ConditionType,
  type HttpPair,
  type OcrOutcome,
  type ValueOp,
  type Trigger,
  type TriggerType,
  type CredentialKind,
  type Workflow,
  type WorkflowCredential,
  type WorkflowDefinition,
} from '@shared/workflows';
import { Button, Field, IconButton, Input, NumberInput, Select, Switch, TagInput, Textarea, useToast } from './ui';
import { OverridesForm } from './promptRules';
import { get } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { useAsync } from '../lib/hooks';
import { cn } from '../lib/format';
import { useMetadata } from '../lib/metadata';
import { useSession } from '../lib/session';
import { t } from '../lib/i18n';

export const TRIGGER_LABELS: Record<TriggerType, string> = {
  'document.added': t('A document was added'),
  'analysis.before': t('Before the AI analysis'),
  'document.processed': t('After the AI analysis'),
  'document.updated': t('A document was changed'),
  'document.version_added': t('A new version was added'),
  schedule: t('On a schedule'),
  'date.reached': t('A date is reached'),
  manual: t('Only when started by hand'),
  'ocr.finished': t('OCR finished'),
  'analysis.failed': t('The AI analysis failed'),
  'webhook.incoming': t('An incoming webhook'),
  'workflow.called': t('Started by another workflow'),
};

export const CREDENTIAL_KIND_LABELS: Record<CredentialKind, string> = {
  bearer: t('Bearer token'),
  basic: t('User name and password'),
  header: t('Header'),
  query: t('Query parameter'),
};

export const OCR_OUTCOME_LABELS: Record<OcrOutcome, string> = {
  improved: t('the text got better'),
  kept: t('the existing text was kept'),
  failed: t('failed'),
};

export const VALUE_OP_LABELS: Record<ValueOp, string> = {
  equals: t('equals'),
  not_equals: t('does not equal'),
  contains: t('contains'),
  not_contains: t('does not contain'),
  starts_with: t('starts with'),
  ends_with: t('ends with'),
  matches: t('matches (regular expression)'),
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  empty: t('is empty'),
  not_empty: t('is not empty'),
};

export const CONDITION_LABELS: Record<ConditionType, string> = {
  tags: t('Tags'),
  correspondent: t('Correspondent'),
  document_type: t('Document type'),
  storage_path: t('Storage path'),
  owner: t('Owner'),
  custom_field: t('Custom field'),
  library: t('Library'),
  channel: t('Arrived by'),
  mail_from: t('Mail sender'),
  mail_subject: t('Mail subject'),
  folder_path: t('Folder'),
  filename: t('File name'),
  mime_type: t('File type'),
  page_count: t('Number of pages'),
  text: t('Text of the document'),
  created: t('Document date'),
  added_within: t('Added recently'),
  processed: t('Analysed by the AI'),
  analysis_failed: t('Analysis failed'),
  ai_question: t('Ask the AI'),
  value: t('A value of the run'),
};

export const ACTION_LABELS: Record<ActionType, string> = {
  set_title: t('Set the title'),
  add_tags: t('Add tags'),
  remove_tags: t('Remove tags'),
  set_correspondent: t('Set the correspondent'),
  set_document_type: t('Set the document type'),
  set_storage_path: t('Set the storage path'),
  set_custom_field: t('Set a custom field'),
  assign_asn: t('Assign the next ASN'),
  set_owner: t('Set the owner'),
  move_to_library: t('Move to a library'),
  analyze: t('Analyse with a prompt'),
  skip_analysis: t('Skip the AI analysis'),
  run_ocr: t('Read with OCR'),
  ai_extract: t('Ask the AI for a value'),
  add_calendar_event: t('Add a calendar date'),
  notify_email: t('Send an e-mail'),
  notify_webhook: t('Call a webhook'),
  notify_inapp: t('Notify in the app'),
  move_to_trash: t('Move to the trash'),
  http_request: t('Send an HTTP request'),
  run_code: t('Run code (JavaScript)'),
  set_variable: t('Set variables'),
  run_workflow: t('Start a workflow'),
};

const UPDATE_FIELDS = [
  'title',
  'tags',
  'correspondent',
  'document_type',
  'created',
  'custom_fields',
  'archive_serial_number',
  'library_id',
  'version',
];

export function triggerSummary(trigger: Trigger): string {
  switch (trigger.type) {
    case 'document.added':
      return trigger.channels?.length
        ? `${TRIGGER_LABELS[trigger.type]} (${trigger.channels.join(', ')})`
        : TRIGGER_LABELS[trigger.type];
    case 'document.updated':
      return trigger.fields?.length
        ? `${TRIGGER_LABELS[trigger.type]} (${trigger.fields.join(', ')})`
        : TRIGGER_LABELS[trigger.type];
    case 'schedule':
      return `${TRIGGER_LABELS.schedule} (${trigger.cron})`;
    case 'ocr.finished':
      return trigger.outcomes?.length
        ? `${TRIGGER_LABELS[trigger.type]} (${trigger.outcomes.map((o) => OCR_OUTCOME_LABELS[o]).join(', ')})`
        : TRIGGER_LABELS[trigger.type];
    case 'analysis.failed':
      return trigger.finalOnly ? `${TRIGGER_LABELS[trigger.type]} (${t('no attempt left')})` : TRIGGER_LABELS[trigger.type];
    case 'date.reached':
      return t('{date} {offset} days', {
        date:
          trigger.source === 'created'
            ? t('Document date')
            : trigger.source === 'calendar'
              ? t('Calendar date')
              : t('“{field}”', { field: trigger.field ?? '' }),
        offset: `${trigger.offsetDays >= 0 ? '+' : ''}${trigger.offsetDays}`,
      });
    default:
      return TRIGGER_LABELS[trigger.type];
  }
}

export function newCondition(type: ConditionType): Condition {
  switch (type) {
    case 'tags':
      return { type, mode: 'any', names: [] };
    case 'custom_field':
      return { type, name: '', op: 'set' };
    case 'library':
      return { type, ids: [] };
    case 'channel':
      return { type, channels: [] };
    case 'mail_from':
    case 'mail_subject':
    case 'folder_path':
      return { type, contains: '' };
    case 'filename':
      return { type, pattern: '*.pdf' };
    case 'mime_type':
      return { type, types: ['application/pdf'] };
    case 'page_count':
      return { type, min: 1 };
    case 'text':
      return { type, contains: '' };
    case 'created':
      return { type };
    case 'added_within':
      return { type, days: 7 };
    case 'processed':
    case 'analysis_failed':
      return { type, value: true };
    case 'ai_question':
      return { type, question: '', expect: true };
    case 'value':
      return { type, left: '{{trigger.outcome}}', op: 'equals', right: '' };
    default:
      return { type, names: [] } as Condition;
  }
}

export function newAction(type: ActionType): Action {
  switch (type) {
    case 'set_title':
      return { type, template: '{correspondent} – {document_type} {created}' };
    case 'add_tags':
    case 'remove_tags':
      return { type, names: [] };
    case 'set_correspondent':
    case 'set_document_type':
    case 'set_storage_path':
      return { type, name: null };
    case 'set_custom_field':
      return { type, name: '', value: '' };
    case 'set_owner':
      return { type, username: null };
    case 'move_to_library':
      return { type, libraryId: 0 };
    case 'analyze':
      return { type, prompt: null, overrides: emptyOverrides() };
    case 'ai_extract':
      return { type, question: '', field: '' };
    case 'add_calendar_event':
      return { type, source: 'created', offsetDays: 14, title: t('Follow up: {title}'), kind: 'deadline' };
    case 'notify_email':
      return { type, to: [], users: [], groups: [], subject: '{title}', body: t('A workflow found this document.') };
    case 'notify_webhook':
      return { type, url: 'https://', preset: 'generic' };
    case 'notify_inapp':
      return { type, users: [], groups: [], title: '{title}', body: '' };
    case 'move_to_trash':
      return { type, confirm: false };
    case 'http_request':
      return {
        type,
        method: 'GET',
        url: 'https://',
        query: [],
        headers: [],
        bodyType: 'none',
        body: '',
        timeoutSeconds: 15,
        failOnError: true,
        responseFormat: 'auto',
        sensitive: false,
      };
    case 'run_code':
      return {
        type,
        code: 'const m = document.content.match(/Invoice no\\.? (\\S+)/i);\nreturn { invoice: m ? m[1] : null };',
        timeoutSeconds: 5,
      };
    case 'set_variable':
      return { type, values: [{ name: 'value', value: '' }] };
    case 'run_workflow':
      return { type, workflowId: 0, documentId: '', input: '' };
    default:
      return { type } as Action;
  }
}

/** Users and groups for notifications: admins see all, owners the candidates of their library. */
export function useDirectory(libraryId: number | null, admin: boolean) {
  return useAsync<LibraryCandidates>(
    async (signal) => {
      if (admin) {
        const [users, groups] = await Promise.all([
          get<UserInfo[]>('/api/users', signal),
          get<GroupInfo[]>('/api/groups', signal),
        ]);
        return {
          users: users
            .filter((u) => !u.disabled)
            .map((u) => ({ id: u.id, name: u.displayName ? `${u.displayName} (${u.username})` : u.username })),
          groups: groups.map((g) => ({ id: g.id, name: g.name })),
        };
      }
      if (libraryId === null) return { users: [], groups: [] };
      return get<LibraryCandidates>(`/api/libraries/${libraryId}/candidates`, signal);
    },
    [libraryId, admin],
  );
}

export function Chips<T extends string>({
  options,
  value,
  onChange,
  labels,
}: {
  options: readonly T[];
  value: T[];
  onChange: (v: T[]) => void;
  labels?: Partial<Record<T, string>>;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o);
        return (
          <button
            key={o}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== o) : [...value, o])}
            className={cn(
              'rounded-full border px-2.5 py-0.5 text-xs transition',
              on ? 'border-accent bg-accent-soft text-fg' : 'border-border text-muted hover:text-fg',
            )}
          >
            {labels?.[o] ?? o}
          </button>
        );
      })}
    </div>
  );
}

export function IdPicker({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: number; name: string }[];
  value: number[];
  onChange: (v: number[]) => void;
}) {
  return (
    <Field label={label}>
      <div className="flex flex-wrap gap-1.5">
        {options.length === 0 && <span className="text-xs text-faint">–</span>}
        {options.map((o) => {
          const on = value.includes(o.id);
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((v) => v !== o.id) : [...value, o.id])}
              className={cn(
                'rounded-full border px-2.5 py-0.5 text-xs transition',
                on ? 'border-accent bg-accent-soft text-fg' : 'border-border text-muted hover:text-fg',
              )}
            >
              {o.name}
            </button>
          );
        })}
      </div>
    </Field>
  );
}

export interface EditorData {
  libraries: LibraryInfo[];
  prompts: LibraryPrompt[];
  ruleInfo: PromptRulesInfo | null;
  directory: LibraryCandidates;
  /** Workflows "Start a workflow" can start. */
  workflows: Pick<Workflow, 'id' | 'name' | 'libraryId' | 'trigger'>[];
  /** Stored credentials of HTTP requests (administrators). */
  credentials: WorkflowCredential[];
}

// ---------------------------------------------------------------- conditions

export function ConditionEditor({ c, onChange, data }: { c: Condition; onChange: (c: Condition) => void; data: EditorData }) {
  const meta = useMetadata();
  const names = (list: string[], suggestions: string[], placeholder?: string) => (
    <TagInput
      value={list}
      onChange={(v) => onChange({ ...c, names: v } as Condition)}
      suggestions={suggestions}
      placeholder={placeholder}
    />
  );
  switch (c.type) {
    case 'tags':
      return (
        <div className="grid gap-2 sm:grid-cols-[9rem_1fr]">
          <Select
            aria-label={t('Tag condition')}
            value={c.mode}
            onChange={(e) => onChange({ ...c, mode: e.target.value as 'any' })}
          >
            <option value="any">{t('any of')}</option>
            <option value="all">{t('all of')}</option>
            <option value="none">{t('none of')}</option>
          </Select>
          {names(
            c.names,
            meta.tags.map((tag) => tag.name),
          )}
        </div>
      );
    case 'correspondent':
      return names(
        c.names,
        meta.correspondents.map((item) => item.name),
        t('is one of …'),
      );
    case 'document_type':
      return names(
        c.names,
        meta.documentTypes.map((item) => item.name),
        t('is one of …'),
      );
    case 'storage_path':
      return names(c.names, data.ruleInfo?.storagePaths ?? []);
    case 'owner':
      return names(c.names, data.ruleInfo?.owners ?? []);
    case 'custom_field':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_8rem_1fr]">
          <Input
            aria-label={t('Field')}
            list="wf-custom-fields"
            value={c.name}
            placeholder={t('Field')}
            onChange={(e) => onChange({ ...c, name: e.target.value })}
          />
          <Select aria-label={t('Comparison')} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as 'set' })}>
            <option value="set">{t('is set')}</option>
            <option value="equals">{t('equals')}</option>
            <option value="gte">≥</option>
            <option value="lte">≤</option>
          </Select>
          {c.op !== 'set' && (
            <Input aria-label={t('Value')} value={c.value ?? ''} onChange={(e) => onChange({ ...c, value: e.target.value })} />
          )}
        </div>
      );
    case 'library':
      return (
        <IdPicker
          label={t('One of')}
          options={data.libraries.map((l) => ({ id: l.id, name: l.name }))}
          value={c.ids}
          onChange={(ids) => onChange({ ...c, ids })}
        />
      );
    case 'channel':
      return <Chips options={INTAKE_CHANNELS} value={c.channels} onChange={(channels) => onChange({ ...c, channels })} />;
    case 'mail_from':
    case 'mail_subject':
    case 'folder_path':
      return (
        <Input
          aria-label={t('contains')}
          placeholder={t('contains …')}
          value={c.contains}
          onChange={(e) => onChange({ ...c, contains: e.target.value })}
        />
      );
    case 'filename':
      return (
        <Input
          aria-label={t('Pattern')}
          placeholder={t('e.g. scan_*.pdf')}
          value={c.pattern}
          onChange={(e) => onChange({ ...c, pattern: e.target.value })}
        />
      );
    case 'mime_type':
      return (
        <TagInput
          value={c.types}
          onChange={(types) => onChange({ ...c, types })}
          suggestions={[
            'application/pdf',
            'image/*',
            'image/jpeg',
            'image/png',
            'image/tiff',
            'text/*',
            'text/html',
            'message/rfc822',
          ]}
        />
      );
    case 'page_count':
      return (
        <div className="grid grid-cols-2 gap-2">
          <NumberInput aria-label={t('At least')} min={0} value={c.min ?? 0} onChange={(v) => onChange({ ...c, min: v })} />
          <NumberInput aria-label={t('At most')} min={0} value={c.max ?? 9999} onChange={(v) => onChange({ ...c, max: v })} />
        </div>
      );
    case 'text':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            aria-label={t('Text contains')}
            placeholder={t('contains …')}
            value={c.contains ?? ''}
            onChange={(e) => onChange({ ...c, contains: e.target.value || undefined })}
          />
          <Input
            aria-label={t('Regular expression')}
            placeholder={t('or matches /…/ (optional)')}
            value={c.regex ?? ''}
            onChange={(e) => onChange({ ...c, regex: e.target.value || undefined })}
          />
        </div>
      );
    case 'created':
      return (
        <div className="grid grid-cols-2 gap-2">
          <Input
            aria-label={t('From')}
            type="date"
            value={c.from ?? ''}
            onChange={(e) => onChange({ ...c, from: e.target.value || undefined })}
          />
          <Input
            aria-label={t('To')}
            type="date"
            value={c.to ?? ''}
            onChange={(e) => onChange({ ...c, to: e.target.value || undefined })}
          />
        </div>
      );
    case 'added_within':
      return <NumberInput aria-label={t('Days')} min={0} value={c.days} onChange={(days) => onChange({ ...c, days })} />;
    case 'processed':
    case 'analysis_failed':
      return (
        <Select
          aria-label={CONDITION_LABELS[c.type]}
          value={c.value ? 'yes' : 'no'}
          onChange={(e) => onChange({ ...c, value: e.target.value === 'yes' })}
        >
          <option value="yes">{t('yes')}</option>
          <option value="no">{t('no')}</option>
        </Select>
      );
    case 'ai_question':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
          <Textarea
            aria-label={t('Question')}
            rows={2}
            placeholder={t('e.g. Is this an invoice above 500 €?')}
            value={c.question}
            onChange={(e) => onChange({ ...c, question: e.target.value })}
          />
          <Select
            aria-label={t('Expected answer')}
            value={c.expect ? 'yes' : 'no'}
            onChange={(e) => onChange({ ...c, expect: e.target.value === 'yes' })}
          >
            <option value="yes">{t('answer: yes')}</option>
            <option value="no">{t('answer: no')}</option>
          </Select>
        </div>
      );
    case 'value':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_10rem_1fr]">
          <Input
            aria-label={t('Value')}
            className="font-mono text-xs"
            placeholder="{{nodes.a1.status}}"
            value={c.left}
            onChange={(e) => onChange({ ...c, left: e.target.value })}
          />
          <Select aria-label={t('Comparison')} value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as ValueOp })}>
            {VALUE_OPS.map((op) => (
              <option key={op} value={op}>
                {VALUE_OP_LABELS[op]}
              </option>
            ))}
          </Select>
          {c.op !== 'empty' && c.op !== 'not_empty' && (
            <Input
              aria-label={t('Compared with')}
              value={c.right ?? ''}
              onChange={(e) => onChange({ ...c, right: e.target.value })}
            />
          )}
        </div>
      );
  }
}

/** Name and value pairs (query parameters, headers, variables); `secret`: values can be hidden. */
export function PairList({
  pairs,
  onChange,
  label,
  secret,
}: {
  pairs: HttpPair[];
  onChange: (pairs: HttpPair[]) => void;
  label: string;
  secret?: boolean;
}) {
  const set = (i: number, p: Partial<HttpPair>) => onChange(pairs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  return (
    <div className="space-y-1.5">
      {pairs.map((p, i) => (
        <div
          key={i}
          className={cn('grid items-center gap-1.5', secret ? 'grid-cols-[1fr_1.4fr_auto_auto]' : 'grid-cols-[1fr_1.4fr_auto]')}
        >
          <Input
            aria-label={t('{label} {n}: name', { label, n: i + 1 })}
            placeholder={t('Name')}
            value={p.name}
            onChange={(e) => set(i, { name: e.target.value })}
          />
          <Input
            aria-label={t('{label} {n}: value', { label, n: i + 1 })}
            placeholder={t('Value')}
            type={p.secret ? 'password' : 'text'}
            autoComplete="off"
            value={p.value}
            onChange={(e) => set(i, { value: e.target.value })}
          />
          {secret && (
            <label
              className="flex items-center gap-1 text-xs text-muted"
              title={t('Hidden from others and never written to the run log')}
            >
              <input
                type="checkbox"
                checked={Boolean(p.secret)}
                onChange={(e) => set(i, { secret: e.target.checked || undefined })}
              />
              {t('secret')}
            </label>
          )}
          <IconButton
            label={t('Remove {label} {n}', { label, n: i + 1 })}
            onClick={() => onChange(pairs.filter((_, j) => j !== i))}
          >
            <X className="size-3.5" />
          </IconButton>
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        icon={<Plus className="size-3.5" />}
        onClick={() => onChange([...pairs, { name: '', value: '' }])}
      >
        {t('Add')}
      </Button>
    </div>
  );
}

export function GroupEditor({
  group,
  onChange,
  onRemove,
  data,
  depth = 0,
}: {
  group: ConditionGroup;
  onChange: (g: ConditionGroup) => void;
  onRemove?: () => void;
  data: EditorData;
  depth?: number;
}) {
  const [adding, setAdding] = useState<ConditionType>('tags');
  const set = (i: number, item: Condition | ConditionGroup) =>
    onChange({ ...group, items: group.items.map((x, j) => (j === i ? item : x)) });
  const remove = (i: number) => onChange({ ...group, items: group.items.filter((_, j) => j !== i) });
  return (
    <div className={cn('space-y-2', depth > 0 && 'rounded-xl border border-dashed border-border p-3')}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">{depth > 0 ? t('Group:') : t('Documents where')}</span>
        <Select
          aria-label={t('Combine conditions')}
          className="w-56"
          value={group.op}
          onChange={(e) => onChange({ ...group, op: e.target.value as 'all' })}
        >
          <option value="all">{t('all of these match')}</option>
          <option value="any">{t('any of these matches')}</option>
        </Select>
        {onRemove && (
          <IconButton label={t('Remove group')} onClick={onRemove}>
            <X className="size-4" />
          </IconButton>
        )}
      </div>
      {group.items.length === 0 && <p className="text-xs text-faint">{t('No condition: every document.')}</p>}
      {group.items.map((item, i) =>
        isGroup(item) ? (
          <GroupEditor
            key={i}
            group={item}
            depth={depth + 1}
            data={data}
            onChange={(g) => set(i, g)}
            onRemove={() => remove(i)}
          />
        ) : (
          <div key={i} className="rounded-xl bg-surface-2 p-2.5 ring-1 ring-border">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-fg">{CONDITION_LABELS[item.type]}</span>
              <IconButton label={t('Remove condition {name}', { name: CONDITION_LABELS[item.type] })} onClick={() => remove(i)}>
                <X className="size-3.5" />
              </IconButton>
            </div>
            <ConditionEditor c={item} data={data} onChange={(c) => set(i, c)} />
          </div>
        ),
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={t('Condition to add')}
          className="w-48"
          value={adding}
          onChange={(e) => setAdding(e.target.value as ConditionType)}
        >
          {(Object.keys(CONDITION_LABELS) as ConditionType[]).map((type) => (
            <option key={type} value={type}>
              {CONDITION_LABELS[type]}
            </option>
          ))}
        </Select>
        <Button
          size="sm"
          icon={<Plus className="size-3.5" />}
          onClick={() => onChange({ ...group, items: [...group.items, newCondition(adding)] })}
        >
          {t('Add condition')}
        </Button>
        {depth < 2 && (
          <Button
            size="sm"
            variant="ghost"
            icon={<ListTree className="size-3.5" />}
            onClick={() => onChange({ ...group, items: [...group.items, { op: group.op === 'all' ? 'any' : 'all', items: [] }] })}
          >
            {t('Add group')}
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- actions

export function ActionEditor({
  a,
  id,
  onChange,
  data,
  wf,
}: {
  a: Action;
  /** The name of its output in later steps ({{nodes.<id>}}). */
  id: string;
  onChange: (a: Action) => void;
  data: EditorData;
  wf: WorkflowDefinition;
}) {
  const meta = useMetadata();
  const template = (value: string, set: (v: string) => void, label: string) => (
    <Field
      label={label}
      hint={t('Placeholders: {list}', {
        list: `${TEMPLATE_FIELDS.map((f) => `{${f}}`).join(' ')} {field:Name} {{document.…}} {{trigger.…}} {{nodes.…}} {{vars.…}}`,
      })}
    >
      <Input value={value} onChange={(e) => set(e.target.value)} />
    </Field>
  );
  switch (a.type) {
    case 'set_title':
      return template(a.template, (template) => onChange({ ...a, template }), t('Title'));
    case 'add_tags':
    case 'remove_tags':
      return (
        <TagInput
          value={a.names}
          onChange={(names) => onChange({ ...a, names })}
          suggestions={meta.tags.map((tag) => tag.name)}
        />
      );
    case 'set_correspondent':
    case 'set_document_type':
    case 'set_storage_path': {
      const suggestions =
        a.type === 'set_correspondent'
          ? meta.correspondents.map((c) => c.name)
          : a.type === 'set_document_type'
            ? meta.documentTypes.map((c) => c.name)
            : (data.ruleInfo?.storagePaths ?? []);
      return (
        <>
          <Input
            list={`wf-${a.type}`}
            aria-label={t('Name')}
            placeholder={t('Empty: remove it')}
            value={a.name ?? ''}
            onChange={(e) => onChange({ ...a, name: e.target.value || null })}
          />
          <datalist id={`wf-${a.type}`}>
            {suggestions.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </>
      );
    }
    case 'set_custom_field':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <Input
            aria-label={t('Field')}
            list="wf-custom-fields"
            placeholder={t('Field')}
            value={a.name}
            onChange={(e) => onChange({ ...a, name: e.target.value })}
          />
          <Input
            aria-label={t('Value')}
            placeholder={t('Value or {placeholder}')}
            value={a.value}
            onChange={(e) => onChange({ ...a, value: e.target.value })}
          />
        </div>
      );
    case 'set_owner':
      return (
        <Input
          aria-label={t('User name')}
          placeholder={t('Empty: no owner')}
          value={a.username ?? ''}
          onChange={(e) => onChange({ ...a, username: e.target.value || null })}
        />
      );
    case 'move_to_library':
      return (
        <Select
          aria-label={t('Target library')}
          value={a.libraryId || ''}
          onChange={(e) => onChange({ ...a, libraryId: Number(e.target.value) })}
        >
          <option value="">{t('Choose a library')}</option>
          {data.libraries
            .filter((l) => l.id !== wf.libraryId)
            .map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
        </Select>
      );
    case 'analyze':
      return (
        <div className="space-y-3">
          <Field label={t('Prompt')}>
            <Select
              value={a.prompt === null ? '' : String(a.prompt)}
              onChange={(e) => onChange({ ...a, prompt: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">{t('The system prompt')}</option>
              {data.prompts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer text-sm text-muted">{t('Settings for these documents')}</summary>
            <div className="mt-3 space-y-4">
              <OverridesForm
                overrides={a.overrides}
                onChange={(patch) => onChange({ ...a, overrides: { ...a.overrides, ...patch } })}
                info={{ customFields: data.ruleInfo?.customFields ?? [], model: data.ruleInfo?.model ?? '' }}
              />
            </div>
          </details>
        </div>
      );
    case 'ai_extract':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_12rem]">
          <Textarea
            aria-label={t('Question')}
            rows={2}
            placeholder={t('e.g. When does the contract end?')}
            value={a.question}
            onChange={(e) => onChange({ ...a, question: e.target.value })}
          />
          <Input
            aria-label={t('Into the custom field')}
            list="wf-custom-fields"
            placeholder={t('Custom field')}
            value={a.field}
            onChange={(e) => onChange({ ...a, field: e.target.value })}
          />
        </div>
      );
    case 'add_calendar_event':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <Select
            aria-label={t('From the date')}
            value={a.source}
            onChange={(e) => onChange({ ...a, source: e.target.value as 'created' })}
          >
            <option value="created">{t('Document date')}</option>
            <option value="custom_field">{t('A date field')}</option>
          </Select>
          {a.source === 'custom_field' && (
            <Input
              aria-label={t('Date field')}
              list="wf-custom-fields"
              value={a.field ?? ''}
              onChange={(e) => onChange({ ...a, field: e.target.value })}
            />
          )}
          <NumberInput
            aria-label={t('Days after')}
            value={a.offsetDays}
            onChange={(offsetDays) => onChange({ ...a, offsetDays })}
          />
          <Select
            aria-label={t('Kind')}
            value={a.kind}
            onChange={(e) => onChange({ ...a, kind: e.target.value as typeof a.kind })}
          >
            {EVENT_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </Select>
          <Input
            aria-label={t('Title')}
            className="sm:col-span-2"
            value={a.title}
            onChange={(e) => onChange({ ...a, title: e.target.value })}
          />
        </div>
      );
    case 'notify_email':
    case 'notify_inapp':
      return (
        <div className="space-y-2">
          <IdPicker
            label={t('Users')}
            options={data.directory.users}
            value={a.users}
            onChange={(users) => onChange({ ...a, users })}
          />
          <IdPicker
            label={t('Groups')}
            options={data.directory.groups}
            value={a.groups}
            onChange={(groups) => onChange({ ...a, groups })}
          />
          {a.type === 'notify_email' && (
            <Field label={t('More addresses')}>
              <TagInput value={a.to} onChange={(to) => onChange({ ...a, to })} placeholder="name@example.com" />
            </Field>
          )}
          {template(
            a.type === 'notify_email' ? a.subject : a.title,
            (v) => onChange(a.type === 'notify_email' ? { ...a, subject: v } : { ...a, title: v }),
            a.type === 'notify_email' ? t('Subject') : t('Title'),
          )}
          <Field label={t('Text')}>
            <Textarea rows={2} value={a.body} onChange={(e) => onChange({ ...a, body: e.target.value })} />
          </Field>
          <p className="text-xs text-faint">{t('Only people who may read the document are notified.')}</p>
        </div>
      );
    case 'notify_webhook':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
          <Input aria-label="URL" value={a.url} onChange={(e) => onChange({ ...a, url: e.target.value })} />
          <Select
            aria-label={t('Format')}
            value={a.preset}
            onChange={(e) => onChange({ ...a, preset: e.target.value as 'generic' })}
          >
            <option value="generic">JSON</option>
            <option value="ntfy">ntfy</option>
            <option value="gotify">Gotify</option>
          </Select>
          <Input
            aria-label={t('Secret')}
            className="sm:col-span-2"
            placeholder={t('Secret for the signature header (optional)')}
            value={a.secret ?? ''}
            onChange={(e) => onChange({ ...a, secret: e.target.value || undefined })}
          />
        </div>
      );
    case 'move_to_trash':
      return (
        <Switch
          checked={a.confirm}
          onChange={(confirm) => onChange({ ...a, confirm })}
          label={t('Yes, move matching documents to the trash')}
          description={t('They stay in the trash for the days the library keeps them.')}
        />
      );
    case 'http_request': {
      const withBody = a.method !== 'GET' && a.method !== 'HEAD';
      return (
        <div className="space-y-2.5">
          <div className="grid gap-2 sm:grid-cols-[7rem_1fr]">
            <Select
              aria-label={t('Method')}
              value={a.method}
              onChange={(e) => onChange({ ...a, method: e.target.value as typeof a.method })}
            >
              {HTTP_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
            <Input
              aria-label="URL"
              className="font-mono text-xs"
              placeholder="https://api.example.com/items/{{document.id}}"
              value={a.url}
              onChange={(e) => onChange({ ...a, url: e.target.value })}
            />
          </div>
          <Field label={t('Query parameters')}>
            <PairList label={t('Parameter')} pairs={a.query} secret onChange={(query) => onChange({ ...a, query })} />
          </Field>
          <Field
            label={t('Credential')}
            hint={
              data.credentials.length
                ? t('Its secret is added on the server; nobody sees it here or in the run log.')
                : t('Store tokens and passwords under Settings → Notifications → Workflows: credentials.')
            }
          >
            <Select
              value={a.credentialId ?? ''}
              onChange={(e) => onChange({ ...a, credentialId: e.target.value ? Number(e.target.value) : null })}
            >
              <option value="">{t('none')}</option>
              {data.credentials.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({CREDENTIAL_KIND_LABELS[c.kind]})
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('Headers')}
            hint={t('Mark keys and tokens as secret: others do not see them and the run log never contains them.')}
          >
            <PairList label={t('Header')} pairs={a.headers} secret onChange={(headers) => onChange({ ...a, headers })} />
          </Field>
          {withBody && (
            <Field label={t('Body')}>
              <div className="space-y-1.5">
                <Select
                  aria-label={t('Body type')}
                  value={a.bodyType}
                  onChange={(e) => onChange({ ...a, bodyType: e.target.value as typeof a.bodyType })}
                >
                  <option value="none">{t('no body')}</option>
                  <option value="json">JSON</option>
                  <option value="text">{t('text')}</option>
                </Select>
                {a.bodyType !== 'none' && (
                  <Textarea
                    aria-label={t('Body')}
                    className="font-mono text-xs"
                    rows={5}
                    value={a.body}
                    placeholder={a.bodyType === 'json' ? '{"title": "{{document.title}}", "tags": {{document.tags}}}' : ''}
                    onChange={(e) => onChange({ ...a, body: e.target.value })}
                  />
                )}
              </div>
            </Field>
          )}
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label={t('Time limit (seconds)')}>
              <NumberInput
                min={1}
                max={60}
                value={a.timeoutSeconds}
                onChange={(timeoutSeconds) => onChange({ ...a, timeoutSeconds })}
              />
            </Field>
            <Field label={t('Response')}>
              <Select
                value={a.responseFormat}
                onChange={(e) => onChange({ ...a, responseFormat: e.target.value as typeof a.responseFormat })}
              >
                <option value="auto">{t('automatic')}</option>
                <option value="json">JSON</option>
                <option value="text">{t('text')}</option>
              </Select>
            </Field>
          </div>
          <Switch
            checked={a.failOnError}
            onChange={(failOnError) => onChange({ ...a, failOnError })}
            label={t('Fail on an error status (4xx, 5xx)')}
          />
          <Switch
            checked={a.sensitive}
            onChange={(sensitive) => onChange({ ...a, sensitive })}
            label={t('Do not keep the response in the run log')}
          />
          <p className="text-xs text-faint">
            {t('The response is the output of this step: {example}', { example: `{{nodes.${id}.status}} {{nodes.${id}.body…}}` })}
          </p>
        </div>
      );
    }
    case 'run_code':
      return (
        <div className="space-y-2">
          <Textarea
            aria-label={t('Code')}
            className="font-mono text-xs"
            rows={8}
            spellCheck={false}
            value={a.code}
            onChange={(e) => onChange({ ...a, code: e.target.value })}
          />
          <p className="text-xs text-faint">
            {t(
              'JavaScript in a sandbox without network or files. It gets {names}; what it returns is the output of this step: {example}',
              {
                names: 'document, trigger, nodes, vars',
                example: `{{nodes.${id}…}}`,
              },
            )}
          </p>
          <Field label={t('Time limit (seconds)')}>
            <NumberInput
              min={1}
              max={30}
              value={a.timeoutSeconds}
              onChange={(timeoutSeconds) => onChange({ ...a, timeoutSeconds })}
            />
          </Field>
        </div>
      );
    case 'set_variable':
      return (
        <div className="space-y-1.5">
          <PairList
            label={t('Variable')}
            pairs={a.values}
            onChange={(values) => onChange({ ...a, values: values.map(({ name, value }) => ({ name, value })) })}
          />
          <p className="text-xs text-faint">{t('Later steps read them as {example}.', { example: '{{vars.name}}' })}</p>
        </div>
      );
    case 'run_workflow': {
      // A library workflow starts only workflows of its own library.
      const targets = data.workflows.filter((w) => w.id > 0 && (wf.libraryId === null || w.libraryId === wf.libraryId));
      return (
        <div className="space-y-2.5">
          <Field label={t('Workflow')}>
            <Select value={a.workflowId || ''} onChange={(e) => onChange({ ...a, workflowId: Number(e.target.value) || 0 })}>
              <option value="">{t('Choose …')}</option>
              {targets.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                  {w.trigger.type === 'workflow.called' ? '' : ` (${TRIGGER_LABELS[w.trigger.type]})`}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('Document (optional)')}
            hint={t('Empty: this document. Or a placeholder such as {example}.', { example: '{{loop.item}}' })}
          >
            <Input
              className="font-mono text-xs"
              value={a.documentId}
              onChange={(e) => onChange({ ...a, documentId: e.target.value })}
            />
          </Field>
          <Field
            label={t('Data (optional)')}
            hint={t('Text or JSON with placeholders; the started workflow reads it as {example}.', {
              example: '{{trigger.input}}',
            })}
          >
            <Textarea
              className="font-mono text-xs"
              rows={3}
              value={a.input}
              placeholder='{"amount": "{{nodes.ai1.answer}}"}'
              onChange={(e) => onChange({ ...a, input: e.target.value })}
            />
          </Field>
          <p className="text-xs text-faint">
            {t('The started workflow runs on its own; chains of workflows end after three steps.')}
          </p>
        </div>
      );
    }
    default:
      return <p className="text-xs text-faint">{t('No settings.')}</p>;
  }
}

/** Where a workflow starts: the trigger and its settings (list editor and trigger node of the canvas). */
export function TriggerEditor({
  wf,
  setWf,
  token,
  canRenew,
  onRenew,
  exclude = [],
}: {
  wf: WorkflowDefinition;
  setWf: (w: WorkflowDefinition) => void;
  /** The token of a saved incoming webhook. */
  token: string;
  canRenew: boolean;
  onRenew: () => void;
  /** Triggers not offered (the canvas has no "before the analysis"). */
  exclude?: TriggerType[];
}) {
  const toast = useToast();
  const meta = useMetadata();
  const { session } = useSession();
  const builtin = Boolean(session?.archive?.capabilities.libraries);
  const analysisOnly = wf.trigger.type === 'analysis.before';
  const setTrigger = (type: TriggerType) => {
    const trigger: Trigger =
      type === 'schedule'
        ? { type, cron: '0 7 * * 1', limit: 200 }
        : type === 'date.reached'
          ? { type, source: 'created', offsetDays: 30 }
          : type === 'document.added'
            ? { type, channels: [] }
            : type === 'webhook.incoming'
              ? { type, token: '' }
              : ({ type } as Trigger);
    setWf({ ...wf, trigger, stopAfterMatch: type === 'analysis.before' ? true : wf.stopAfterMatch });
  };
  return (
    <div className="space-y-3">
      <Select aria-label={t('Trigger')} value={wf.trigger.type} onChange={(e) => setTrigger(e.target.value as TriggerType)}>
        {(Object.keys(TRIGGER_LABELS) as TriggerType[])
          .filter((type) => (builtin || type !== 'document.version_added') && !exclude.includes(type))
          .map((type) => (
            <option key={type} value={type}>
              {TRIGGER_LABELS[type]}
            </option>
          ))}
      </Select>
      {wf.trigger.type === 'document.added' && (
        <Field label={t('Only documents that arrived by')} hint={t('None selected: all.')}>
          <Chips
            options={INTAKE_CHANNELS}
            value={wf.trigger.channels ?? []}
            onChange={(channels) => setWf({ ...wf, trigger: { type: 'document.added', channels } })}
          />
        </Field>
      )}
      {wf.trigger.type === 'document.updated' && (
        <Field
          label={t('When one of these changed')}
          hint={t('None selected: any change. Changes of this workflow itself never start it again.')}
        >
          <Chips
            options={UPDATE_FIELDS}
            value={wf.trigger.fields ?? []}
            onChange={(fields) => setWf({ ...wf, trigger: { type: 'document.updated', fields } })}
          />
        </Field>
      )}
      {wf.trigger.type === 'schedule' && (
        <>
          <Field label={t('Schedule (cron)')} hint={t('e.g. 0 7 * * 1 = Mondays at 7:00')}>
            <Input
              value={wf.trigger.cron}
              onChange={(e) =>
                setWf({ ...wf, trigger: { ...(wf.trigger as Extract<Trigger, { type: 'schedule' }>), cron: e.target.value } })
              }
            />
          </Field>
          <Field label={t('Documents with these tags')}>
            <TagInput
              value={wf.trigger.tags ?? []}
              onChange={(tags) => setWf({ ...wf, trigger: { ...(wf.trigger as Extract<Trigger, { type: 'schedule' }>), tags } })}
              suggestions={meta.tags.map((tag) => tag.name)}
            />
          </Field>
          <Field label={t('… and this search (optional)')}>
            <Input
              value={wf.trigger.query ?? ''}
              onChange={(e) =>
                setWf({
                  ...wf,
                  trigger: { ...(wf.trigger as Extract<Trigger, { type: 'schedule' }>), query: e.target.value || undefined },
                })
              }
            />
          </Field>
        </>
      )}
      {wf.trigger.type === 'date.reached' && (
        <>
          <Field label={t('Date')}>
            <Select
              value={wf.trigger.source}
              onChange={(e) =>
                setWf({
                  ...wf,
                  trigger: {
                    ...(wf.trigger as Extract<Trigger, { type: 'date.reached' }>),
                    source: e.target.value as 'created',
                  },
                })
              }
            >
              <option value="created">{t('Document date')}</option>
              <option value="custom_field">{t('A date field')}</option>
              <option value="calendar">{t('A calendar date of the document')}</option>
            </Select>
          </Field>
          {wf.trigger.source === 'custom_field' && (
            <Field label={t('Date field')}>
              <Input
                list="wf-custom-fields"
                value={wf.trigger.field ?? ''}
                onChange={(e) =>
                  setWf({
                    ...wf,
                    trigger: { ...(wf.trigger as Extract<Trigger, { type: 'date.reached' }>), field: e.target.value },
                  })
                }
              />
            </Field>
          )}
          <Field label={t('Days after the date')} hint={t('Negative: before the date.')}>
            <NumberInput
              value={wf.trigger.offsetDays}
              onChange={(offsetDays) =>
                setWf({ ...wf, trigger: { ...(wf.trigger as Extract<Trigger, { type: 'date.reached' }>), offsetDays } })
              }
            />
          </Field>
        </>
      )}
      {wf.trigger.type === 'ocr.finished' && (
        <Field
          label={t('Only when the OCR')}
          hint={t('None selected: any outcome. The outcome is {example}.', { example: '{{trigger.outcome}}' })}
        >
          <Chips
            options={OCR_OUTCOMES}
            labels={OCR_OUTCOME_LABELS}
            value={wf.trigger.outcomes ?? []}
            onChange={(outcomes) => setWf({ ...wf, trigger: { type: 'ocr.finished', outcomes } })}
          />
        </Field>
      )}
      {wf.trigger.type === 'analysis.failed' && (
        <Switch
          checked={Boolean(wf.trigger.finalOnly)}
          onChange={(finalOnly) => setWf({ ...wf, trigger: { type: 'analysis.failed', finalOnly } })}
          label={t('Only when no attempt is left')}
          description={t('The reason is {example}.', { example: '{{trigger.reason}}' })}
        />
      )}
      {wf.trigger.type === 'webhook.incoming' && (
        <>
          <Field label={t('Address')} hint={t('Anyone with this address can start the workflow - keep it secret.')}>
            {token ? (
              <div className="flex items-center gap-1.5">
                <Input readOnly className="font-mono text-xs" value={webhookUrl(token)} onFocus={(e) => e.target.select()} />
                <IconButton
                  label={t('Copy the address')}
                  onClick={() =>
                    void copyText(webhookUrl(token)).then(
                      () => toast.success(t('Copied')),
                      () => toast.error(t('Copying failed')),
                    )
                  }
                >
                  <Copy className="size-3.5" />
                </IconButton>
                {canRenew && (
                  <IconButton label={t('New address')} onClick={onRenew}>
                    <RefreshCw className="size-3.5" />
                  </IconButton>
                )}
              </div>
            ) : (
              <p className="text-xs text-faint">{t('The address appears once the workflow is saved.')}</p>
            )}
          </Field>
          <p className="text-xs text-muted">
            {t('POST or GET with {param}; the data of the call is {example}. Without documents the filter below chooses them.', {
              param: 'documentId / documentIds',
              example: '{{trigger.body…}}',
            })}
          </p>
          <Field label={t('Documents with these tags')}>
            <TagInput
              value={wf.trigger.tags ?? []}
              onChange={(tags) =>
                setWf({ ...wf, trigger: { ...(wf.trigger as Extract<Trigger, { type: 'webhook.incoming' }>), tags } })
              }
              suggestions={meta.tags.map((tag) => tag.name)}
            />
          </Field>
          <Field label={t('… and this search (optional)')}>
            <Input
              value={wf.trigger.query ?? ''}
              onChange={(e) =>
                setWf({
                  ...wf,
                  trigger: {
                    ...(wf.trigger as Extract<Trigger, { type: 'webhook.incoming' }>),
                    query: e.target.value || undefined,
                  },
                })
              }
            />
          </Field>
        </>
      )}
      {analysisOnly && (
        <p className="text-xs text-muted">
          {t('Shapes the analysis: which prompt and settings, or no analysis at all. This is what prompt rules are.')}
        </p>
      )}
      <Switch
        checked={wf.stopAfterMatch}
        onChange={(stopAfterMatch) => setWf({ ...wf, stopAfterMatch })}
        label={t('Stop after a match')}
        description={t('Later workflows of this trigger are skipped for the document.')}
      />
      <Switch checked={wf.enabled} onChange={(enabled) => setWf({ ...wf, enabled })} label={t('Enabled')} />
    </div>
  );
}

/** The address of an incoming webhook. */
export function webhookUrl(token: string): string {
  return `${window.location.origin}/api/hooks/workflows/${token}`;
}
