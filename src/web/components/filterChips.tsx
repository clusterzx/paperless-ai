/**
 * The filters in use, above the list of documents (#1165). Every filter of the address has a chip,
 * also those that come from a saved view or a link (library, storage path, date added, custom
 * fields): nothing filters the list unseen. Each value has its own x; "or" / "and" between the
 * values of one filter says how they combine.
 */
import { Fragment, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { LibraryInfo } from '@shared/api';
import { Badge } from './ui';
import { idSet, TagDot, toggleId, useArchive, type ListState } from './documents';
import { get } from '../lib/api';
import { formatDate } from '../lib/format';
import { useAsync } from '../lib/hooks';
import { t } from '../lib/i18n';
import type { MetadataLookup } from '../lib/metadata';

interface Chip {
  key: string;
  label: ReactNode;
  title?: string;
  tone?: 'accent' | 'danger';
  remove: Partial<ListState>;
}

interface Group {
  key: string;
  label: string;
  /** Between the chips: "or" / "and". */
  joiner?: string;
  chips: Chip[];
}

interface CustomFieldCondition {
  field: number;
  op: 'exists' | 'eq' | 'gte' | 'lte' | 'contains';
  value?: string | number | boolean;
}

function conditionsOf(cf: string | undefined): CustomFieldCondition[] {
  if (!cf) return [];
  try {
    const parsed = JSON.parse(cf) as unknown;
    return Array.isArray(parsed) ? (parsed as CustomFieldCondition[]) : [];
  } catch {
    return [];
  }
}

const range = (from: string | undefined, to: string | undefined) =>
  `${from ? formatDate(from) : '…'} - ${to ? formatDate(to) : '…'}`;

export function FilterChips({
  state,
  set,
  meta,
  onClearAll,
}: {
  state: ListState;
  set: (patch: Partial<ListState>) => void;
  meta: MetadataLookup;
  onClearAll: () => void;
}) {
  const archive = useArchive();
  const withLibraries = Boolean(archive?.capabilities.libraries && state.library);
  const libraries = useAsync(
    (signal) => (withLibraries ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [withLibraries],
  );
  const libraryName = (id: number) => libraries.data?.find((l) => l.id === id)?.name ?? t('Library {id}', { id });
  const tag = (id: number, crossed = false) => (
    <span className="inline-flex items-center gap-1">
      <TagDot name={meta.tagName(id)} color={meta.tagColor(id)} />{' '}
      <span className={crossed ? 'line-through' : undefined}>{meta.tagName(id)}</span>
    </span>
  );

  const groups: Group[] = [
    {
      key: 'library',
      label: t('Library'),
      joiner: t('or'),
      chips: idSet(state.library).map((id) => ({
        key: `l${id}`,
        label: libraryName(id),
        remove: { library: toggleId(state.library, id) },
      })),
    },
    {
      key: 'tags',
      label: t('Tags'),
      joiner: t('or'),
      chips: idSet(state.tags).map((id) => ({ key: `t${id}`, label: tag(id), remove: { tags: toggleId(state.tags, id) } })),
    },
    {
      key: 'tagsAll',
      label: state.tags ? t('and all of') : t('Tags'),
      joiner: t('and'),
      chips: idSet(state.tagsAll).map((id) => ({
        key: `a${id}`,
        label: tag(id),
        remove: { tagsAll: toggleId(state.tagsAll, id) },
      })),
    },
    {
      key: 'tagsNone',
      label: t('Without'),
      joiner: t('or'),
      chips: idSet(state.tagsNone).map((id) => ({
        key: `n${id}`,
        label: tag(id, true),
        title: t('Excluded: documents without {name}', { name: meta.tagName(id) }),
        tone: 'danger',
        remove: { tagsNone: toggleId(state.tagsNone, id) },
      })),
    },
    {
      key: 'correspondent',
      label: t('Correspondent'),
      joiner: t('or'),
      chips:
        state.correspondent === 'none'
          ? [{ key: 'c-none', label: t('Without correspondent'), remove: { correspondent: undefined } }]
          : idSet(state.correspondent).map((id) => ({
              key: `c${id}`,
              label: meta.correspondentName(id),
              remove: { correspondent: toggleId(state.correspondent, id) },
            })),
    },
    {
      key: 'documentType',
      label: t('Document type'),
      joiner: t('or'),
      chips:
        state.documentType === 'none'
          ? [{ key: 'y-none', label: t('Without document type'), remove: { documentType: undefined } }]
          : idSet(state.documentType).map((id) => ({
              key: `y${id}`,
              label: meta.documentTypeName(id),
              remove: { documentType: toggleId(state.documentType, id) },
            })),
    },
    {
      key: 'storagePath',
      label: t('Storage path'),
      chips: state.storagePath
        ? [
            {
              key: 'p',
              label: state.storagePath === 'none' ? t('Without storage path') : meta.storagePathName(Number(state.storagePath)),
              remove: { storagePath: undefined },
            },
          ]
        : [],
    },
    {
      key: 'created',
      label: t('Created'),
      chips:
        state.createdFrom || state.createdTo
          ? [
              {
                key: 'd',
                label: range(state.createdFrom, state.createdTo),
                remove: { createdFrom: undefined, createdTo: undefined },
              },
            ]
          : [],
    },
    {
      key: 'added',
      label: t('Added'),
      chips:
        state.addedFrom || state.addedTo
          ? [{ key: 'a', label: range(state.addedFrom, state.addedTo), remove: { addedFrom: undefined, addedTo: undefined } }]
          : [],
    },
    {
      key: 'cf',
      label: t('Custom fields'),
      joiner: t('and'),
      chips: conditionsOf(state.cf).map((c, i, all) => {
        const name = meta.customFields.find((f) => f.id === c.field)?.name ?? t('Field {id}', { id: c.field });
        const value = String(c.value ?? '');
        const label =
          c.op === 'exists'
            ? t('{name} is set', { name })
            : c.op === 'contains'
              ? t('{name} contains {value}', { name, value })
              : `${name} ${{ eq: '=', gte: '≥', lte: '≤' }[c.op]} ${value}`;
        const rest = all.filter((_, j) => j !== i);
        return { key: `f${i}`, label, remove: { cf: rest.length ? JSON.stringify(rest) : undefined } };
      }),
    },
  ].filter((g) => g.chips.length) as Group[];

  if (!groups.length) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm" aria-label={t('Filters in use')} role="group">
      {groups.map((g) => (
        <span key={g.key} className="inline-flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">{g.label}</span>
          {g.chips.map((c, i) => (
            <Fragment key={c.key}>
              {i > 0 && g.joiner && <span className="text-xs text-faint">{g.joiner}</span>}
              <Badge tone={c.tone ?? 'accent'} title={c.title}>
                {c.label}
                <button type="button" aria-label={t('Remove filter')} onClick={() => set(c.remove)}>
                  <X className="size-3" />
                </button>
              </Badge>
            </Fragment>
          ))}
        </span>
      ))}
      <button type="button" className="text-xs text-muted hover:text-fg hover:underline" onClick={onClearAll}>
        {t('Clear all')}
      </button>
    </div>
  );
}
