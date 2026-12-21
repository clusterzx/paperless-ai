/**
 * Where the data of an AI setting goes (#1150), read from its address only, without a request: this
 * server, the local network (this machine, private addresses, names of the local network or of other
 * containers), or the internet. Shown in the settings next to what each setting is used for.
 */
import type { AppConfig as Config } from '../../server/config/schema.js';

export type Destination =
  | { kind: 'server' }
  | { kind: 'local' | 'internet'; host: string }
  /** No address yet (or not a valid one). */
  | { kind: 'unknown' };

const OPENAI = 'https://api.openai.com';
const ANTHROPIC = 'https://api.anthropic.com';

/** Names of the local network: other containers (`ollama`), `.local`, `.lan`, `.home.arpa` … */
const LOCAL_SUFFIXES = ['.localhost', '.local', '.lan', '.home', '.internal', '.home.arpa', '.intranet', '.corp'];

function privateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT, Tailscale
    (a === 169 && b === 254) ||
    a === 0
  );
}

/** The destination of an address such as `http://ollama:11434` or `https://api.openai.com/v1`. */
export function destinationOf(address: string): Destination {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return { kind: 'unknown' };
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return { kind: 'unknown' };
  const shown = url.host.toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return { kind: privateV4(host) ? 'local' : 'internet', host: shown };
  if (host.includes(':')) {
    // IPv6: loopback, unique local (fc00::/7) and link-local (fe80::/10) addresses.
    const local = host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
    return { kind: local ? 'local' : 'internet', host: shown };
  }
  const local = host === 'localhost' || !host.includes('.') || LOCAL_SUFFIXES.some((s) => host.endsWith(s));
  return { kind: local ? 'local' : 'internet', host: shown };
}

/** The address the AI settings (or those of the chat, the same shape) send their requests to. */
export function aiAddress(ai: Config['ai']): string {
  switch (ai.provider) {
    case 'openai':
      return OPENAI;
    case 'anthropic':
      return ai.anthropic.baseUrl || ANTHROPIC;
    case 'ollama':
      return ai.ollama.url;
    case 'custom':
      return ai.custom.baseUrl;
    case 'azure':
      return ai.azure.endpoint;
  }
}

/**
 * Where the embeddings go: the built-in model stays on this server; the others use the embedding
 * server, or, when it is empty, the address of the AI provider (as the server does). Null: none.
 */
export function embeddingDestination(rag: Config['rag'], ai: Config['ai']): Destination | null {
  const own = rag.embeddingUrl.trim();
  switch (rag.embeddingProvider) {
    case 'none':
      return null;
    case 'local':
      return { kind: 'server' };
    case 'openai':
      return destinationOf(own || OPENAI);
    case 'custom':
      return destinationOf(own || ai.custom.baseUrl);
    case 'azure':
      return destinationOf(own || ai.azure.endpoint);
    case 'ollama':
      return destinationOf(own || ai.ollama.url);
  }
}
