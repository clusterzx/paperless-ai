/**
 * Keeps other Ollama requests out of the way of the processing queue.
 *
 * A local Ollama server usually has one GPU, which holds one or two models at a time. Every request
 * for another model makes Ollama unload a model and load another one (a minute and more for a
 * 12B model) – and a request in between the documents of a batch costs two such swaps. While the
 * processing queue is busy, requests from outside it (manual analyses, chats, the calendar scan,
 * workflow tests, embeddings) wait until it is done, for at most the time given.
 *
 * Requests made by the queue itself – reading and analysing documents, and the workflows it waits
 * for – run in `insideQueue` and never wait (they would wait for themselves).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { logger } from '../logger.js';

const log = logger.child({ module: 'ai' });
const inQueue = new AsyncLocalStorage<boolean>();

let busy = false;
let waiters: (() => void)[] = [];

/** Run `fn` as part of the processing queue: its Ollama requests do not wait for the queue. */
export function insideQueue<T>(fn: () => T): T {
  return inQueue.run(true, fn);
}

/** The processing queue started or finished a run of documents. */
export function setQueueBusy(value: boolean): void {
  if (busy === value) return;
  busy = value;
  if (!value) {
    const release = waiters;
    waiters = [];
    for (const w of release) w();
  }
}

export function queueBusy(): boolean {
  return busy;
}

/**
 * Wait until the processing queue is done – unless the request belongs to it. Gives up waiting
 * after `maxWaitMs` (the request then runs anyway) or when `signal` aborts.
 */
export async function waitForQueue(what: string, maxWaitMs: number, signal?: AbortSignal): Promise<void> {
  if (!busy || inQueue.getStore()) return;
  signal?.throwIfAborted();
  const started = Date.now();
  log.info(`${what} waits for the processing queue (one model on the GPU at a time)`);
  await new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      waiters = waiters.filter((w) => w !== done);
      resolve();
    };
    const aborted = () => {
      clearTimeout(timer);
      waiters = waiters.filter((w) => w !== done);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'));
    };
    const timer = setTimeout(() => {
      log.warn(`${what} waited ${Math.round(maxWaitMs / 1000)}s for the processing queue – running it anyway`);
      done();
    }, maxWaitMs);
    timer.unref?.();
    signal?.addEventListener('abort', aborted, { once: true });
    waiters.push(done);
  });
  const waited = Date.now() - started;
  if (waited > 1000) log.info(`${what} waited ${Math.round(waited / 1000)}s for the processing queue`);
}
