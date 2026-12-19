/**
 * #1141: "Ask your archive" can use its own AI provider/model (answers and query analysis);
 * empty values fall back to the AI settings. The environment variables RAG_CHAT_* set them.
 */
import { describe, expect, it } from 'vitest';
import { configSchema } from '../../src/server/config/schema.js';
import { configFromEnv } from '../../src/server/config/legacy.js';
import { activeModel, chatAi, hasChatAiOverride } from '../../src/server/ai/factory.js';

const cfg = (rag: Record<string, unknown> = {}, ai: Record<string, unknown> = {}) => configSchema.parse({ rag, ai });

describe('separate chat AI provider', () => {
  it('uses the AI settings unchanged when no override is set', () => {
    const base = { provider: 'custom', custom: { baseUrl: 'http://main/v1', apiKey: 'main-key', model: 'small' } };
    const c = cfg({}, base);
    expect(hasChatAiOverride(c.rag)).toBe(false);
    expect(chatAi(c)).toBe(c.ai);
  });

  it('overrides the model of the same provider', () => {
    const c = cfg(
      { chatModel: 'big' },
      { provider: 'custom', custom: { baseUrl: 'http://main/v1', apiKey: 'main-key', model: 'small' } },
    );
    const ai = chatAi(c);
    expect(activeModel(ai)).toBe('big');
    expect(ai.custom).toMatchObject({ baseUrl: 'http://main/v1', apiKey: 'main-key', model: 'big' });
    // The primary AI settings stay the same.
    expect(activeModel(c.ai)).toBe('small');
  });

  it('switches provider, address, key and model', () => {
    const c = cfg(
      { chatProvider: 'ollama', chatBaseUrl: 'http://big:11434', chatModel: 'qwen3:27b' },
      { provider: 'custom', custom: { baseUrl: 'http://main/v1', apiKey: 'main-key', model: 'small' } },
    );
    const ai = chatAi(c);
    expect(ai.provider).toBe('ollama');
    expect(ai.ollama).toMatchObject({ url: 'http://big:11434', model: 'qwen3:27b' });

    const custom = cfg(
      {
        chatProvider: 'custom',
        chatBaseUrl: 'http://second/v1',
        chatApiKey: 'second-key',
        chatModel: 'reasoner',
      },
      { provider: 'openai', openai: { apiKey: 'sk-main', model: 'gpt-6-luna' } },
    );
    expect(chatAi(custom)).toMatchObject({
      provider: 'custom',
      custom: { baseUrl: 'http://second/v1', apiKey: 'second-key', model: 'reasoner' },
      // Limits and temperature still come from the AI settings.
      tokenLimit: custom.ai.tokenLimit,
      temperature: custom.ai.temperature,
    });
  });

  it('keeps empty fields of the selected provider from the AI settings', () => {
    const c = cfg(
      { chatProvider: 'anthropic', chatModel: 'claude-opus-5-5' },
      { provider: 'custom', anthropic: { apiKey: 'sk-ant', baseUrl: 'https://gateway.example.com' } },
    );
    expect(chatAi(c).anthropic).toMatchObject({
      apiKey: 'sk-ant',
      baseUrl: 'https://gateway.example.com',
      model: 'claude-opus-5-5',
    });
  });

  it('overrides the model limits, and inherits them where not set', () => {
    const limits = { tokenLimit: 32_000, responseTokens: 1000, temperature: 0.2, timeoutSeconds: 300 };
    const c = cfg(
      { chatModel: 'big', chatTokenLimit: 200_000, chatResponseTokens: 8000, chatTemperature: 0.7, chatTimeoutSeconds: 600 },
      { custom: { baseUrl: 'http://main/v1', model: 'small' }, ...limits },
    );
    expect(chatAi(c)).toMatchObject({
      tokenLimit: 200_000,
      responseTokens: 8000,
      temperature: 0.7,
      timeoutSeconds: 600,
    });
    // Only one limit set: the others stay from the AI settings.
    const one = cfg({ chatTemperature: 0 }, { custom: { baseUrl: 'http://main/v1', model: 'small' }, ...limits });
    expect(chatAi(one)).toMatchObject({ tokenLimit: 32_000, responseTokens: 1000, temperature: 0, timeoutSeconds: 300 });
    // The primary AI settings are untouched.
    expect(c.ai).toMatchObject(limits);
    // For Ollama the chat context window sets num_ctx; an inherited one keeps the AI settings' size.
    const ollama = cfg({ chatProvider: 'ollama' }, { provider: 'ollama', ollama: { contextSize: 16_384 }, ...limits });
    expect(chatAi(ollama).ollama.contextSize).toBe(16_384);
    expect(chatAi({ ...ollama, rag: { ...ollama.rag, chatTokenLimit: 64_000 } }).ollama.contextSize).toBe(64_000);
  });

  it('reads the environment variables RAG_CHAT_*', () => {
    const res = configFromEnv({
      RAG_CHAT_AI_PROVIDER: 'Ollama',
      RAG_CHAT_BASE_URL: 'http://big:11434',
      RAG_CHAT_API_KEY: 'secret',
      RAG_CHAT_MODEL: 'qwen3:27b',
      RAG_CHAT_TOKEN_LIMIT: '64000',
      RAG_CHAT_RESPONSE_TOKENS: '4000',
      RAG_CHAT_TEMPERATURE: '0.5',
      RAG_CHAT_TIMEOUT_SECONDS: '600',
    });
    expect(res.values.rag).toMatchObject({
      chatProvider: 'ollama',
      chatBaseUrl: 'http://big:11434',
      chatApiKey: 'secret',
      chatModel: 'qwen3:27b',
      chatTokenLimit: 64_000,
      chatResponseTokens: 4000,
      chatTemperature: 0.5,
      chatTimeoutSeconds: 600,
    });
    // Empty variables are ignored (the stored/UI value stays).
    expect(configFromEnv({ RAG_CHAT_MODEL: '' }).values.rag).toBeUndefined();
  });
});
