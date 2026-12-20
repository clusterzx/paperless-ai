/**
 * #1141: "Ask your archive" can use its own AI provider/model (`rag.chat`, same schema as `ai`).
 * When `rag.chatLlmEnabled` is true, nothing is inherited from `ai`. The environment variables
 * RAG_CHAT_* configure it.
 */
import { describe, expect, it } from 'vitest';
import { configSchema } from '../../src/server/config/schema.js';
import { configFromEnv } from '../../src/server/config/legacy.js';
import { activeModel, aiConfigProblem, chatAi, hasChatAiOverride } from '../../src/server/ai/factory.js';

const cfg = (rag: Record<string, unknown> = {}, ai: Record<string, unknown> = {}) => configSchema.parse({ rag, ai });

describe('separate chat AI provider', () => {
  it('uses the AI settings unchanged when chatLlmEnabled is false', () => {
    const base = { provider: 'custom', custom: { baseUrl: 'http://main/v1', apiKey: 'main-key', model: 'small' } };
    const c = cfg({ chatLlmEnabled: false, chat: { provider: 'ollama', ollama: { model: 'big' } } }, base);
    expect(hasChatAiOverride(c.rag)).toBe(false);
    expect(chatAi(c)).toBe(c.ai);
  });

  it('uses the same schema defaults as the main AI settings', () => {
    const c = cfg();
    expect(c.rag.chatLlmEnabled).toBe(false);
    expect(c.rag.chat).toEqual(c.ai);
  });

  it('returns rag.chat directly when enabled without inheriting from ai', () => {
    const c = cfg(
      {
        chatLlmEnabled: true,
        chat: {
          provider: 'ollama',
          ollama: { url: 'http://big:11434', model: 'qwen3:27b', contextSize: 0, think: 'off', keepAlive: '10m', unloadWhenIdle: true },
          tokenLimit: 64_000,
          responseTokens: 4000,
          temperature: 0,
          timeoutSeconds: 600,
        },
      },
      {
        provider: 'custom',
        custom: { baseUrl: 'http://main/v1', apiKey: 'main-key', model: 'small', extraBody: '{"foo":1}' },
        tokenLimit: 32_000,
        responseTokens: 500,
        temperature: 0.9,
        timeoutSeconds: 60,
      },
    );
    const ai = chatAi(c);
    expect(hasChatAiOverride(c.rag)).toBe(true);
    expect(ai).toBe(c.rag.chat);
    expect(ai.provider).toBe('ollama');
    expect(ai.ollama).toMatchObject({
      url: 'http://big:11434',
      model: 'qwen3:27b',
      contextSize: 0,
      think: 'off',
      keepAlive: '10m',
      unloadWhenIdle: true,
    });
    expect(ai.custom).toMatchObject({ baseUrl: '', apiKey: '', model: '', extraBody: '' });
    // The primary AI settings stay untouched.
    expect(activeModel(c.ai)).toBe('small');
    expect(c.ai.tokenLimit).toBe(32_000);
  });

  it('does not inherit custom extraBody, apiKey or baseUrl from the primary provider', () => {
    const c = cfg(
      {
        chatLlmEnabled: true,
        chat: {
          provider: 'custom',
          custom: { baseUrl: 'http://second/v1', model: 'reasoner' },
        },
      },
      {
        provider: 'custom',
        custom: { baseUrl: 'http://main/v1', apiKey: 'main-key', model: 'small', extraBody: '{"enable_thinking":false}' },
      },
    );
    expect(chatAi(c).custom).toEqual({
      baseUrl: 'http://second/v1',
      apiKey: '',
      model: 'reasoner',
      extraBody: '',
    });
  });

  it('does not inherit missing key or URL from the primary provider', () => {
    const c = cfg(
      { chatLlmEnabled: true, chat: { provider: 'anthropic' } },
      { provider: 'anthropic', anthropic: { apiKey: 'sk-ant', baseUrl: 'https://gateway.example.com', model: 'claude-main' } },
    );
    expect(aiConfigProblem(chatAi(c))).toBe('Anthropic API key is missing');
  });

  it('reads the environment variables RAG_CHAT_* into rag.chat', () => {
    const res = configFromEnv({
      RAG_CHAT_LLM_ENABLED: 'yes',
      RAG_CHAT_AI_PROVIDER: 'Ollama',
      RAG_CHAT_BASE_URL: 'http://big:11434',
      RAG_CHAT_MODEL: 'qwen3:27b',
      RAG_CHAT_TOKEN_LIMIT: '64000',
      RAG_CHAT_RESPONSE_TOKENS: '4000',
      RAG_CHAT_TEMPERATURE: '0.5',
      RAG_CHAT_TIMEOUT_SECONDS: '600',
      RAG_CHAT_OLLAMA_CONTEXT_SIZE: '0',
      RAG_CHAT_OLLAMA_THINK: 'off',
      RAG_CHAT_OLLAMA_KEEP_ALIVE: '5m',
    });
    expect(res.values.rag).toMatchObject({
      chatLlmEnabled: true,
      chat: {
        provider: 'ollama',
        ollama: {
          url: 'http://big:11434',
          model: 'qwen3:27b',
          contextSize: 0,
          think: 'off',
          keepAlive: '5m',
        },
        tokenLimit: 64_000,
        responseTokens: 4000,
        temperature: 0.5,
        timeoutSeconds: 600,
      },
    });
    // The chat has no queue, so there is no "unload when the queue is empty" for it.
    expect(configFromEnv({ RAG_CHAT_OLLAMA_UNLOAD_WHEN_IDLE: 'yes' }).values.rag).toBeUndefined();
    // Empty variables are ignored (the stored/UI value stays).
    expect(configFromEnv({ RAG_CHAT_MODEL: '' }).values.rag).toBeUndefined();

    // API key, custom extraBody and Azure API version.
    const customEnv = configFromEnv({
      RAG_CHAT_AI_PROVIDER: 'custom',
      RAG_CHAT_BASE_URL: 'http://second/v1',
      RAG_CHAT_API_KEY: 'sk-custom-chat',
      RAG_CHAT_MODEL: 'reasoner',
      RAG_CHAT_CUSTOM_EXTRA_BODY: '{"top_k":20}',
    });
    expect(customEnv.values.rag).toMatchObject({
      chat: {
        provider: 'custom',
        custom: { baseUrl: 'http://second/v1', apiKey: 'sk-custom-chat', model: 'reasoner', extraBody: '{"top_k":20}' },
      },
    });
    const azureEnv = configFromEnv({
      RAG_CHAT_AI_PROVIDER: 'azure',
      RAG_CHAT_BASE_URL: 'https://my.openai.azure.com',
      RAG_CHAT_API_KEY: 'az-key',
      RAG_CHAT_MODEL: 'my-deploy',
      RAG_CHAT_AZURE_API_VERSION: '2025-01-01-preview',
    });
    expect(azureEnv.values.rag).toMatchObject({
      chat: {
        provider: 'azure',
        azure: {
          endpoint: 'https://my.openai.azure.com',
          apiKey: 'az-key',
          deployment: 'my-deploy',
          apiVersion: '2025-01-01-preview',
        },
      },
    });
  });
});
