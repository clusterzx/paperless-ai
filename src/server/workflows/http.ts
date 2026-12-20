/**
 * The HTTP request step of workflows: one call with the network access the administrator allows
 * (util/netGuard.ts), at most 3 redirects (each checked again), a time limit and a size limit.
 * The response is the output of the step: status, headers (without cookies) and the body (JSON
 * when it is JSON, else text).
 */
import http from 'node:http';
import https from 'node:https';
import { checkUrl, guardedLookup, type NetPolicy } from '../util/netGuard.js';

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

export interface HttpCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  responseFormat: 'auto' | 'json' | 'text';
  /** Header names (lower case) that are dropped when a redirect leads to another origin. */
  secretHeaders?: string[];
}

export interface HttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: unknown;
  /** The address of the last request (after redirects), without query. */
  url: string;
}

export class HttpCallError extends Error {
  constructor(
    message: string,
    /** The response, when there was one (an error status). */
    readonly response?: HttpResponse,
  ) {
    super(message);
    this.name = 'HttpCallError';
  }
}

const SENSITIVE = ['authorization', 'cookie', 'proxy-authorization'];

/** `https://host/path`: what the run log shows of an address (no query, no credentials). */
export function shownUrl(url: URL | string): string {
  try {
    const u = typeof url === 'string' ? new URL(url) : url;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return '(invalid address)';
  }
}

function once(
  call: HttpCall,
  url: URL,
  policy: NetPolicy,
  signal: AbortSignal,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  checkUrl(url, policy);
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: call.method,
        headers: { 'user-agent': 'Paperless-AI', 'accept-encoding': 'identity', ...call.headers },
        lookup: guardedLookup(policy),
        agent: false,
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_RESPONSE_BYTES) {
            res.destroy();
            reject(new HttpCallError(`The response is larger than ${MAX_RESPONSE_BYTES / 1024 / 1024} MB`));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      },
    );
    req.on('error', (err) => reject(signal.aborted ? new HttpCallError(`No answer within ${call.timeoutMs / 1000} s`) : err));
    if (call.body !== undefined && call.method !== 'GET' && call.method !== 'HEAD') req.write(call.body);
    req.end();
  });
}

function parseBody(raw: Buffer, headers: http.IncomingHttpHeaders, format: HttpCall['responseFormat'], method: string): unknown {
  if (method === 'HEAD' || !raw.length) return format === 'json' ? null : '';
  const type = String(headers['content-type'] ?? '').toLowerCase();
  const text = () => raw.toString('utf8');
  if (format === 'json' || (format === 'auto' && /[/+]json\b/.test(type))) {
    try {
      return JSON.parse(text()) as unknown;
    } catch {
      if (format === 'json') throw new HttpCallError('The response is not valid JSON');
      return text();
    }
  }
  if (format === 'text' || !type || /^text\/|xml|javascript|x-www-form-urlencoded/.test(type)) return text();
  // Files (images, PDFs …) are not data for templates.
  return { binary: true, contentType: type, bytes: raw.length };
}

function responseHeaders(h: http.IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) {
    if (k === 'set-cookie' || v === undefined) continue;
    out[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

/** Make the request (following redirects). Throws for refused addresses, network errors and timeouts. */
export async function callHttp(call: HttpCall, policy: NetPolicy, outer?: AbortSignal): Promise<HttpResponse> {
  const signal = outer ? AbortSignal.any([outer, AbortSignal.timeout(call.timeoutMs)]) : AbortSignal.timeout(call.timeoutMs);
  let url: URL;
  try {
    url = new URL(call.url);
  } catch {
    throw new HttpCallError(`Not a valid address: ${call.url.slice(0, 200)}`);
  }
  let current = { ...call, headers: { ...call.headers } };
  for (let hop = 0; ; hop++) {
    const res = await once(current, url, policy, signal);
    const location = res.headers.location;
    if ([301, 302, 303, 307, 308].includes(res.status) && location && hop < MAX_REDIRECTS) {
      const next = new URL(location, url);
      if (next.origin !== url.origin) {
        // Credentials are not handed to another server.
        const drop = new Set([...SENSITIVE, ...(call.secretHeaders ?? [])]);
        current = {
          ...current,
          headers: Object.fromEntries(Object.entries(current.headers).filter(([k]) => !drop.has(k.toLowerCase()))),
        };
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && current.method === 'POST')) {
        const headers = Object.fromEntries(Object.entries(current.headers).filter(([k]) => k.toLowerCase() !== 'content-type'));
        current = { ...current, method: 'GET', body: undefined, headers };
      }
      url = next;
      continue;
    }
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      headers: responseHeaders(res.headers),
      body: parseBody(res.body, res.headers, call.responseFormat, current.method),
      url: shownUrl(url),
    };
  }
}
