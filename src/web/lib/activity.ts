/**
 * What Paperless-AI is doing right now, for the face of the logo (StatusLogo):
 * - actions of this browser tab, like an answer in the chat or an analysis: startActivity(), during()
 * - uploads of this tab
 * - the processing on the server
 *
 * Without React and the browser, for the tests; the hook is in StatusLogo.tsx.
 */
import type { ProcessingStatus, UploadResult } from '../../shared/api.js';

export type Face = 'search' | 'think' | 'answer' | 'error' | 'pause';

export interface Activity {
  face: Face;
  label: string;
}

/** How long the face of a failed action stays. */
export const FAILED_MS = 6000;

let actions: { id: number; activity: Activity }[] = [];
let lastId = 0;
const listeners = new Set<() => void>();

function set(next: typeof actions): void {
  actions = next;
  for (const l of listeners) l();
}

/** The action started last. */
export const currentAction = (): Activity | null => actions.at(-1)?.activity ?? null;

export interface RunningActivity {
  /** Another phase of the same action, e.g. from thinking to answering. */
  change: (face: Face, label: string) => void;
  end: () => void;
  /** Shows the error for a moment. */
  fail: (label: string) => void;
}

/** An action begins. Whoever starts it also ends it: end() or fail(). */
export function startActivity(face: Face, label: string): RunningActivity {
  const id = ++lastId;
  let over = false;
  const end = () => set(actions.filter((a) => a.id !== id));
  const show = (activity: Activity) => set(actions.map((a) => (a.id === id ? { id, activity } : a)));
  set([...actions, { id, activity: { face, label } }]);
  return {
    change: (nextFace, nextLabel) => {
      const now = actions.find((a) => a.id === id)?.activity;
      // An answer calls this for every word.
      if (over || !now || (now.face === nextFace && now.label === nextLabel)) return;
      show({ face: nextFace, label: nextLabel });
    },
    end: () => {
      if (over) return;
      over = true;
      end();
    },
    fail: (failed) => {
      if (over) return;
      over = true;
      show({ face: 'error', label: failed });
      setTimeout(end, FAILED_MS);
    },
  };
}

/** Shows an action while its request runs. */
export async function during<T>(face: Face, label: string, work: Promise<T>): Promise<T> {
  const activity = startActivity(face, label);
  try {
    const result = await work;
    activity.end();
    return result;
  } catch (err) {
    activity.fail(err instanceof Error ? err.message : String(err));
    throw err;
  }
}

/** The parts of an UploadItem (uploads.ts) that count here. */
export interface UploadState {
  state: 'queued' | 'sending' | 'processing' | 'done' | 'error';
  result?: Pick<UploadResult, 'status'>;
}

const uploadFailed = (u: UploadState) => u.state === 'error' || u.result?.status === 'failed';

/** What the server and the uploads are doing, null: nothing. */
export function backgroundActivity(
  status: ProcessingStatus | null,
  uploads: UploadState[],
  t: (text: string, values?: Record<string, string | number>) => string,
): Activity | null {
  const sending = uploads.filter((u) => u.state !== 'done' && u.state !== 'error').length;
  if (sending)
    return {
      face: 'think',
      label: sending > 1 ? t('Uploading {n} files', { n: sending }) : t('Uploading {n} file', { n: sending }),
    };
  if (status && !status.paused) {
    const n = status.current.length;
    if (n)
      return {
        face: 'think',
        label:
          status.rounds?.phase === 'ocr'
            ? t('Reading documents')
            : n > 1
              ? t('Analysing {n} documents', { n })
              : t('Analysing {n} document', { n }),
      };
    // Continues by itself: a rate limit is a break, a service that does not answer is a problem.
    if (status.rateLimitedUntil !== null) {
      if (status.pauseReason === 'archive_unavailable') return { face: 'error', label: t('Waiting for Paperless-ngx') };
      if (status.pauseReason === 'ocr_unavailable') return { face: 'error', label: t('Waiting for the OCR model') };
      return {
        face: status.pauseReason === 'ai_unavailable' ? 'error' : 'pause',
        label: t('Waiting for the AI provider'),
      };
    }
    if (status.scanning) return { face: 'search', label: t('Scanning the archive…') };
  }
  const failed = uploads.filter(uploadFailed).length;
  if (failed) return { face: 'error', label: t('{n} failed', { n: failed }) };
  if (status?.paused) return { face: 'pause', label: t('Processing paused') };
  return null;
}

/** For useSyncExternalStore. */
export function onActions(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
