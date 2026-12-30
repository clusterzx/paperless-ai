/** What the face of the logo shows: actions of the tab, uploads, the processing on the server. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessingStatus } from '../../src/shared/api.js';
import {
  backgroundActivity,
  currentAction,
  during,
  FAILED_MS,
  startActivity,
  type UploadState,
} from '../../src/web/lib/activity.js';

const status = (patch: Partial<ProcessingStatus> = {}): ProcessingStatus => ({
  running: false,
  paused: false,
  automatic: true,
  scanning: false,
  current: [],
  queued: 0,
  lastScanAt: null,
  nextScanAt: null,
  lastError: null,
  rateLimitedUntil: null,
  pauseReason: null,
  lastProcessed: null,
  processedToday: 0,
  counts: { processed: 0, failed: 0, skipped: 0 },
  rounds: null,
  ...patch,
});
const job = { documentId: 1 } as unknown as ProcessingStatus['current'][number];
const face = (s: ProcessingStatus | null, uploads: UploadState[] = []) =>
  backgroundActivity(s, uploads, (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])));

describe('face of the processing and the uploads', () => {
  it('shows nothing when nothing runs', () => {
    expect(face(null)).toBeNull();
    expect(face(status({ counts: { processed: 5, failed: 2, skipped: 0 }, lastError: 'Document 3: broken' }))).toBeNull();
    expect(face(status(), [{ state: 'done', result: { status: 'stored' } }])).toBeNull();
  });

  it('thinks while documents are analysed or read, and searches while the archive is scanned', () => {
    expect(face(status({ current: [job, job], scanning: true }))).toEqual({
      face: 'think',
      label: 'Analysing 2 documents',
    });
    const rounds = { phase: 'ocr', waitingForOcr: 3, waitingForAnalysis: 0 } as const;
    expect(face(status({ current: [job], rounds }))?.label).toBe('Reading documents');
    expect(face(status({ scanning: true }))?.face).toBe('search');
  });

  it('takes a break when paused or rate-limited, and shows an error when a service does not answer', () => {
    const waiting = (pauseReason: ProcessingStatus['pauseReason']) => face(status({ rateLimitedUntil: 1, pauseReason }))?.face;
    expect(face(status({ paused: true, current: [job] }))).toMatchObject({ face: 'pause', label: 'Processing paused' });
    expect(waiting('rate_limit')).toBe('pause');
    expect(waiting('ai_unavailable')).toBe('error');
    expect(waiting('archive_unavailable')).toBe('error');
    expect(waiting('ocr_unavailable')).toBe('error');
    // Documents still being worked on count first.
    expect(face(status({ rateLimitedUntil: 1, pauseReason: 'ai_unavailable', current: [job] }))?.face).toBe('think');
  });

  it('shows uploads first, and those that failed once nothing else runs', () => {
    const failed: UploadState[] = [{ state: 'error' }, { state: 'done', result: { status: 'failed' } }];
    expect(face(status({ paused: true }), [{ state: 'sending' }, { state: 'processing' }, ...failed])).toEqual({
      face: 'think',
      label: 'Uploading 2 files',
    });
    expect(face(status({ current: [job] }), failed)?.face).toBe('think');
    expect(face(status({ paused: true }), failed)).toEqual({ face: 'error', label: '2 failed' });
  });
});

describe('face of an action', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it('follows its phases and goes when it ends', () => {
    const chat = startActivity('think', 'Thinking…');
    expect(currentAction()).toEqual({ face: 'think', label: 'Thinking…' });
    chat.change('answer', 'Answering…');
    const same = currentAction();
    chat.change('answer', 'Answering…');
    expect(currentAction()).toBe(same); // no new state for every word of an answer
    chat.end();
    expect(currentAction()).toBeNull();
    chat.change('think', 'late');
    expect(currentAction()).toBeNull();
  });

  it('shows the action started last, then the one before it', () => {
    const first = startActivity('think', 'first');
    const second = startActivity('search', 'second');
    expect(currentAction()?.label).toBe('second');
    second.end();
    expect(currentAction()?.label).toBe('first');
    first.end();
  });

  it('shows an error for a moment, also when the action is ended after it', () => {
    const action = startActivity('think', 'x');
    action.fail('No connection');
    action.end();
    expect(currentAction()).toEqual({ face: 'error', label: 'No connection' });
    vi.advanceTimersByTime(FAILED_MS);
    expect(currentAction()).toBeNull();
  });

  it('is there while a request runs, and passes on its result or error', async () => {
    const ok = during('search', 'Searching documents…', Promise.resolve(7));
    expect(currentAction()?.face).toBe('search');
    expect(await ok).toBe(7);
    expect(currentAction()).toBeNull();
    await expect(during('think', 'x', Promise.reject(new Error('Too slow')))).rejects.toThrow('Too slow');
    expect(currentAction()).toEqual({ face: 'error', label: 'Too slow' });
  });
});
