/**
 * #1054: the embeddings can go to a server of their own (address and key), e.g. a small model on
 * another llama.cpp or Ollama; without one, to the server of the AI provider as before.
 */
import { describe, expect, it } from 'vitest';
import { configSchema } from '../../src/server/config/schema.js';
import { createRemoteEmbeddingClient, embeddingConnection } from '../../src/server/ai/factory.js';

const cfg = (rag: Record<string, unknown>, ai: Record<string, unknown> = {}) => configSchema.parse({ rag, ai });
const optsOf = (client: unknown) => (client as { opts: Record<string, unknown> }).opts;

describe('embedding server', () => {
  it('takes the server of its own when one is set, else the one of the AI provider', () => {
    const ollama = { ollama: { url: 'http://gpu:11434' } };
    expect(optsOf(createRemoteEmbeddingClient(cfg({ embeddingProvider: 'ollama' }, ollama)))).toMatchObject({
      baseUrl: 'http://gpu:11434',
      apiKey: undefined,
    });
    expect(
      optsOf(
        createRemoteEmbeddingClient(
          cfg({ embeddingProvider: 'ollama', embeddingUrl: 'http://small:11434', embeddingApiKey: 'k1' }, ollama),
        ),
      ),
    ).toMatchObject({ baseUrl: 'http://small:11434', apiKey: 'k1' });

    const custom = { custom: { baseUrl: 'http://big:8080/v1', apiKey: 'main-key' } };
    expect(optsOf(createRemoteEmbeddingClient(cfg({ embeddingProvider: 'custom' }, custom)))).toMatchObject({
      baseUrl: 'http://big:8080/v1',
      apiKey: 'main-key',
    });
    // Only the address: the key of the provider still goes along.
    expect(
      optsOf(createRemoteEmbeddingClient(cfg({ embeddingProvider: 'custom', embeddingUrl: 'http://small:8081/v1' }, custom))),
    ).toMatchObject({
      baseUrl: 'http://small:8081/v1',
      apiKey: 'main-key',
    });
  });

  it('needs no OpenAI key for an OpenAI-compatible embedding server of its own', () => {
    expect(() => createRemoteEmbeddingClient(cfg({ embeddingProvider: 'openai' }))).toThrow(/OpenAI API key/);
    expect(
      optsOf(createRemoteEmbeddingClient(cfg({ embeddingProvider: 'openai', embeddingUrl: 'http://local:8080/v1' }))),
    ).toMatchObject({
      baseUrl: 'http://local:8080/v1',
    });
  });

  it('changes the connection, not the key of the stored embeddings, with the server', () => {
    const a = cfg({ embeddingProvider: 'custom' }, { custom: { baseUrl: 'http://a/v1' } });
    const b = cfg({ embeddingProvider: 'custom', embeddingUrl: 'http://b/v1' }, { custom: { baseUrl: 'http://a/v1' } });
    expect(embeddingConnection(a)).not.toBe(embeddingConnection(b));
  });
});
