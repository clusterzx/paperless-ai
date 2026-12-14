/**
 * Building blocks of the document pages: thumbnails, tag chips, status, filter ↔ URL helpers.
 */
import { useState, type ReactNode } from 'react';
import { CheckCircle2, CircleAlert, CircleDashed, FileText, MinusCircle } from 'lucide-react';
import type { DocumentFilterParams, DocumentRow, DocumentSortKey, DocumentStatus } from '@shared/api';
import { Badge } from './ui';
import { cn } from '../lib/format';
import { useSession } from '../lib/session';
import { t } from '../lib/i18n';
import { tagColor, textOn } from '../lib/tagColor';

/** The archive mode and capabilities (null while not configured). */
export function useArchive() {
  const { session } = useSession();
  return session?.archive ?? null;
}

/**
 * Bold & high contrast, dark (#1116): the white pages of the thumbnails inverted, as Paperless-ngx
 * does in its dark mode, instead of glaring on the dark page; the hue turned back, so colours (logos,
 * stamps) keep their tone.
 */
export const INVERT_THUMB = 'contrast:dark:invert contrast:dark:hue-rotate-180';

export function DocumentThumb({ id, className, alt = '' }: { id: number; className?: string; alt?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={cn('flex items-center justify-center overflow-hidden bg-surface-2', className)}>
      {failed ? (
        <FileText className="size-6 text-faint" />
      ) : (
        <img
          src={`/api/documents/${id}/thumb`}
          alt={alt}
          loading="lazy"
          className={cn('h-full w-full object-cover object-top', INVERT_THUMB)}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

/** A tag in its colour (#1116), with black or white text, whichever reads better. */
export function TagChip({ name, color, className }: { name: string; color?: string | null; className?: string }) {
  const background = tagColor(name, color);
  return (
    <span
      className={cn(
        'inline-flex max-w-full items-center truncate rounded-full px-2 py-0.5 text-[11.5px] leading-[1.35] font-medium shadow-[inset_0_0_0_1px_rgb(0_0_0/0.08)]',
        className,
      )}
      style={{ background, color: textOn(background) }}
    >
      {name}
    </span>
  );
}

/** The small dot of a tag's colour, e.g. in filter lists. */
export function TagDot({ name, color }: { name: string; color?: string | null }) {
  return <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: tagColor(name, color) }} />;
}

export function TagChips({
  ids,
  name,
  color,
  onPick,
  max = 4,
  className,
}: {
  ids: number[];
  name: (id: number) => string;
  /** The colour of a tag as stored (none: one picked by its name). */
  color?: (id: number) => string | null | undefined;
  /** A click on a tag filters by it (#1120). */
  onPick?: (id: number) => void;
  max?: number;
  className?: string;
}) {
  if (!ids.length) return null;
  const shown = ids.slice(0, max);
  return (
    <div className={cn('flex flex-wrap gap-1', className)}>
      {shown.map((tag) =>
        onPick ? (
          <button
            key={tag}
            type="button"
            onClick={() => onPick(tag)}
            title={t('Filter by {name}', { name: name(tag) })}
            aria-label={t('Filter by {name}', { name: name(tag) })}
            className="relative z-10 max-w-full rounded-full transition hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none"
          >
            <TagChip name={name(tag)} color={color?.(tag)} />
          </button>
        ) : (
          <TagChip key={tag} name={name(tag)} color={color?.(tag)} />
        ),
      )}
      {ids.length > max && <Badge title={ids.slice(max).map(name).join(', ')}>+{ids.length - max}</Badge>}
    </div>
  );
}

const STATUS: Record<DocumentStatus, { label: string; icon: ReactNode; className: string }> = {
  processed: { label: t('Analysed by the AI'), icon: <CheckCircle2 className="size-4" />, className: 'text-success' },
  failed: { label: t('Analysis failed'), icon: <CircleAlert className="size-4" />, className: 'text-danger' },
  skipped: { label: t('Skipped'), icon: <MinusCircle className="size-4" />, className: 'text-muted' },
};

export function StatusIcon({ status }: { status: DocumentRow['status'] }) {
  const s = status
    ? STATUS[status]
    : { label: t('Not analysed yet'), icon: <CircleDashed className="size-4" />, className: 'text-faint' };
  return (
    <span title={s.label} aria-label={s.label} className={s.className}>
      {s.icon}
    </span>
  );
}

export interface ListState extends DocumentFilterParams {
  sort?: DocumentSortKey;
  view?: 'table' | 'grid';
}

const KEYS: (keyof ListState)[] = [
  'q',
  'tags',
  'tagsAll',
  'tagsNone',
  'correspondent',
  'documentType',
  'storagePath',
  'library',
  'createdFrom',
  'createdTo',
  'addedFrom',
  'addedTo',
  'cf',
  'sort',
  'view',
];

export function stateFromSearch(search: string): ListState {
  const p = new URLSearchParams(search);
  const out: ListState = {};
  for (const k of KEYS) {
    const v = p.get(k);
    if (v) (out as Record<string, string>)[k] = v;
  }
  return out;
}

export function searchFromState(s: ListState): string {
  const p = new URLSearchParams();
  for (const k of KEYS) {
    const v = s[k];
    if (v) p.set(k, String(v));
  }
  const str = p.toString();
  return str ? `?${str}` : '';
}

/** Filter parameters of the API (without the UI-only keys). */
export function apiParams(s: ListState): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of KEYS) {
    if (k === 'view') continue;
    const v = s[k];
    if (v) out[k] = String(v);
  }
  return out;
}

export function idSet(v: string | undefined): number[] {
  return v ? v.split(',').filter(Boolean).map(Number) : [];
}

export function toggleId(v: string | undefined, id: number): string | undefined {
  const ids = new Set(idSet(v));
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  return ids.size ? [...ids].join(',') : undefined;
}

export const SORT_OPTIONS: { value: DocumentSortKey; label: string }[] = [
  { value: '-created', label: t('Date (newest)') },
  { value: 'created', label: t('Date (oldest)') },
  { value: '-added', label: t('Added (newest)') },
  { value: 'added', label: t('Added (oldest)') },
  { value: 'title', label: t('Title (A–Z)') },
  { value: '-title', label: t('Title (Z–A)') },
  { value: '-modified', label: t('Last changed') },
  { value: 'relevance', label: t('Relevance (search)') },
];
