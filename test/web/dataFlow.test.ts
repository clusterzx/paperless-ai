/** #1150: where the data of an AI setting goes, read from its address. */
import { describe, expect, it } from 'vitest';
import { aiAddress, destinationOf, embeddingDestination } from '../../src/web/lib/dataFlow.js';
import { configSchema } from '../../src/server/config/schema.js';

describe('destinationOf', () => {
  it('knows this machine, the local network and other containers', () => {
    for (const url of [
      'http://localhost:11434',
      'http://127.0.0.1:8080/v1',
      'http://[::1]:11434',
      'http://ollama:11434',
      'http://host.docker.internal:11434',
      'http://192.168.1.20:11434',
      'http://10.0.0.5/v1',
      'http://172.20.0.3:8000',
      'http://100.101.102.103:11434',
      'http://nas.local:11434',
      'http://gpu.lan/v1',
      'http://[fd00::12]:11434',
    ]) {
      expect(destinationOf(url).kind, url).toBe('local');
    }
    expect(destinationOf('http://ollama:11434')).toEqual({ kind: 'local', host: 'ollama:11434' });
  });

  it('sends everything else to the internet, and knows when there is no address', () => {
    expect(destinationOf('https://api.openai.com/v1')).toEqual({ kind: 'internet', host: 'api.openai.com' });
    expect(destinationOf('https://my.openai.azure.com')).toEqual({ kind: 'internet', host: 'my.openai.azure.com' });
    expect(destinationOf('http://8.8.8.8:11434').kind).toBe('internet');
    expect(destinationOf('http://172.32.0.1').kind).toBe('internet');
    expect(destinationOf('')).toEqual({ kind: 'unknown' });
    expect(destinationOf('not an address')).toEqual({ kind: 'unknown' });
  });
});

describe('addresses of the settings', () => {
  const cfg = (over: Record<string, unknown>) => configSchema.parse(over);

  it('takes the address of each AI provider', () => {
    expect(aiAddress(cfg({ ai: { provider: 'openai' } }).ai)).toBe('https://api.openai.com');
    expect(aiAddress(cfg({ ai: { provider: 'anthropic' } }).ai)).toBe('https://api.anthropic.com');
    expect(aiAddress(cfg({ ai: { provider: 'anthropic', anthropic: { baseUrl: 'http://gateway.lan' } } }).ai)).toBe(
      'http://gateway.lan',
    );
    expect(aiAddress(cfg({ ai: { provider: 'custom', custom: { baseUrl: 'http://llama:8080/v1' } } }).ai)).toBe(
      'http://llama:8080/v1',
    );
    expect(aiAddress(cfg({ ai: { provider: 'azure', azure: { endpoint: 'https://x.openai.azure.com' } } }).ai)).toBe(
      'https://x.openai.azure.com',
    );
  });

  it('sends embeddings to the embedding server, or to the address of the AI provider when it is empty', () => {
    const c = cfg({
      ai: { provider: 'custom', custom: { baseUrl: 'https://api.example.com/v1' }, ollama: { url: 'http://ollama:11434' } },
    });
    expect(embeddingDestination({ ...c.rag, embeddingProvider: 'local' }, c.ai)).toEqual({ kind: 'server' });
    expect(embeddingDestination({ ...c.rag, embeddingProvider: 'none' }, c.ai)).toBeNull();
    expect(embeddingDestination({ ...c.rag, embeddingProvider: 'custom' }, c.ai)).toEqual({
      kind: 'internet',
      host: 'api.example.com',
    });
    expect(embeddingDestination({ ...c.rag, embeddingProvider: 'custom', embeddingUrl: 'http://embed:8080/v1' }, c.ai)).toEqual({
      kind: 'local',
      host: 'embed:8080',
    });
    expect(embeddingDestination({ ...c.rag, embeddingProvider: 'ollama' }, c.ai)).toEqual({
      kind: 'local',
      host: 'ollama:11434',
    });
    expect(embeddingDestination({ ...c.rag, embeddingProvider: 'openai' }, c.ai)).toEqual({
      kind: 'internet',
      host: 'api.openai.com',
    });
  });
});
