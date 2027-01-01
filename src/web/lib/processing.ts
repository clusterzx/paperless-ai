/**
 * The state of the processing on the server, asked for once for the whole app: the sidebar and the
 * face of the logo share it. Asked again every few seconds while something runs, and right after
 * every change made in this tab, because it may have started something.
 */
import { useSyncExternalStore } from 'react';
import type { ProcessingStatus } from '@shared/api';
import { get, onChange } from './api';

const BUSY_MS = 4000;
const IDLE_MS = 15_000;
const AFTER_CHANGE_MS = 400;

let status: ProcessingStatus | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const errorListeners = new Set<(message: string) => void>();

const busy = (s: ProcessingStatus | null) => Boolean(s && (s.running || s.scanning || s.current.length));

function schedule(ms = busy(status) ? BUSY_MS : IDLE_MS): void {
  if (timer) clearTimeout(timer);
  timer = listeners.size ? setTimeout(() => void refresh(), ms) : null;
}

async function refresh(): Promise<void> {
  // Not in tabs in the background.
  if (document.visibilityState === 'visible') {
    const next = await get<ProcessingStatus>('/api/processing/status').catch(() => null);
    if (next) return publishProcessingStatus(next);
  }
  schedule();
}

/** Something may just have started on the server. */
export const checkProcessingSoon = () => schedule(AFTER_CHANGE_MS);

/** A state that a page has asked for itself (the dashboard does so more often). */
export function publishProcessingStatus(next: ProcessingStatus): void {
  if (!listeners.size) return;
  const before = status;
  status = next;
  schedule();
  for (const l of listeners) l();
  // Only an error that is new while the app is open.
  if (before && next.lastError && next.lastError !== before.lastError) for (const l of errorListeners) l(next.lastError);
}

/** Called when a document or a scan fails while the app is open. */
export function onProcessingError(fn: (message: string) => void): () => void {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}

let stopWatching: (() => void) | null = null;

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1) {
    stopWatching = onChange(checkProcessingSoon);
    void refresh();
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size) return;
    // Signed out: the next account starts anew.
    stopWatching?.();
    stopWatching = null;
    if (timer) clearTimeout(timer);
    timer = null;
    status = null;
  };
}

export function useProcessingStatus(): ProcessingStatus | null {
  return useSyncExternalStore(
    subscribe,
    () => status,
    () => status,
  );
}
