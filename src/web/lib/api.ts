/** Minimal typed client for the Paperless-AI REST API. */
import { t } from './i18n';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> | null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Listener = () => void;
const unauthorizedListeners = new Set<Listener>();

/** Called when any request returns 401 (session expired). */
export function onUnauthorized(fn: Listener): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

const changeListeners = new Set<Listener>();

/** Called after every request that changed something. */
export function onChange(fn: Listener): () => void {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

async function parse(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Error text of a failed request; validation errors list the offending fields (`details: [{ path, message }]`). */
function describeError(data: unknown, status: number): string {
  const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  const message =
    typeof body?.error === 'string'
      ? body.error
      : typeof data === 'string' && data
        ? data
        : t('Request failed ({status})', { status });
  const details = (Array.isArray(body?.details) ? (body.details as unknown[]) : [])
    .map((d) => {
      if (typeof d === 'string') return d;
      const { path, message: msg } = (d ?? {}) as { path?: unknown; message?: unknown };
      return [path, msg].filter((x) => typeof x === 'string' && x).join(': ');
    })
    .filter(Boolean);
  return details.length ? `${message} – ${details.slice(0, 5).join('; ')}` : message;
}

/** Sent with every request of the app: the server takes changes with the session cookie only with it (CSRF, app.ts). */
export const APP_HEADER = { 'X-Requested-With': 'Paperless-AI' } as const;

/** The setup code (from the server log) for the requests of the setup wizard – see setupCode.ts. */
let setupCodeValue: string | null = null;
export function setSetupCode(code: string | null): void {
  setupCodeValue = code;
}
export const currentSetupCode = () => setupCodeValue;

export async function api<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...APP_HEADER };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (setupCodeValue && path.startsWith('/api/setup')) headers['X-Setup-Code'] = setupCodeValue;
  const method = init.method ?? (init.body !== undefined ? 'POST' : 'GET');
  const res = await fetch(path, {
    method,
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    credentials: 'same-origin',
    signal: init.signal,
  });
  const data = await parse(res);
  if (!res.ok) {
    const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    if (res.status === 401 && !path.startsWith('/api/auth/')) unauthorizedListeners.forEach((fn) => fn());
    throw new ApiError(describeError(data, res.status), res.status, body);
  }
  if (method !== 'GET') changeListeners.forEach((fn) => fn());
  return data as T;
}

export const get = <T>(path: string, signal?: AbortSignal) => api<T>(path, { signal });

/** Multipart upload (files and form fields) without progress reporting. */
export async function postForm<T>(path: string, form: FormData, method: 'POST' | 'PUT' = 'POST'): Promise<T> {
  const headers: Record<string, string> = { ...APP_HEADER };
  if (setupCodeValue && path.startsWith('/api/setup')) headers['X-Setup-Code'] = setupCodeValue;
  const res = await fetch(path, { method, body: form, headers, credentials: 'same-origin' });
  const data = await parse(res);
  if (!res.ok) {
    const body = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
    if (res.status === 401) unauthorizedListeners.forEach((fn) => fn());
    throw new ApiError(describeError(data, res.status), res.status, body);
  }
  return data as T;
}
export const post = <T>(path: string, body: unknown = {}) => api<T>(path, { method: 'POST', body });
export const put = <T>(path: string, body: unknown) => api<T>(path, { method: 'PUT', body });
export const patch = <T>(path: string, body: unknown) => api<T>(path, { method: 'PATCH', body });
export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });

export function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

/**
 * POST a JSON body and consume a server-sent event stream.
 * Events are JSON objects in `data:` lines; incomplete lines are buffered.
 * A stream always ends with a "done" or "error" event – if it just stops, the connection was lost.
 */
export async function streamEvents<E>(path: string, body: unknown, onEvent: (e: E) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { ...APP_HEADER, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await parse(res);
    if (res.status === 401) unauthorizedListeners.forEach((fn) => fn());
    throw new ApiError(describeError(data, res.status), res.status, null);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const data = block
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        const event = JSON.parse(data) as E;
        const type = (event as { type?: unknown } | null)?.type;
        if (type === 'done' || type === 'error') finished = true;
        onEvent(event);
      } catch {
        /* ignore malformed event */
      }
    }
  }
  if (!finished) throw new Error(t('The connection was interrupted – the answer may be incomplete'));
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.name === 'AbortError' ? t('Cancelled') : err.message;
  return String(err);
}
