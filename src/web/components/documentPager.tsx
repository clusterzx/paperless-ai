/** "3 of 47" with arrows to the previous and next document of the list it was opened from (#1195). */
import { useEffect, useReducer, useRef } from 'react';
import { useLocation } from 'wouter';
import { useHistoryState } from 'wouter/use-browser-location';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { DocumentListResponse } from '@shared/api';
import { IconButton, useConfirmDiscard, useToast } from './ui';
import { errorMessage, get, qs } from '../lib/api';
import { extendOpenedList, LIST_PAGE, openedList, type OpenedList } from '../lib/documentList';
import { formatNumber } from '../lib/format';
import { hasUnsavedChanges } from '../lib/hooks';
import { t } from '../lib/i18n';

/** So many documents before the end of what is known, the next ones are read. */
const AHEAD = 5;

/** Where the arrow keys have a meaning of their own: text, choices, tabs, the pages of a PDF. */
const OWN_KEYS =
  'input, textarea, select, audio, video, [contenteditable], [role="tablist"], [role="radiogroup"], [role="slider"], [role="listbox"], [role="menu"], [role="region"]';

const loadPage = (list: OpenedList) => (cursor: string | null) =>
  get<DocumentListResponse>(
    `/api/documents${qs({ ...list.params, limit: LIST_PAGE, cursor: cursor ?? undefined, count: false })}`,
  );

export function DocumentPager({ id }: { id: number }) {
  const toast = useToast();
  const confirmDiscard = useConfirmDiscard();
  const [, navigate] = useLocation();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const key = (useHistoryState() as { list?: string } | null)?.list;
  const list = openedList(key);
  const index = list ? list.ids.indexOf(id) : -1;
  const shown = useRef(id);
  shown.current = id;

  const nearEnd = Boolean(list?.more && index >= 0 && index >= list.ids.length - AHEAD);
  useEffect(() => {
    if (!nearEnd) return;
    // Without an answer the arrow at the end tries again, and says why it does not work.
    extendOpenedList(openedList(key)!, loadPage(openedList(key)!)).then(redraw, () => undefined);
  }, [nearEnd, key, list?.ids.length]);

  const go = async (step: 1 | -1) => {
    if (!list || index < 0) return;
    let target = list.ids[index + step];
    if (target === undefined && step === 1 && list.more) {
      try {
        target = (await extendOpenedList(list, loadPage(list))).ids[index + 1];
      } catch (err) {
        toast.error(errorMessage(err));
        return;
      }
      redraw();
      if (shown.current !== id) return;
    }
    if (target === undefined) return;
    if (hasUnsavedChanges() && !(await confirmDiscard())) return;
    // In place of this document: "back" leads to the list, not through every document seen.
    navigate(`/documents/${target}`, { replace: true, state: { list: key } });
  };
  const goRef = useRef(go);
  goRef.current = go;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.defaultPrevented || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target instanceof Element && e.target.closest(OWN_KEYS)) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      void goRef.current(e.key === 'ArrowRight' ? 1 : -1);
    };
    if (index < 0) return;
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [index]);

  if (!list || index < 0) return null;
  const first = index === 0;
  const last = index === list.ids.length - 1 && !list.more;
  // aria-disabled, not disabled: a disabled button with the focus swallows the arrow keys.
  const off = 'aria-disabled:cursor-default aria-disabled:opacity-35 aria-disabled:hover:bg-transparent';
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label={t('Documents of the list')}>
      <IconButton
        label={t('Previous document')}
        title={`${t('Previous document')} (←)`}
        aria-disabled={first}
        className={off}
        onClick={() => void go(-1)}
      >
        <ChevronLeft className="size-4" />
      </IconButton>
      <span className="text-sm whitespace-nowrap text-muted tabular-nums" aria-live="polite">
        {t('{n} of {total}', { n: formatNumber(index + 1), total: formatNumber(list.total) })}
      </span>
      <IconButton
        label={t('Next document')}
        title={`${t('Next document')} (→)`}
        aria-disabled={last}
        className={off}
        onClick={() => void go(1)}
      >
        <ChevronRight className="size-4" />
      </IconButton>
    </div>
  );
}
