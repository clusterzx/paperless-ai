import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import {
  Bookmark,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Combine,
  CalendarDays,
  Download,
  Eye,
  FileText,
  FileUp,
  Filter,
  LayoutGrid,
  Library as LibraryIcon,
  List,
  PanelLeft,
  PanelTop,
  Pin,
  PinOff,
  RefreshCw,
  ScanText,
  Search,
  Play,
  Sparkles,
  Square,
  SquareMinus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BulkEditInput,
  BulkEditResult,
  DocumentFacetsResponse,
  DocumentListResponse,
  DocumentRow,
  LibraryInfo,
  SavedView,
  SearchInterpretation,
  StoragePathInfo,
} from '@shared/api';
import { DocumentSearchBox } from '../components/searchBox';
import { parseSearch } from '@shared/searchSyntax';
import { Page } from '../components/Layout';
import { RunWorkflowModal } from '../components/workflowEditor';
import { MergeModal } from '../components/pdfEditor';
import {
  Alert,
  Badge,
  Button,
  buttonClass,
  EmptyState,
  Field,
  IconButton,
  Input,
  LinkButton,
  Modal,
  PageHeader,
  Select,
  SlideOver,
  Skeleton,
  TagInput,
  useConfirm,
  useToast,
} from '../components/ui';
import {
  apiParams,
  DocumentThumb,
  idSet,
  INVERT_THUMB,
  searchFromState,
  SORT_OPTIONS,
  stateFromSearch,
  StatusIcon,
  TagChips,
  TagDot,
  toggleId,
  useArchive,
  type ListState,
} from '../components/documents';
import { errorMessage, get, post, qs } from '../lib/api';
import { useAsync, useDebounced, useLocalStorage } from '../lib/hooks';
import { cn, formatDate, formatNumber } from '../lib/format';
import { useMetadata, type CustomFieldMeta, type MetadataLookup } from '../lib/metadata';
import { fieldDraftValue, formatMonetary } from '../components/customFieldInput';
import { useLiveEvents } from '../lib/live';
import { useSession } from '../lib/session';
import { t } from '../lib/i18n';
import { clickSelect } from '../lib/rangeSelect';

const PAGE = 50;

/** Sizes of the tiles in the grid (#1114): the smallest width of a tile. */
const TILE_GRID: Record<TileSize, string> = {
  s: 'grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-3',
  m: 'grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-4',
  l: 'grid-cols-[repeat(auto-fill,minmax(250px,1fr))] gap-5',
};
type TileSize = 's' | 'm' | 'l';

/**
 * Each size with its role (#1127): S to scan many documents, M for every day, L to check one
 * without opening it. The text grows with the tile; S and M end after two and three lines.
 */
const TILE_TEXT: Record<TileSize, string> = {
  s: 'line-clamp-2 text-[12px] leading-snug',
  m: 'line-clamp-3 text-[13px] leading-snug',
  l: 'line-clamp-4 text-[14px] leading-snug',
};

/** The status is shown only when it needs a look: not analysed yet, or the analysis failed (#1127). */
const needsAttention = (status: DocumentRow['status']) => status === null || status === 'failed';

/** A custom field value for reading on a tile (#1128). */
function fieldText(def: CustomFieldMeta | undefined, value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (def?.data_type === 'boolean') return value ? t('yes') : t('no');
  if (def?.data_type === 'date' && typeof value === 'string') return formatDate(value);
  if (def?.data_type === 'documentlink') return (Array.isArray(value) ? value : [value]).map((v) => `#${String(v)}`).join(', ');
  const text = fieldDraftValue(def, value);
  return def?.data_type === 'monetary' && text ? formatMonetary(text, def.extra_data?.default_currency) : text;
}

/** Details, preview and download of a tile: a row (L), or over the thumbnail (S, M). */
function TileActions({ id, overlay }: { id: number; overlay?: boolean }) {
  const round = 'flex size-8 items-center justify-center rounded-full bg-surface/95 text-fg shadow-sm hover:bg-surface';
  const links = (
    <>
      <Link href={`/documents/${id}`} title={t('Details')} aria-label={t('Details')} className={overlay ? round : undefined}>
        <FileText className="size-4" />
      </Link>
      <a href={`/api/documents/${id}/file`} target="_blank" rel="noopener" title={t('Preview')} aria-label={t('Preview')} className={overlay ? round : undefined}>
        <Eye className="size-4" />
      </a>
      <a href={`/api/documents/${id}/file?original=true&inline=false`} download title={t('Download')} aria-label={t('Download')} className={overlay ? round : undefined}>
        <Download className="size-4" />
      </a>
    </>
  );
  return overlay ? (
    <div
      className={cn(
        'absolute inset-x-0 bottom-0 z-10 flex justify-center gap-1.5 bg-gradient-to-t from-black/45 to-transparent px-2 pt-6 pb-2 transition',
        // Shown when the tile is pointed at or has the focus; always on touch screens (no hover there).
        'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100',
      )}
    >
      {links}
    </div>
  ) : (
    <div className="relative z-10 grid grid-cols-3 divide-x divide-border border-t border-border text-muted [&>*]:flex [&>*]:h-9 [&>*]:items-center [&>*]:justify-center [&>*]:transition [&>*:hover]:bg-surface-2 [&>*:hover]:text-fg contrast:text-accent-text">
      {links}
    </div>
  );
}

/**
 * The thumbnail of a tile (#1127, #1128): shorter in S and M (most of the first page: letterhead,
 * sender, subject), the whole page in L. The number of pages as a badge; in L of the built-in
 * archive, arrows turn the pages.
 */
function TileThumb({ doc, size, canTurn }: { doc: DocumentRow; size: TileSize; canTurn: boolean }) {
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState(false);
  const pages = doc.page_count ?? 0;
  const turn = canTurn && size === 'l' && pages > 1;
  const go = (to: number) => {
    setFailed(false);
    setPage(Math.min(pages, Math.max(1, to)));
  };
  const arrow = 'absolute top-1/2 z-10 flex size-8 -translate-y-1/2 items-center justify-center rounded-full bg-surface/95 text-fg shadow-sm transition hover:bg-surface disabled:hidden';
  const showOnHover = 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100';
  return (
    <div className={cn('relative border-b border-border', size === 'l' ? 'aspect-[3/4]' : 'aspect-square')}>
      {page === 1 ? (
        <DocumentThumb id={doc.id} className="h-full w-full" />
      ) : failed ? (
        <div className="flex h-full w-full items-center justify-center bg-surface-2">
          <FileText className="size-6 text-faint" />
        </div>
      ) : (
        <img
          src={`/api/documents/${doc.id}/pages/${page}/image?width=480`}
          alt={t('Page {page} of {pages}', { page, pages })}
          className={cn('h-full w-full bg-surface-2 object-cover object-top', INVERT_THUMB)}
          onError={() => setFailed(true)}
        />
      )}
      {pages > 0 && (
        <span
          className={cn(
            // Bottom right, where letters have footer text, not the logo of the letterhead (#1152).
            'absolute right-2 bottom-2 z-20 rounded-full bg-black/60 px-1.5 py-px text-[10.5px] font-medium text-white tabular-nums transition-[bottom]',
            // S and M: above the buttons that appear over the bottom of the preview.
            size !== 'l' && 'group-focus-within:bottom-12 group-hover:bottom-12 [@media(hover:none)]:bottom-12',
          )}
          title={pages === 1 ? t('{n} page', { n: pages }) : t('{n} pages', { n: pages })}
        >
          {turn && page > 1 ? `${page}/${pages}` : pages}
        </span>
      )}
      {turn && (
        <>
          <button type="button" className={cn(arrow, showOnHover, 'left-2')} disabled={page <= 1} onClick={() => go(page - 1)} aria-label={t('Previous page')}>
            <ChevronLeft className="size-4" />
          </button>
          <button type="button" className={cn(arrow, showOnHover, 'right-2')} disabled={page >= pages} onClick={() => go(page + 1)} aria-label={t('Next page')}>
            <ChevronRight className="size-4" />
          </button>
        </>
      )}
      {size !== 'l' && <TileActions id={doc.id} overlay />}
    </div>
  );
}

/**
 * More about a document in L, in one line of chips (#1128): its custom fields, storage path, the
 * day it was added and its notes. Only what is filled; what does not fit is in the tooltip.
 */
function TileFacts({ doc, meta }: { doc: DocumentRow; meta: MetadataLookup }) {
  const facts: string[] = [];
  for (const f of doc.custom_fields) {
    const def = meta.customFields.find((c) => c.id === f.field);
    const text = fieldText(def, f.value);
    if (def && text) facts.push(`${def.name}: ${text}`);
  }
  const path = meta.storagePathName(doc.storage_path);
  if (path) facts.push(`${t('Storage path')}: ${path}`);
  if (doc.added) facts.push(`${t('Added')}: ${formatDate(doc.added)}`);
  if (doc.note_count) facts.push(doc.note_count === 1 ? t('1 note') : t('{n} notes', { n: doc.note_count }));
  if (!facts.length) return null;
  return (
    <div
      className="relative z-10 flex gap-1 overflow-hidden whitespace-nowrap [mask-image:linear-gradient(to_right,black_85%,transparent)]"
      title={facts.join('\n')}
    >
      {facts.map((f) => (
        <span key={f} className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted">
          {f}
        </span>
      ))}
    </div>
  );
}

/** "Correspondent: Title", the correspondent in bold and the accent colour, as in Paperless-ngx (#1116). */
function TitleWithCorrespondent({
  title,
  correspondent,
  prefixClassName,
}: {
  title: string;
  correspondent: string | null;
  /** E.g. only where the list has no column of its own for it. */
  prefixClassName?: string;
}) {
  if (!correspondent) return <>{title}</>;
  return (
    <>
      <span className={prefixClassName}>
        <span className="font-semibold text-accent-text">{correspondent}</span>
        <span className="text-muted">: </span>
      </span>
      {title}
    </>
  );
}

// ---------------------------------------------------------------- filters

/**
 * Where the included tags of the filter are: `tags` (documents with any of them) or `tagsAll`
 * (documents with all of them). Without included tags, the next ones go to `tags`.
 */
function includedTagKey(state: ListState): 'tags' | 'tagsAll' {
  return idSet(state.tagsAll).length ? 'tagsAll' : 'tags';
}

/** A tag in the filter: the first click includes it, the second excludes it, the third removes it. */
function nextTagFilter(state: ListState, id: number): Partial<ListState> {
  const key = includedTagKey(state);
  if (idSet(state[key]).includes(id)) return { [key]: toggleId(state[key], id), tagsNone: toggleId(state.tagsNone, id) };
  if (idSet(state.tagsNone).includes(id)) return { tagsNone: toggleId(state.tagsNone, id) };
  return { [key]: toggleId(state[key], id) };
}

/** Switch the included tags between "any of them" and "all of them". */
function tagMatchFilter(state: ListState, all: boolean): Partial<ListState> {
  const ids = state[includedTagKey(state)];
  return all ? { tags: undefined, tagsAll: ids } : { tags: ids, tagsAll: undefined };
}

/**
 * The chips of one filter above the list, in a group with its name: "or" / "and" stands between the
 * chips (it joins them and belongs to none), the groups are joined by "and" – every filter applies.
 */
function FilterChips({
  label,
  items,
  joiner,
  tone = 'accent',
}: {
  label: string;
  items: { key: string; content: ReactNode; title?: string; onRemove: () => void }[];
  joiner: string;
  tone?: 'accent' | 'danger';
}) {
  if (!items.length) return null;
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap items-center gap-1.5 rounded-xl bg-surface-2 py-1 pr-1 pl-2.5">
      <span className="text-xs text-muted">{label}</span>
      {items.map((item, i) => (
        <Fragment key={item.key}>
          {i > 0 && <span className="text-xs text-muted">{joiner}</span>}
          <Badge tone={tone}>
            <span title={item.title} className="inline-flex items-center gap-1">
              {item.content}
            </span>
            <button type="button" aria-label={t('Remove filter')} onClick={item.onRemove}>
              <X className="size-3" />
            </button>
          </Badge>
        </Fragment>
      ))}
    </div>
  );
}

/** With two or more included tags: whether a document needs any of them or all of them. */
function TagMatch({ all, onChange }: { all: boolean; onChange: (all: boolean) => void }) {
  const option = (value: boolean, label: string, hint: string) => (
    <button
      type="button"
      aria-pressed={all === value}
      title={hint}
      onClick={() => onChange(value)}
      className={cn('rounded-md px-2 py-0.5 transition', all === value ? 'bg-surface shadow-sm' : 'text-muted hover:text-fg')}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label={t('Chosen tags')} className="mb-1.5 inline-flex rounded-lg bg-surface-2 p-0.5 text-xs">
      {option(false, t('Any'), t('Documents with at least one of the chosen tags'))}
      {option(true, t('All'), t('Documents with every chosen tag'))}
    </div>
  );
}

function FacetList({
  title,
  items,
  selected,
  excluded,
  onToggle,
  before,
  extra,
  bare = false,
  tagColor,
}: {
  title: string;
  items: { id: number; name: string; count: number }[];
  selected: number[];
  /** Tags: excluded with a second click (documents without them). */
  excluded?: number[];
  onToggle: (id: number) => void;
  /** Above the entries (tags: any or all of them). */
  before?: ReactNode;
  extra?: ReactNode;
  /** In a dropdown of the filter bar: no heading, the search earlier, every entry (the dropdown scrolls). */
  bare?: boolean;
  /** Tags: a dot in each tag's colour (#1116). */
  tagColor?: (id: number) => string | null;
}) {
  const [all, setAll] = useState(false);
  const [find, setFind] = useState('');
  const chosen = (id: number) => selected.includes(id) || Boolean(excluded?.includes(id));
  const sorted = [...items].sort((a, b) => Number(chosen(b.id)) - Number(chosen(a.id)) || b.count - a.count || a.name.localeCompare(b.name));
  const filtered = find ? sorted.filter((i) => i.name.toLowerCase().includes(find.toLowerCase())) : sorted;
  const shown = all || find || bare ? filtered : filtered.slice(0, 8);
  // A section stays when the filter leaves nothing to choose in it, so the filters do not jump.
  if (!items.length && !extra)
    return (
      <section>
        {!bare && <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{title}</h3>}
        <p className="px-2 py-1 text-xs text-faint">{t('None in these documents')}</p>
      </section>
    );
  return (
    <section>
      {!bare && <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{title}</h3>}
      {items.length > (bare ? 8 : 12) && (
        <Input
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder={t('Find…')}
          className="mb-1.5 h-8 text-sm"
          aria-label={t('Find {title}', { title })}
        />
      )}
      {before}
      <ul className="space-y-0.5">
        {shown.map((i) => {
          const on = selected.includes(i.id);
          const off = Boolean(excluded?.includes(i.id));
          return (
            <li key={i.id}>
              <button
                type="button"
                onClick={() => onToggle(i.id)}
                aria-pressed={on || off}
                aria-label={off ? t('{name}: excluded', { name: i.name }) : undefined}
                title={excluded ? (on ? t('Click again to exclude {name}', { name: i.name }) : off ? t('Excluded: documents without {name}', { name: i.name }) : undefined) : undefined}
                className={cn(
                  'flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm transition hover:bg-surface-2',
                  on && 'bg-accent-soft text-accent-text',
                  off && 'bg-danger/10 text-danger hover:bg-danger/15',
                )}
              >
                {off ? (
                  <SquareMinus className="size-3.5 shrink-0" />
                ) : on ? (
                  <CheckSquare className="size-3.5 shrink-0" />
                ) : (
                  <Square className="size-3.5 shrink-0 text-muted" />
                )}
                {tagColor && <TagDot name={i.name} color={tagColor(i.id)} />}
                <span className={cn('min-w-0 flex-1 truncate', off && 'line-through')}>{i.name}</span>
                <span className="text-xs text-muted tabular-nums">{formatNumber(i.count)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {extra}
      {!find && !bare && filtered.length > 8 && (
        <button type="button" className="mt-1 px-2 text-xs text-accent-text hover:underline" onClick={() => setAll((a) => !a)}>
          {all ? t('Show fewer') : t('Show all {n}', { n: filtered.length })}
        </button>
      )}
    </section>
  );
}

interface FilterSection {
  key: string;
  title: string;
  /** How many choices are active (on the button of the filter bar). */
  active: number;
  content: ReactNode;
}

type FilterProps = {
  state: ListState;
  set: (patch: Partial<ListState>) => void;
  facets: DocumentFacetsResponse | null;
  meta: MetadataLookup;
};

/**
 * The filters of the documents page, once for both places (#1113): the panel on the left and the
 * bar of dropdowns above the list. `bare`: the form of the bar (no headings, see FacetList).
 */
function useFilterSections({ state, set, facets, meta }: FilterProps, bare: boolean): FilterSection[] {
  const archive = useArchive();
  const count = (list: { id: number; count: number }[] | undefined, id: number) => list?.find((x) => x.id === id)?.count ?? 0;
  const withCounts = (
    items: { id: number; name: string }[],
    list: { id: number; count: number }[] | undefined,
    selected: number[],
  ) =>
    items
      .filter((i) => count(list, i.id) > 0 || selected.includes(i.id))
      .map((i) => ({ id: i.id, name: i.name, count: count(list, i.id) }));
  // Names of the libraries (the facets only count by id).
  const withLibraries = Boolean(archive?.capabilities.libraries);
  const libraryList = useAsync(
    (signal) => (withLibraries ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [withLibraries],
  );
  // Every library the user can read, also those without a match in the current filter (count 0):
  // the section does not vanish when a filter leaves only one library with documents.
  const libraries = useMemo(() => {
    const names = new Map((libraryList.data ?? []).map((l) => [l.id, l.name]));
    const ids = [...new Set([...(libraryList.data ?? []).map((l) => l.id), ...(facets?.libraries ?? []).map((l) => l.id)])];
    return ids.map((id) => ({
      id,
      name: names.get(id) ?? t('Library {id}', { id }),
      count: count(facets?.libraries, id),
    }));
  }, [facets, libraryList.data]);
  const sections: FilterSection[] = [];
  if (archive?.capabilities.libraries && libraries.length > 1) {
    sections.push({
      key: 'library',
      title: t('Library'),
      active: idSet(state.library).length,
      content: (
        <FacetList
          bare={bare}
          title={t('Library')}
          items={libraries}
          selected={idSet(state.library)}
          onToggle={(id) => set({ library: toggleId(state.library, id) })}
        />
      ),
    });
  }
  // Tags have three states: a click includes a tag, a second click excludes it, a third one removes it.
  // Included tags match any of them or, switched over, all of them.
  const includedTags = idSet(state[includedTagKey(state)]);
  const excludedTags = idSet(state.tagsNone);
  const tags = withCounts(meta.tags, facets?.tags, [...includedTags, ...excludedTags]);
  // Shown as long as there are tags at all, also when none is in the documents of the filter.
  if (meta.tags.length) {
    sections.push({
      key: 'tags',
      title: t('Tags'),
      active: includedTags.length + excludedTags.length,
      content: (
        <FacetList
          bare={bare}
          title={t('Tags')}
          items={tags}
          selected={includedTags}
          excluded={excludedTags}
          onToggle={(id) => set(nextTagFilter(state, id))}
          tagColor={meta.tagColor}
          before={
            includedTags.length + excludedTags.length > 0 ? (
              <div className="flex items-center justify-between gap-2">
                {includedTags.length > 1 ? (
                  <TagMatch all={includedTagKey(state) === 'tagsAll'} onChange={(all) => set(tagMatchFilter(state, all))} />
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  className="mb-1.5 px-2 text-xs text-muted hover:text-fg hover:underline"
                  onClick={() => set({ tags: undefined, tagsAll: undefined, tagsNone: undefined })}
                >
                  {t('Clear tags')}
                </button>
              </div>
            ) : undefined
          }
        />
      ),
    });
  }
  const correspondents = state.correspondent === 'none' ? [] : idSet(state.correspondent);
  sections.push({
    key: 'correspondent',
    title: t('Correspondent'),
    active: state.correspondent === 'none' ? 1 : correspondents.length,
    content: (
      <FacetList
        bare={bare}
        title={t('Correspondent')}
        items={withCounts(meta.correspondents, facets?.correspondents, correspondents)}
        selected={correspondents}
        onToggle={(id) => set({ correspondent: toggleId(state.correspondent === 'none' ? undefined : state.correspondent, id) })}
        extra={
          <button
            type="button"
            className={cn('mt-0.5 px-2 text-xs hover:underline', state.correspondent === 'none' ? 'text-accent-text' : 'text-muted')}
            onClick={() => set({ correspondent: state.correspondent === 'none' ? undefined : 'none' })}
          >
            {state.correspondent === 'none' ? '✓ ' : ''}
            {t('Without correspondent')}
          </button>
        }
      />
    ),
  });
  const documentTypes = state.documentType === 'none' ? [] : idSet(state.documentType);
  const typeItems = withCounts(meta.documentTypes, facets?.documentTypes, documentTypes);
  if (meta.documentTypes.length) {
    sections.push({
      key: 'documentType',
      title: t('Document type'),
      active: state.documentType === 'none' ? 1 : documentTypes.length,
      content: (
        <FacetList
          bare={bare}
          title={t('Document type')}
          items={typeItems}
          selected={documentTypes}
          onToggle={(id) => set({ documentType: toggleId(state.documentType === 'none' ? undefined : state.documentType, id) })}
        />
      ),
    });
  }
  sections.push({
    key: 'date',
    title: t('Date'),
    active: state.createdFrom || state.createdTo ? 1 : 0,
    content: (
      <section>
        {!bare && <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">{t('Date')}</h3>}
        <div className="grid grid-cols-2 gap-2">
          <Input
            type="date"
            aria-label={t('From')}
            value={state.createdFrom ?? ''}
            onChange={(e) => set({ createdFrom: e.target.value || undefined })}
            className="h-8 text-sm"
          />
          <Input
            type="date"
            aria-label={t('To')}
            value={state.createdTo ?? ''}
            onChange={(e) => set({ createdTo: e.target.value || undefined })}
            className="h-8 text-sm"
          />
        </div>
      </section>
    ),
  });
  return sections;
}

/** The filters as a panel: on the left of the list, and in the slide-over on small screens. */
function Filters(props: FilterProps) {
  const sections = useFilterSections(props, false);
  return (
    <div className="space-y-5">
      {sections.map((s) => (
        <div key={s.key}>{s.content}</div>
      ))}
    </div>
  );
}

/** The filters as a bar of dropdowns above the list, as in Paperless-ngx (#1113). */
function FilterBar(props: FilterProps) {
  const sections = useFilterSections(props, true);
  return (
    <div className="mb-3 hidden flex-wrap items-center gap-2 lg:flex" role="toolbar" aria-label={t('Filters')}>
      {sections.map((s) => (
        <FilterDropdown key={s.key} title={s.title} active={s.active}>
          {s.content}
        </FilterDropdown>
      ))}
    </div>
  );
}

function FilterDropdown({ title, active, children }: { title: string; active: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <Button
        size="sm"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={cn(active > 0 && 'border-accent text-accent-text')}
        onClick={() => setOpen((o) => !o)}
      >
        {title}
        {active > 0 && (
          <span className="rounded-full bg-accent px-1.5 text-[11px] leading-4 font-semibold text-white tabular-nums">{active}</span>
        )}
        <ChevronDown className={cn('size-3.5 transition', open && 'rotate-180')} />
      </Button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={title}
          className="absolute top-full left-0 z-30 mt-1 max-h-[60vh] w-72 overflow-y-auto rounded-xl border border-border bg-surface p-2 shadow-pop"
        >
          {children}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- bulk actions

/** As the server allows (MAX_ZIP_DOCUMENTS). */
const MAX_DOWNLOAD = 1000;

/** The selected documents as one ZIP file – a normal browser download, streamed by the server. */
function DownloadModal({ count, query, onClose }: { count: number; query: Record<string, string>; onClose: () => void }) {
  const [original, setOriginal] = useState(false);
  const tooMany = count > MAX_DOWNLOAD;
  const start = () => {
    const a = document.createElement('a');
    a.href = `/api/documents/download${qs({ ...query, original: original || undefined })}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    onClose();
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={
        count === 1
          ? t('Download {n} document', { n: formatNumber(count) })
          : t('Download {n} documents', { n: formatNumber(count) })
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" icon={<Download className="size-4" />} disabled={tooMany} onClick={start}>
            {t('Download ZIP')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {tooMany && (
          <Alert tone="warn">
            {t('At most {n} documents can be downloaded at once – narrow the selection.', { n: formatNumber(MAX_DOWNLOAD) })}
          </Alert>
        )}
        <Field
          label={t('Files')}
          hint={t('One ZIP file; the download starts in your browser. Documents you cannot read are listed in _errors.txt.')}
        >
          <Select value={original ? 'original' : 'archive'} onChange={(e) => setOriginal(e.target.value === 'original')}>
            <option value="archive">{t('As shown – the archived PDF where there is one')}</option>
            <option value="original">{t('The original files, as they were added')}</option>
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

type BulkKind = 'addTags' | 'removeTags' | 'correspondent' | 'documentType';

function BulkEditModal({
  kind,
  meta,
  onClose,
  onApply,
}: {
  kind: BulkKind;
  meta: MetadataLookup;
  onClose: () => void;
  onApply: (edit: BulkEditInput['edit']) => void;
}) {
  const [tags, setTags] = useState<string[]>([]);
  const [value, setValue] = useState('');
  const titles: Record<BulkKind, string> = {
    addTags: t('Add tags'),
    removeTags: t('Remove tags'),
    correspondent: t('Set the correspondent'),
    documentType: t('Set the document type'),
  };
  const listId = `bulk-${kind}`;
  const options = kind === 'correspondent' ? meta.correspondents : meta.documentTypes;
  return (
    <Modal
      open
      onClose={onClose}
      title={titles[kind]}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={kind === 'addTags' || kind === 'removeTags' ? !tags.length : false}
            onClick={() =>
              onApply(
                kind === 'addTags'
                  ? { addTags: tags }
                  : kind === 'removeTags'
                    ? { removeTags: tags }
                    : { [kind]: value.trim() || null },
              )
            }
          >
            {t('Apply')}
          </Button>
        </>
      }
    >
      {kind === 'addTags' || kind === 'removeTags' ? (
        <Field label={t('Tags')} hint={kind === 'addTags' ? t('New tags are created.') : undefined}>
          <TagInput value={tags} onChange={setTags} suggestions={meta.tags.map((tag) => tag.name)} />
        </Field>
      ) : (
        <Field
          label={kind === 'correspondent' ? t('Correspondent') : t('Document type')}
          hint={t('Empty removes it. A new name is created.')}
        >
          <Input list={listId} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          <datalist id={listId}>
            {options.map((o) => (
              <option key={o.id} value={o.name} />
            ))}
          </datalist>
        </Field>
      )}
    </Modal>
  );
}

/**
 * Storage path of the selected documents (built-in archive, folder view, #1122). A storage path
 * belongs to one library: documents of another library are not changed (the server lists them as
 * failed). `libraryIds`: the libraries of the selection, null when not known (all matching).
 */
function StoragePathModal({
  paths,
  libraryIds,
  admin,
  onClose,
  onApply,
}: {
  paths: StoragePathInfo[];
  libraryIds: number[] | null;
  /** May open the settings where storage paths are added. */
  admin: boolean;
  onClose: () => void;
  onApply: (edit: BulkEditInput['edit']) => void;
}) {
  const [choice, setChoice] = useState('');
  const oneLibrary = libraryIds?.length === 1 ? libraryIds[0] : null;
  const shown = oneLibrary === null ? paths : paths.filter((p) => p.libraryId === oneLibrary);
  const pathLibraries = [...new Set(shown.map((p) => p.libraryId))];
  // Names of the libraries only when the paths of several are shown.
  const libraries = useAsync(
    (signal) => (pathLibraries.length > 1 ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [pathLibraries.length > 1],
  );
  const libraryName = (id: number) => libraries.data?.find((l) => l.id === id)?.name ?? t('Library {id}', { id });
  const option = (p: StoragePathInfo) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  );
  // None yet: say where they are added (the folder view, Settings → Archive & connection).
  if (!paths.length)
    return (
      <Modal
        open
        onClose={onClose}
        title={t('Set the storage path')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {t('Close')}
            </Button>
            {admin && (
              <Link href="/settings?tab=archive" className={buttonClass({ variant: 'primary' })}>
                {t('Open the folder view settings')}
              </Link>
            )}
          </>
        }
      >
        <Alert tone="info">
          {t(
            'There are no storage paths yet. Add them in Settings → Archive & connection → Folder view, under “Storage paths” (“Add”; shown while the folder view is switched on). A storage path is an optional template of its own for some documents, e.g. “Taxes/{year}/{title}”; all others follow the template of the folder view.',
            { year: '{{ created_year }}', title: '{{ title }}' },
          )}
        </Alert>
      </Modal>
    );
  return (
    <Modal
      open
      onClose={onClose}
      title={t('Set the storage path')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!choice}
            onClick={() => onApply({ storagePath: choice === 'none' ? null : Number(choice) })}
          >
            {t('Apply')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {oneLibrary !== null && !shown.length && (
          <Alert tone="info">{t('The library of these documents has no storage paths. Owners of a library add them in Settings → Archive & connection → Folder view.')}</Alert>
        )}
        <Field
          label={t('Storage path')}
          hint={
            oneLibrary === null
              ? t('Where the files go in the folder view. A storage path belongs to one library: documents of other libraries are not changed.')
              : t('Where the files go in the folder view.')
          }
        >
          <Select value={choice} onChange={(e) => setChoice(e.target.value)} autoFocus>
            <option value="" disabled>
              {t('Choose a storage path')}
            </option>
            <option value="none">{t('None (the template of the folder view)')}</option>
            {pathLibraries.length > 1
              ? pathLibraries.map((lib) => (
                  <optgroup key={lib} label={libraryName(lib)}>
                    {shown.filter((p) => p.libraryId === lib).map(option)}
                  </optgroup>
                ))
              : shown.map(option)}
          </Select>
        </Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- page

export default function DocumentsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const meta = useMetadata();
  const archive = useArchive();
  const { session } = useSession();
  const search = useSearch();
  const [, navigate] = useLocation();
  const state = useMemo(() => stateFromSearch(search), [search]);
  // Names of the chosen libraries for their chips above the list (only fetched while one is chosen).
  const filteredByLibrary = Boolean(state.library);
  const libraryNames = useAsync(
    (signal) => (filteredByLibrary ? get<LibraryInfo[]>('/api/libraries', signal) : Promise.resolve([] as LibraryInfo[])),
    [filteredByLibrary],
  );
  const libraryName = (id: number) => libraryNames.data?.find((l) => l.id === id)?.name ?? t('Library {id}', { id });
  const set = useCallback(
    (patch: Partial<ListState>) => navigate(`/documents${searchFromState({ ...state, ...patch })}`, { replace: true }),
    [navigate, state],
  );
  const [text, setText] = useState(state.q ?? '');
  const q = useDebounced(text, 350);
  useEffect(() => {
    // Relevance only for words to search for – tag:, created: … alone keep the date order.
    const words = Boolean(q && parseSearch(q).text);
    if ((q || undefined) !== state.q)
      set({
        q: q || undefined,
        sort: words && !state.sort ? 'relevance' : state.sort === 'relevance' && !words ? undefined : state.sort,
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const params = useMemo(() => apiParams(state), [state]);
  /** The search has words to rank by (not only tag:, created: …). */
  const searchWords = Boolean(state.q && parseSearch(state.q).text);
  const key = JSON.stringify(params);
  const [rows, setRows] = useState<DocumentRow[]>([]);
  const [count, setCount] = useState<number | null>(null);
  /** How the server understood tag:, title: … of the search. */
  const [interpretation, setInterpretation] = useState<SearchInterpretation[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [facets, setFacets] = useState<DocumentFacetsResponse | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [runWorkflow, setRunWorkflow] = useState(false);
  const [download, setDownload] = useState(false);
  const [merge, setMerge] = useState(false);
  const [allMatching, setAllMatching] = useState(false);
  const [bulk, setBulk] = useState<BulkKind | null>(null);
  const [pathModal, setPathModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  // Remembered in this browser, like the theme (#1113, #1114).
  const [filterPlace, setFilterPlace] = useLocalStorage<'side' | 'top'>('pai-documents-filters', 'side');
  const [tileSize, setTileSize] = useLocalStorage<TileSize>('pai-documents-tiles', 'm');
  // The last chosen view, also when the documents are opened again without one in the address; a
  // view in the address (a saved view, a shared link) comes first.
  const [lastView, setLastView] = useLocalStorage<'table' | 'grid'>('pai-documents-view', 'table');
  const filtersOnTop = filterPlace === 'top';
  // Filters on top: pinned, search, filters and view stay at the top while the list scrolls (#1151).
  const [filtersPinned, setFiltersPinned] = useLocalStorage<boolean>('pai-documents-filters-pinned', true);
  const stickyBar = filtersOnTop && filtersPinned;
  const [stale, setStale] = useState(false);
  const view = state.view ?? lastView;
  // Where the chosen tags are: any of them (tags) or all of them (tagsAll).
  const tagKey = includedTagKey(state);
  // A click on a correspondent, type or tag of a document filters the list by it, or takes it out of
  // the filter again; as in the filter panel, several of one kind show documents with any of them (#1120).
  const filterBy = {
    correspondent: (id: number) => set({ correspondent: toggleId(state.correspondent === 'none' ? undefined : state.correspondent, id) }),
    documentType: (id: number) => set({ documentType: toggleId(state.documentType === 'none' ? undefined : state.documentType, id) }),
    tag: (id: number) => set({ [tagKey]: toggleId(state[tagKey], id) }),
  };
  const chooseView = (next: 'table' | 'grid') => {
    setLastView(next);
    set({ view: next });
  };
  const generation = useRef(0);

  const load = useCallback(
    async (append: string | null = null) => {
      const gen = append ? generation.current : ++generation.current;
      setLoading(true);
      try {
        const res = await get<DocumentListResponse>(
          `/api/documents${qs({ ...params, limit: PAGE, cursor: append ?? undefined, count: !append })}`,
        );
        if (gen !== generation.current) return;
        setRows((r) => (append ? [...r, ...res.results] : res.results));
        setCursor(res.nextCursor);
        if (!append) {
          setCount(res.count);
          setInterpretation(res.search ?? []);
        }
        setError(null);
        setStale(false);
      } catch (err) {
        if (gen === generation.current) setError(errorMessage(err));
      } finally {
        if (gen === generation.current) setLoading(false);
      }
    },
    [params],
  );

  useEffect(() => {
    setSelected(new Set());
    setAllMatching(false);
    void load();
    // A section that takes any of its choices (tags with "any", correspondent, document type) is counted
    // without its own choice, so the others stay there to be added; every other filter still applies.
    // Tags with "all of them" are counted within the choice, showing the tags that still narrow it down.
    const counts = (p: typeof params) => get<DocumentFacetsResponse>(`/api/documents/facets${qs(p)}`);
    const anyOf = [
      ['tags', 'tags'],
      ['correspondent', 'correspondents'],
      ['documentType', 'documentTypes'],
    ] as const;
    Promise.all([
      counts(params),
      ...anyOf.map(([param, section]) =>
        params[param]
          ? counts(Object.fromEntries(Object.entries(params).filter(([k]) => k !== param))).then((f) => ({ [section]: f[section] }))
          : null,
      ),
    ]).then(([within, ...without]) => setFacets(Object.assign({ ...within }, ...without)), () => setFacets(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Infinite scroll: load the next page when the sentinel becomes visible.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !cursor) return;
    const obs = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !loading) void load(cursor);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [cursor, loading, load]);

  useLiveEvents((e) => {
    if (e.type.startsWith('document.')) setStale(true);
  });

  const views = useMemoAsync(() => get<SavedView[]>('/api/saved-views'), []);
  const saveView = async () => {
    const name = window.prompt(t('Name of the view'));
    if (!name?.trim()) return;
    try {
      await post('/api/saved-views', {
        name: name.trim(),
        filter: { ...params, ...(state.sort ? { sort: state.sort } : {}) },
        inNavigation: true,
      });
      toast.success(t('View saved – it is in the navigation now'));
      views.reload();
      window.dispatchEvent(new Event('saved-views-changed'));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const target = (): Pick<BulkEditInput, 'ids' | 'filter'> => (allMatching ? { filter: params } : { ids: [...selected] });
  const targetCount = allMatching ? (count ?? selected.size) : selected.size;
  const runBulk = async (input: Omit<BulkEditInput, 'ids' | 'filter'>, label: string) => {
    setBusy(true);
    try {
      const res = await post<BulkEditResult>('/api/documents/bulk', { ...target(), ...input });
      if (res.failed.length)
        toast.error(t('{label}: {n} failed – {error}', { label, n: res.failed.length, error: res.failed[0].error }));
      else toast.success(t('{label}: {n} document(s)', { label, n: formatNumber(res.ok) }));
      setSelected(new Set());
      setAllMatching(false);
      meta.reload();
      await load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const allOnScreen = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggleAll = () => setSelected(allOnScreen ? new Set() : new Set(rows.map((r) => r.id)));
  // Shift+click selects or clears the documents from the last one clicked to this one (#1160).
  const anchor = useRef<number | null>(null);
  const toggle = (id: number, range = false) => {
    const next = clickSelect(
      selected,
      rows.map((r) => r.id),
      anchor.current,
      id,
      range,
    );
    anchor.current = next.anchor;
    setAllMatching(false);
    setSelected(next.selected);
  };
  /** Shift+click must not select the text of the page. */
  const keepTextSelection = (e: ReactMouseEvent) => {
    if (e.shiftKey) e.preventDefault();
  };

  const activeFilters = Object.keys(params).filter((k) => k !== 'sort' && k !== 'q').length;
  const admin = session?.user?.role === 'admin';
  // Storage paths of the folder view (built-in archive, #1122); without any, the dialog says where they are added.
  const builtin = Boolean(archive?.capabilities.libraries);
  const storagePaths = useAsync(
    (signal) => (builtin ? get<StoragePathInfo[]>('/api/storage-paths', signal) : Promise.resolve([] as StoragePathInfo[])),
    [builtin],
  );
  /** Libraries of the selected documents, null when not all of them are on screen. */
  const selectedLibraries = (): number[] | null => {
    if (allMatching) return null;
    const picked = rows.filter((r) => selected.has(r.id));
    if (picked.length !== selected.size || picked.some((r) => r.library_id == null)) return null;
    return [...new Set(picked.map((r) => r.library_id!))];
  };

  return (
    <Page wide>
      <PageHeader
        title={t('Documents')}
        description={
          count === null
            ? t('Your archive')
            : activeFilters || state.q
              ? count === 1
                ? t('{n} document match', { n: formatNumber(count) })
                : t('{n} documents match', { n: formatNumber(count) })
              : count === 1
                ? t('{n} document', { n: formatNumber(count) })
                : t('{n} documents', { n: formatNumber(count) })
        }
        actions={
          <>
            <LinkButton href="/inbox" icon={<FileUp className="size-4" />}>
              {t('Upload')}
            </LinkButton>
            <Button
              variant="ghost"
              icon={<Bookmark className="size-4" />}
              onClick={saveView}
              disabled={!activeFilters && !state.q}
            >
              {t('Save view')}
            </Button>
          </>
        }
      />
      {views.data && views.data.length > 0 && (
        <div className="-mt-2 mb-4 flex flex-wrap gap-2">
          {views.data.map((v) => (
            <button
              key={v.id}
              type="button"
              className="rounded-full border border-border px-3 py-1 text-sm text-muted transition hover:border-accent hover:text-fg"
              onClick={() => navigate(`/documents${searchFromState(v.filter)}`)}
            >
              {v.name}
            </button>
          ))}
        </div>
      )}
      <div className={cn(!filtersOnTop && 'lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:gap-8')}>
        {!filtersOnTop && (
          <aside className="hidden lg:block">
            {/* Bold & high contrast (#1116): the filters as a panel of their own. */}
            <div className="sticky top-6 max-h-[calc(100vh-3rem)] overflow-y-auto pr-1 contrast:rounded-2xl contrast:border contrast:border-border contrast:bg-surface-2 contrast:p-4 contrast:pr-3">
              <Filters state={state} set={set} facets={facets} meta={meta} />
            </div>
          </aside>
        )}
        <div className="min-w-0">
          <div
            data-pinned={stickyBar || undefined}
            className={cn(
              stickyBar &&
                'lg:sticky lg:top-0 lg:z-30 lg:-mx-2 lg:border-b lg:border-border lg:bg-sheet/95 lg:px-2 lg:pt-3 lg:backdrop-blur contrast:lg:bg-sheet',
            )}
          >
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <DocumentSearchBox
                value={text}
                onChange={setText}
                meta={meta}
                interpretation={interpretation}
                libraries={Boolean(archive?.capabilities.libraries)}
              />
              <Button className="lg:hidden" icon={<Filter className="size-4" />} onClick={() => setFiltersOpen(true)}>
                {t('Filters')}
                {activeFilters ? ` (${activeFilters})` : ''}
              </Button>
              <Select
                aria-label={t('Sort')}
                value={state.sort ?? (searchWords ? 'relevance' : '-created')}
                onChange={(e) => set({ sort: e.target.value as ListState['sort'] })}
                className="w-auto"
              >
                {SORT_OPTIONS.filter((o) => o.value !== 'relevance' || searchWords).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
              <div className="hidden rounded-xl border border-border p-0.5 lg:flex">
                <IconButton
                  label={t('Filters on the left')}
                  aria-pressed={!filtersOnTop}
                  onClick={() => setFilterPlace('side')}
                  className={cn(!filtersOnTop && 'bg-surface-2')}
                >
                  <PanelLeft className="size-4" />
                </IconButton>
                <IconButton
                  label={t('Filters on top')}
                  aria-pressed={filtersOnTop}
                  onClick={() => setFilterPlace('top')}
                  className={cn(filtersOnTop && 'bg-surface-2')}
                >
                  <PanelTop className="size-4" />
                </IconButton>
                {filtersOnTop && (
                  <IconButton
                    label={filtersPinned ? t('Let the filters scroll with the list') : t('Keep the filters on top while scrolling')}
                    aria-pressed={filtersPinned}
                    onClick={() => setFiltersPinned(!filtersPinned)}
                    className={cn(filtersPinned && 'bg-surface-2')}
                  >
                    {filtersPinned ? <Pin className="size-4" /> : <PinOff className="size-4" />}
                  </IconButton>
                )}
              </div>
              {view === 'grid' && (
                <div className="flex rounded-xl border border-border p-0.5" role="group" aria-label={t('Tile size')}>
                  {(['s', 'm', 'l'] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      aria-pressed={tileSize === size}
                      aria-label={{ s: t('Small tiles'), m: t('Medium tiles'), l: t('Large tiles') }[size]}
                      title={{ s: t('Small tiles'), m: t('Medium tiles'), l: t('Large tiles') }[size]}
                      onClick={() => setTileSize(size)}
                      className={cn(
                        'h-8 min-w-8 rounded-lg px-2 text-xs font-semibold text-muted uppercase transition hover:text-fg contrast:text-accent-text contrast:aria-pressed:bg-accent contrast:aria-pressed:text-on-accent',
                        tileSize === size && 'bg-surface-2 text-fg',
                      )}
                    >
                      {size}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex rounded-xl border border-border p-0.5">
                <IconButton
                  label={t('Table')}
                  aria-pressed={view === 'table'}
                  onClick={() => chooseView('table')}
                  className={cn(view === 'table' && 'bg-surface-2')}
                >
                  <List className="size-4" />
                </IconButton>
                <IconButton
                  label={t('Grid')}
                  aria-pressed={view === 'grid'}
                  onClick={() => chooseView('grid')}
                  className={cn(view === 'grid' && 'bg-surface-2')}
                >
                  <LayoutGrid className="size-4" />
                </IconButton>
              </div>
            </div>
            {filtersOnTop && <FilterBar state={state} set={set} facets={facets} meta={meta} />}
            {activeFilters > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
                {/* First, so it is clear which library the list shows. */}
                <FilterChips
                  label={t('Library')}
                  joiner={t('or')}
                  items={idSet(state.library).map((lib) => ({
                    key: `l${lib}`,
                    content: (
                      <>
                        <LibraryIcon className="size-3" /> {libraryName(lib)}
                      </>
                    ),
                    onRemove: () => set({ library: toggleId(state.library, lib) }),
                  }))}
                />
                <FilterChips
                  label={t('Tags')}
                  joiner={tagKey === 'tagsAll' ? t('and') : t('or')}
                  items={idSet(state[tagKey]).map((tag) => ({
                    key: `t${tag}`,
                    content: (
                      <>
                        <TagDot name={meta.tagName(tag)} color={meta.tagColor(tag)} /> {meta.tagName(tag)}
                      </>
                    ),
                    onRemove: () => set({ [tagKey]: toggleId(state[tagKey], tag) }),
                  }))}
                />
                {/* Excluded tags: documents without any of them – all of them are left out. */}
                <FilterChips
                  label={t('Excluded')}
                  tone="danger"
                  joiner={t('and')}
                  items={idSet(state.tagsNone).map((tag) => ({
                    key: `n${tag}`,
                    title: t('Excluded: documents without {name}', { name: meta.tagName(tag) }),
                    content: (
                      <>
                        <TagDot name={meta.tagName(tag)} color={meta.tagColor(tag)} /> <span className="line-through">{meta.tagName(tag)}</span>
                      </>
                    ),
                    onRemove: () => set({ tagsNone: toggleId(state.tagsNone, tag) }),
                  }))}
                />
                {state.correspondent === 'none' ? (
                  <FilterChips
                    label={t('Correspondent')}
                    joiner={t('or')}
                    items={[{ key: 'c-none', content: t('Without correspondent'), onRemove: () => set({ correspondent: undefined }) }]}
                  />
                ) : (
                  <FilterChips
                    label={t('Correspondent')}
                    joiner={t('or')}
                    items={idSet(state.correspondent).map((c) => ({
                      key: `c${c}`,
                      content: meta.correspondentName(c),
                      onRemove: () => set({ correspondent: toggleId(state.correspondent, c) }),
                    }))}
                  />
                )}
                <FilterChips
                  label={t('Document type')}
                  joiner={t('or')}
                  items={idSet(state.documentType === 'none' ? undefined : state.documentType).map((d) => ({
                    key: `d${d}`,
                    content: meta.documentTypeName(d),
                    onRemove: () => set({ documentType: toggleId(state.documentType, d) }),
                  }))}
                />
                <FilterChips
                  label={t('Date')}
                  joiner=""
                  items={
                    state.createdFrom || state.createdTo
                      ? [
                          {
                            key: 'date',
                            content: `${state.createdFrom ? formatDate(state.createdFrom) : '…'} – ${state.createdTo ? formatDate(state.createdTo) : '…'}`,
                            onRemove: () => set({ createdFrom: undefined, createdTo: undefined }),
                          },
                        ]
                      : []
                  }
                />
                <button
                  type="button"
                  className="text-xs text-muted hover:text-fg hover:underline"
                  onClick={() => navigate(`/documents${searchFromState({ view: state.view })}`, { replace: true })}
                >
                  {t('Clear all')}
                </button>
              </div>
            )}
          </div>
          {stale && (
            <Alert
              tone="info"
              className="mb-3"
              action={
                <Button size="sm" icon={<RefreshCw className="size-3.5" />} onClick={() => void load()}>
                  {t('Refresh')}
                </Button>
              }
            >
              {t('Documents were added or changed.')}
            </Alert>
          )}
          {error && <Alert tone="danger">{error}</Alert>}

          {!error && !loading && rows.length === 0 ? (
            <EmptyState
              icon={<Search className="size-6" />}
              title={activeFilters || state.q ? t('No documents match') : t('No documents yet')}
            >
              {activeFilters || state.q
                ? t('Try fewer filters or another search.')
                : t('Upload your first documents in the inbox.')}
            </EmptyState>
          ) : view === 'grid' ? (
            <div className={cn('grid', TILE_GRID[tileSize])}>
              {rows.map((d) => {
                const correspondent = meta.correspondentName(d.correspondent);
                return (
                  <article
                    key={d.id}
                    aria-labelledby={`tile-${d.id}`}
                    className={cn(
                      'group relative flex flex-col overflow-hidden rounded-2xl border bg-surface shadow-card transition hover:shadow-pop',
                      // A selected document stands out before a bulk action (#1116).
                      selected.has(d.id) ? 'border-accent ring-2 ring-accent/45' : 'border-border',
                    )}
                  >
                    <button
                      type="button"
                      className="absolute top-2 left-2 z-20 rounded bg-surface/90 p-0.5"
                      aria-label={t('Select')}
                      title={t('Select (Shift+click: all from the last one)')}
                      onMouseDown={keepTextSelection}
                      onClick={(e) => toggle(d.id, e.shiftKey)}
                    >
                      {selected.has(d.id) ? (
                        <CheckSquare className="size-4 text-accent" />
                      ) : (
                        <Square className="size-4 text-muted" />
                      )}
                    </button>
                    <TileThumb doc={d} size={tileSize} canTurn={Boolean(archive?.capabilities.libraries)} />
                    {/*
                     * As the cards of Paperless-ngx (#1120): "Correspondent: Title", the tags under it,
                     * then type and date. The title is the link to the document and covers the whole
                     * card; correspondent, tags, type and actions lie above it.
                     */}
                    <div className={cn('space-y-2', tileSize === 's' ? 'p-2' : 'px-3 pt-2.5 pb-3')}>
                      <p className={cn('text-fg hyphens-auto [overflow-wrap:anywhere]', TILE_TEXT[tileSize])}>
                        {correspondent && (
                          <>
                            {/* Inline, so that "Correspondent: Title" flows like text (a <button> wraps as a box). */}
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={() => filterBy.correspondent(d.correspondent!)}
                              onKeyDown={(e) => {
                                if (e.key !== 'Enter' && e.key !== ' ') return;
                                e.preventDefault();
                                filterBy.correspondent(d.correspondent!);
                              }}
                              title={t('Filter by {name}', { name: correspondent })}
                              aria-label={t('Filter by {name}', { name: correspondent })}
                              className="relative z-10 cursor-pointer rounded font-semibold text-accent-text hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
                            >
                              {correspondent}
                            </span>
                            <span className="text-muted">: </span>
                          </>
                        )}
                        <Link
                          id={`tile-${d.id}`}
                          href={`/documents/${d.id}`}
                          title={correspondent ? `${correspondent}: ${d.title}` : d.title}
                          className="after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-accent"
                        >
                          {d.title}
                        </Link>
                      </p>
                      {tileSize !== 's' && (
                        <TagChips ids={d.tags} name={meta.tagName} color={meta.tagColor} onPick={filterBy.tag} max={tileSize === 'l' ? 8 : 4} />
                      )}
                      {/* L: where a search matched, and more about the document (#1128). */}
                      {tileSize === 'l' && d.snippet && (
                        <p
                          className="line-clamp-3 text-xs text-muted [&_mark]:rounded [&_mark]:bg-warn/25 [&_mark]:px-0.5 [&_mark]:text-fg"
                          dangerouslySetInnerHTML={{ __html: sanitizeSnippet(d.snippet) }}
                        />
                      )}
                      {tileSize === 'l' && <TileFacts doc={d} meta={meta} />}
                    </div>
                    {tileSize === 's' ? (
                      <div className="mt-auto flex items-center justify-between px-2 pb-2 text-[11px] text-muted">
                        <span>{formatDate(d.created)}</span>
                        {needsAttention(d.status) && (
                          <span className="relative z-10">
                            <StatusIcon status={d.status} />
                          </span>
                        )}
                      </div>
                    ) : (
                      <>
                        <div className="mt-auto space-y-1 border-t border-border px-3 py-2 text-xs text-muted [&_svg]:size-3.5 [&_svg]:shrink-0">
                          {d.document_type != null && meta.documentTypeName(d.document_type) && (
                            <div className="flex items-center gap-2">
                              <FileText />
                              <button
                                type="button"
                                onClick={() => filterBy.documentType(d.document_type!)}
                                title={t('Filter by {name}', { name: meta.documentTypeName(d.document_type)! })}
                                className="relative z-10 truncate text-left hover:text-fg hover:underline"
                              >
                                {meta.documentTypeName(d.document_type)}
                              </button>
                            </div>
                          )}
                          <div className="flex items-center gap-2">
                            <CalendarDays />
                            <span className="flex-1">{formatDate(d.created)}</span>
                            {needsAttention(d.status) && (
                              <span className="relative z-10">
                                <StatusIcon status={d.status} />
                              </span>
                            )}
                          </div>
                        </div>
                        {/* The actions stay in L, the size to work with documents; S and M show them over the thumbnail. */}
                        {tileSize === 'l' && <TileActions id={d.id} />}
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="overflow-x-auto rounded-2xl border border-border bg-surface shadow-card">
              <table className="w-full text-sm">
                <thead className="border-b border-border text-left text-xs text-muted contrast:bg-surface-3 contrast:text-fg">
                  <tr>
                    <th className="w-10 px-3 py-2.5">
                      <button type="button" aria-label={allOnScreen ? t('Select none') : t('Select all')} onClick={toggleAll}>
                        {allOnScreen ? <CheckSquare className="size-4 text-accent" /> : <Square className="size-4" />}
                      </button>
                    </th>
                    <th className="px-2 py-2.5 font-medium">{t('Title')}</th>
                    <th className="hidden px-2 py-2.5 font-medium md:table-cell">{t('Correspondent')}</th>
                    <th className="hidden px-2 py-2.5 font-medium xl:table-cell">{t('Type')}</th>
                    <th className="hidden px-2 py-2.5 font-medium lg:table-cell">{t('Tags')}</th>
                    <th className="px-2 py-2.5 font-medium whitespace-nowrap">{t('Date')}</th>
                    <th className="w-8 px-3 py-2.5" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {rows.map((d) => (
                    <tr
                      key={d.id}
                      className={cn(
                        'align-top transition hover:bg-surface-2/60',
                        selected.has(d.id) && 'bg-accent-soft shadow-[inset_3px_0_0_var(--accent)] hover:bg-accent-soft',
                      )}
                    >
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          aria-label={t('Select')}
                          title={t('Select (Shift+click: all from the last one)')}
                          onMouseDown={keepTextSelection}
                          onClick={(e) => toggle(d.id, e.shiftKey)}
                        >
                          {selected.has(d.id) ? (
                            <CheckSquare className="size-4 text-accent" />
                          ) : (
                            <Square className="size-4 text-muted" />
                          )}
                        </button>
                      </td>
                      <td className="px-2 py-2">
                        <Link href={`/documents/${d.id}`} className="flex min-w-0 gap-3">
                          <DocumentThumb id={d.id} className="hidden h-12 w-9 shrink-0 rounded border border-border sm:flex" />
                          <span className="min-w-0">
                            <span className="block font-medium text-fg hover:underline">
                              <TitleWithCorrespondent
                                title={d.title}
                                correspondent={meta.correspondentName(d.correspondent)}
                                prefixClassName="md:hidden"
                              />
                            </span>
                            {d.snippet ? (
                              <span
                                className="mt-0.5 line-clamp-2 block text-xs text-muted [&_mark]:rounded [&_mark]:bg-warn/25 [&_mark]:px-0.5 [&_mark]:text-fg"
                                dangerouslySetInnerHTML={{ __html: sanitizeSnippet(d.snippet) }}
                              />
                            ) : (
                              <span className="block text-xs text-faint">
                                #{d.id}
                                {d.page_count
                                  ? ` · ${d.page_count === 1 ? t('{n} page', { n: d.page_count }) : t('{n} pages', { n: d.page_count })}`
                                  : ''}
                              </span>
                            )}
                          </span>
                        </Link>
                      </td>
                      <td className="hidden px-2 py-2.5 md:table-cell">
                        {d.correspondent != null && meta.correspondentName(d.correspondent) ? (
                          <button
                            type="button"
                            onClick={() => filterBy.correspondent(d.correspondent!)}
                            title={t('Filter by {name}', { name: meta.correspondentName(d.correspondent)! })}
                            className="text-left font-medium text-accent-text hover:underline"
                          >
                            {meta.correspondentName(d.correspondent)}
                          </button>
                        ) : (
                          <span className="text-faint">-</span>
                        )}
                      </td>
                      <td className="hidden px-2 py-2.5 text-muted xl:table-cell">
                        {d.document_type != null && meta.documentTypeName(d.document_type) ? (
                          <button
                            type="button"
                            onClick={() => filterBy.documentType(d.document_type!)}
                            title={t('Filter by {name}', { name: meta.documentTypeName(d.document_type)! })}
                            className="text-left hover:text-fg hover:underline"
                          >
                            {meta.documentTypeName(d.document_type)}
                          </button>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="hidden px-2 py-2.5 lg:table-cell">
                        <TagChips ids={d.tags} name={meta.tagName} color={meta.tagColor} onPick={filterBy.tag} max={3} />
                      </td>
                      <td className="px-2 py-2.5 whitespace-nowrap text-muted">{formatDate(d.created)}</td>
                      <td className="px-3 py-2.5">
                        <StatusIcon status={d.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {loading && <Skeleton className="mt-3 h-24 rounded-2xl" />}
          <div ref={sentinel} className="h-8" />
        </div>
      </div>

      {/* Bulk bar */}
      <div
        className={cn(
          'pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-4 pb-5 transition duration-300 lg:pl-[var(--sidebar-w,252px)]',
          selected.size ? 'translate-y-0 opacity-100' : 'invisible translate-y-4 opacity-0',
        )}
        aria-hidden={!selected.size}
      >
        <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-3xl border border-border bg-surface/95 px-4 py-2 shadow-pop backdrop-blur-xl">
          <span className="text-sm font-medium">{t('{n} selected', { n: formatNumber(targetCount) })}</span>
          {allOnScreen && !allMatching && count !== null && count > rows.length && (
            <button type="button" className="text-xs text-accent-text hover:underline" onClick={() => setAllMatching(true)}>
              {t('Select all {n}', { n: formatNumber(count) })}
            </button>
          )}
          <span className="mx-1 h-5 w-px bg-border" />
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setBulk('addTags')}>
            {t('Add tags')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setBulk('removeTags')}>
            {t('Remove tags')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setBulk('correspondent')}>
            {t('Correspondent')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setBulk('documentType')}>
            {t('Type')}
          </Button>
          {builtin && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPathModal(true)}>
              {t('Storage path')}
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<Sparkles className="size-3.5" />}
            disabled={busy}
            onClick={() => runBulk({ action: 'analyze' }, t('Queued for analysis'))}
          >
            {t('Analyse')}
          </Button>
          {!allMatching && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Play className="size-3.5" />}
              disabled={busy}
              onClick={() => setRunWorkflow(true)}
            >
              {t('Workflow…')}
            </Button>
          )}
          {admin && (
            <Button
              size="sm"
              variant="ghost"
              icon={<ScanText className="size-3.5" />}
              disabled={busy}
              onClick={() => runBulk({ action: 'ocr' }, t('Queued for OCR'))}
            >
              OCR
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<Download className="size-3.5" />}
            disabled={busy}
            onClick={() => setDownload(true)}
          >
            {t('Download')}
          </Button>
          {archive?.capabilities.libraries && !allMatching && selected.size >= 2 && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Combine className="size-3.5" />}
              disabled={busy}
              onClick={() => setMerge(true)}
            >
              {t('Merge')}
            </Button>
          )}
          <Button
            size="sm"
            variant="destructive"
            icon={<Trash2 className="size-3.5" />}
            disabled={busy}
            onClick={async () => {
              const trash = archive?.capabilities.trash;
              if (
                !(await confirm({
                  title: t('Delete {n} document(s)?', { n: formatNumber(targetCount) }),
                  message:
                    trash === 'native'
                      ? t('They go to the trash and can be restored there.')
                      : trash === 'external'
                        ? t('They go to the trash of {archive} and can be restored there (menu: Trash).', {
                            archive: archive?.label ?? t('the archive'),
                          })
                        : t('They are deleted in {archive}.', { archive: archive?.label ?? t('the archive') }),
                  confirmLabel: t('Delete'),
                  danger: true,
                }))
              )
                return;
              await runBulk({ action: 'delete' }, t('Deleted'));
            }}
          >
            {t('Delete')}
          </Button>
          <IconButton label={t('Clear selection')} onClick={() => setSelected(new Set())}>
            <X className="size-4" />
          </IconButton>
        </div>
      </div>

      {runWorkflow && <RunWorkflowModal documentIds={[...selected]} onClose={() => setRunWorkflow(false)} />}
      {merge && (
        <MergeModal
          ids={rows.filter((r) => selected.has(r.id)).map((r) => r.id)}
          onClose={() => setMerge(false)}
          onDone={(newId) => {
            setMerge(false);
            setSelected(new Set());
            navigate(`/documents/${newId}`);
          }}
        />
      )}
      {download && (
        <DownloadModal
          count={targetCount}
          query={allMatching ? params : { ids: [...selected].join(',') }}
          onClose={() => setDownload(false)}
        />
      )}
      {bulk && (
        <BulkEditModal
          kind={bulk}
          meta={meta}
          onClose={() => setBulk(null)}
          onApply={(edit) => {
            setBulk(null);
            void runBulk({ action: 'edit', edit }, t('Changed'));
          }}
        />
      )}
      {pathModal && (
        <StoragePathModal
          paths={storagePaths.data ?? []}
          libraryIds={selectedLibraries()}
          admin={admin}
          onClose={() => setPathModal(false)}
          onApply={(edit) => {
            setPathModal(false);
            void runBulk({ action: 'edit', edit }, t('Changed'));
          }}
        />
      )}
      <SlideOver open={filtersOpen} onClose={() => setFiltersOpen(false)} title={t('Filters')}>
        <Filters state={state} set={set} facets={facets} meta={meta} />
      </SlideOver>
    </Page>
  );
}

/** Snippets come with <mark> highlights from the server; everything else is escaped. */
function sanitizeSnippet(html: string): string {
  const escaped = html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return escaped.replace(/&lt;mark&gt;/g, '<mark>').replace(/&lt;\/mark&gt;/g, '</mark>');
}

/** Small async loader with a reload function. */
function useMemoAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    fn().then(
      (d) => alive && setData(d),
      () => alive && setData(undefined),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);
  return { data, reload: () => setNonce((n) => n + 1) };
}
