/**
 * Requests from outside the processing queue wait while it is busy (one model on the GPU at a time);
 * requests of the queue itself never wait.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { insideQueue, queueBusy, setQueueBusy, waitForQueue } from '../../src/server/ai/gate.js';

afterEach(() => setQueueBusy(false));

describe('waiting for the processing queue', () => {
  it('lets requests through at once when the queue is idle', async () => {
    const started = Date.now();
    await waitForQueue('test', 5_000);
    expect(Date.now() - started).toBeLessThan(100);
  });

  it('holds requests back until the queue is done', async () => {
    setQueueBusy(true);
    expect(queueBusy()).toBe(true);
    let released = false;
    const waiting = waitForQueue('chat', 5_000).then(() => (released = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(released).toBe(false);
    setQueueBusy(false);
    await waiting;
    expect(released).toBe(true);
  });

  it('never holds back the requests of the queue itself', async () => {
    setQueueBusy(true);
    const started = Date.now();
    await insideQueue(() => waitForQueue('analysis', 5_000));
    expect(Date.now() - started).toBeLessThan(100);
  });

  it('gives up waiting after the longest wait, and on abort', async () => {
    setQueueBusy(true);
    const started = Date.now();
    await waitForQueue('chat', 120);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    const abort = new AbortController();
    const waiting = waitForQueue('chat', 5_000, abort.signal);
    abort.abort(new Error('closed'));
    await expect(waiting).rejects.toThrow('closed');
  });
});
