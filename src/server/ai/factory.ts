import type { AppConfig } from '../config/schema.js';
import {
  DEFAULT_LOCAL_EMBEDDING_MODEL,
  DEFAULT_OLLAMA_EMBEDDING_MODEL,
  DEFAULT_OPENAI_EMBEDDING_MODEL,
} from '../config/defaults.js';
import { trimSlash } from '../util/http.js';
import { NO_EMBEDDING_PROMPTS, type EmbeddingPrompts } from '../../shared/embeddingPrompts.js';
import { AnthropicClient } from './anthropic.js';
import { OllamaClient, OllamaEmbeddingClient } from './ollama.js';
import { OpenAiCompatibleClient, OpenAiEmbeddingClient } from './openai.js';
import { AiError, type EmbeddingClient, type LlmClient } from './types.js';

const OPENAI_BASE = 'https://api.openai.com/v1';

export function azureDeploymentUrl(endpoint: string, deployment: string): string {
  const base = trimSlash(endpoint);
  if (/\/openai\/deployments\/[^/]+$/.test(base)) return base;
  return `${base.replace(/\/openai$/, '')}/openai/deployments/${encodeURIComponent(deployment)}`;
}

/** Room reserved for the thinking of local models when the context size is fixed. */
const OLLAMA_THINK_ROOM = 4096;

/** num_ctx for Ollama: the fixed context size, or 0 when it is sized per request. */
export function ollamaContextSize(ai: AppConfig['ai']): number {
  return ai.ollama.contextSize > 0 ? Math.min(ai.ollama.contextSize, ai.tokenLimit) : 0;
}

/**
 * Tokens a prompt and its answer may use together. Usually the configured token limit; with a
 * fixed Ollama context size the smaller of both, minus room for thinking unless it is switched off.
 */
export function contextBudget(ai: AppConfig['ai']): number {
  const fixed = ai.provider === 'ollama' ? ollamaContextSize(ai) : 0;
  if (!fixed) return ai.tokenLimit;
  return ai.ollama.think === 'off' ? fixed : fixed - Math.min(OLLAMA_THINK_ROOM, Math.floor(fixed / 4));
}

/** Name of the active model for display purposes. */
/** The AI settings with another model of the same provider (prompt rules). */
export function withModel(ai: AppConfig['ai'], model: string): AppConfig['ai'] {
  switch (ai.provider) {
    case 'openai':
      return { ...ai, openai: { ...ai.openai, model } };
    case 'anthropic':
      return { ...ai, anthropic: { ...ai.anthropic, model } };
    case 'ollama':
      return { ...ai, ollama: { ...ai.ollama, model } };
    case 'custom':
      return { ...ai, custom: { ...ai.custom, model } };
    case 'azure':
      return { ...ai, azure: { ...ai.azure, deployment: model } };
  }
}

export function activeModel(ai: AppConfig['ai']): string {
  switch (ai.provider) {
    case 'openai':
      return ai.openai.model;
    case 'anthropic':
      return ai.anthropic.model;
    case 'ollama':
      return ai.ollama.model;
    case 'custom':
      return ai.custom.model;
    case 'azure':
      return ai.azure.deployment;
  }
}

/** Returns a human readable reason why the AI provider is not usable, or null. */
export function aiConfigProblem(ai: AppConfig['ai']): string | null {
  switch (ai.provider) {
    case 'openai':
      if (!ai.openai.apiKey) return 'OpenAI API key is missing';
      if (!ai.openai.model) return 'OpenAI model is missing';
      return null;
    case 'anthropic':
      if (!ai.anthropic.apiKey) return 'Anthropic API key is missing';
      if (!ai.anthropic.model) return 'Anthropic model is missing';
      return null;
    case 'ollama':
      if (!ai.ollama.url) return 'Ollama URL is missing';
      if (!ai.ollama.model) return 'Ollama model is missing';
      return null;
    case 'custom':
      if (!ai.custom.baseUrl) return 'Base URL of the custom provider is missing';
      if (!ai.custom.model) return 'Model of the custom provider is missing';
      return null;
    case 'azure':
      if (!ai.azure.endpoint || !ai.azure.apiKey || !ai.azure.deployment) return 'Azure endpoint, API key and deployment are required';
      return null;
  }
}

export function createLlmClient(ai: AppConfig['ai']): LlmClient {
  const problem = aiConfigProblem(ai);
  if (problem) throw new AiError(problem);
  const timeoutMs = ai.timeoutSeconds * 1000;
  switch (ai.provider) {
    case 'openai':
      return new OpenAiCompatibleClient({
        provider: 'openai',
        baseUrl: OPENAI_BASE,
        apiKey: ai.openai.apiKey,
        model: ai.openai.model,
        contextWindow: ai.tokenLimit,
        timeoutMs,
      });
    case 'anthropic':
      return new AnthropicClient({
        apiKey: ai.anthropic.apiKey,
        model: ai.anthropic.model,
        baseUrl: ai.anthropic.baseUrl || undefined,
        contextWindow: ai.tokenLimit,
        timeoutMs,
      });
    case 'custom':
      return new OpenAiCompatibleClient({
        provider: 'custom',
        baseUrl: ai.custom.baseUrl,
        apiKey: ai.custom.apiKey || undefined,
        model: ai.custom.model,
        contextWindow: ai.tokenLimit,
        extraBody: ai.custom.extraBody ? (JSON.parse(ai.custom.extraBody) as Record<string, unknown>) : undefined,
        timeoutMs,
      });
    case 'azure':
      return new OpenAiCompatibleClient({
        provider: 'azure',
        baseUrl: azureDeploymentUrl(ai.azure.endpoint, ai.azure.deployment),
        apiKey: ai.azure.apiKey,
        model: ai.azure.deployment,
        azure: { apiVersion: ai.azure.apiVersion },
        contextWindow: ai.tokenLimit,
        timeoutMs,
      });
    case 'ollama':
      return new OllamaClient({
        baseUrl: ai.ollama.url,
        model: ai.ollama.model,
        contextWindow: ai.tokenLimit,
        numCtx: ollamaContextSize(ai) || undefined,
        think: ai.ollama.think,
        keepAlive: ai.ollama.keepAlive || undefined,
        timeoutMs,
      });
  }
}

/** True when "Ask your archive" has its own provider, model, address or key (#1141). */
export function hasChatAiOverride(rag: AppConfig['rag']): boolean {
  return Boolean(
    rag.chatProvider ||
      rag.chatBaseUrl ||
      rag.chatApiKey ||
      rag.chatModel ||
      rag.chatTokenLimit !== null ||
      rag.chatResponseTokens !== null ||
      rag.chatTemperature !== null ||
      rag.chatTimeoutSeconds !== null,
  );
}

/**
 * The AI settings for the "Ask your archive" chat and its query analysis: the AI settings of the
 * instance, with the optional overrides of the RAG settings applied (#1141). Fields left empty use
 * the values of the AI settings (of the selected provider).
 */
export function chatAi(cfg: AppConfig): AppConfig['ai'] {
  const r = cfg.rag;
  if (!hasChatAiOverride(r)) return cfg.ai;
  const a = cfg.ai;
  const base: AppConfig['ai'] = {
    ...a,
    provider: r.chatProvider || a.provider,
    tokenLimit: r.chatTokenLimit ?? a.tokenLimit,
    responseTokens: r.chatResponseTokens ?? a.responseTokens,
    temperature: r.chatTemperature ?? a.temperature,
    timeoutSeconds: r.chatTimeoutSeconds ?? a.timeoutSeconds,
  };
  const model = r.chatModel;
  const url = r.chatBaseUrl;
  const key = r.chatApiKey;
  switch (base.provider) {
    case 'openai':
      return { ...base, openai: { ...a.openai, apiKey: key || a.openai.apiKey, model: model || a.openai.model } };
    case 'anthropic':
      return {
        ...base,
        anthropic: {
          ...a.anthropic,
          apiKey: key || a.anthropic.apiKey,
          model: model || a.anthropic.model,
          baseUrl: url || a.anthropic.baseUrl,
        },
      };
    case 'ollama':
      return {
        ...base,
        // For Ollama the context window is num_ctx (otherwise the fixed size of the AI settings caps it).
        ollama: {
          ...a.ollama,
          url: url || a.ollama.url,
          model: model || a.ollama.model,
          contextSize: r.chatTokenLimit ?? a.ollama.contextSize,
        },
      };
    case 'custom':
      return {
        ...base,
        custom: {
          ...a.custom,
          baseUrl: url || a.custom.baseUrl,
          apiKey: key || a.custom.apiKey,
          model: model || a.custom.model,
        },
      };
    case 'azure':
      return {
        ...base,
        azure: {
          ...a.azure,
          endpoint: url || a.azure.endpoint,
          apiKey: key || a.azure.apiKey,
          deployment: model || a.azure.deployment,
        },
      };
  }
}

export interface EmbeddingSpec {
  provider: AppConfig['rag']['embeddingProvider'];
  model: string;
}

export function embeddingSpec(cfg: AppConfig): EmbeddingSpec {
  const provider = cfg.rag.embeddingProvider;
  const explicit = cfg.rag.embeddingModel;
  switch (provider) {
    case 'local':
      return { provider, model: explicit || DEFAULT_LOCAL_EMBEDDING_MODEL };
    case 'openai':
    case 'custom':
      return { provider, model: explicit || DEFAULT_OPENAI_EMBEDDING_MODEL };
    case 'azure':
      return { provider, model: explicit };
    case 'ollama':
      return { provider, model: explicit || DEFAULT_OLLAMA_EMBEDDING_MODEL };
    case 'none':
      return { provider, model: '' };
  }
}

/**
 * Create the embedding client for remote providers. Local embeddings are
 * handled by LocalEmbedder (worker thread) and created by the RAG module.
 */
export function createRemoteEmbeddingClient(cfg: AppConfig): EmbeddingClient | null {
  const spec = embeddingSpec(cfg);
  // A server of its own for the embeddings, else the one of the AI provider (#1054).
  const url = cfg.rag.embeddingUrl.trim();
  const key = cfg.rag.embeddingApiKey.trim();
  switch (spec.provider) {
    case 'openai':
      if (!url && !(key || cfg.ai.openai.apiKey)) throw new AiError('OpenAI embeddings need an OpenAI API key (AI settings)');
      return new OpenAiEmbeddingClient({ baseUrl: url || OPENAI_BASE, apiKey: key || cfg.ai.openai.apiKey, model: spec.model });
    case 'custom':
      if (!url && !cfg.ai.custom.baseUrl) throw new AiError('Custom embeddings need the custom provider base URL');
      return new OpenAiEmbeddingClient({ baseUrl: url || cfg.ai.custom.baseUrl, apiKey: key || cfg.ai.custom.apiKey, model: spec.model });
    case 'azure':
      if (!spec.model) throw new AiError('Azure embeddings need the name of an embedding deployment (RAG settings → model)');
      return new OpenAiEmbeddingClient({
        baseUrl: azureDeploymentUrl(url || cfg.ai.azure.endpoint, spec.model),
        apiKey: key || cfg.ai.azure.apiKey,
        model: spec.model,
        azure: { apiVersion: cfg.ai.azure.apiVersion },
      });
    case 'ollama':
      return new OllamaEmbeddingClient({
        baseUrl: url || cfg.ai.ollama.url,
        apiKey: key || undefined,
        model: spec.model,
        keepAlive: cfg.ai.ollama.keepAlive || undefined,
      });
    default:
      return null;
  }
}

/**
 * Where the embeddings are sent (address and key), for the cache of the embedding client: a changed
 * address must reach the next request without a restart. Not part of the key of the stored
 * embeddings: the same model on another server gives the same vectors.
 */
export function embeddingConnection(cfg: AppConfig): string {
  const ai = cfg.ai;
  return JSON.stringify([
    cfg.rag.embeddingUrl.trim(),
    cfg.rag.embeddingApiKey.trim(),
    ai.openai.apiKey,
    ai.custom.baseUrl,
    ai.custom.apiKey,
    ai.azure.endpoint,
    ai.azure.apiKey,
    ai.azure.apiVersion,
    ai.ollama.url,
    ai.ollama.keepAlive,
  ]);
}

/**
 * The prompts used before embedding prompts were configurable: only the built-in local model got
 * them. Stored embeddings made this way stay valid – see RagService.embeddingSetup().
 */
export function legacyEmbeddingPrompts(provider: AppConfig['rag']['embeddingProvider'], model: string): EmbeddingPrompts {
  if (provider !== 'local') return NO_EMBEDDING_PROMPTS;
  const m = model.toLowerCase();
  if (m.includes('e5')) return { query: 'query: ', document: 'passage: ' };
  if (m.includes('nomic-embed')) return { query: 'search_query: ', document: 'search_document: ' };
  if (m.includes('mxbai-embed')) return { query: 'Represent this sentence for searching relevant passages: ', document: '' };
  return NO_EMBEDDING_PROMPTS;
}
