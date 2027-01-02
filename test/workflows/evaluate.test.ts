import { describe, expect, it } from 'vitest';
import { askAi, type EvalEnv } from '../../src/server/workflows/evaluate.js';
import type { CompletionOptions } from '../../src/server/ai/types.js';

describe('workflow AI calls', () => {
  it('does not override the configured provider timeout (#1225)', async () => {
    const seen: (CompletionOptions | undefined)[] = [];
    const env = {
      ctx: {
        cfg: { ai: { provider: 'openai', tokenLimit: 100_000 } },
        repos: { workflows: { cachedAnswer: () => undefined, cacheAnswer: () => {} }, ocr: { localText: () => null } },
        llm: () => ({
          complete: async (_messages: unknown, opts?: CompletionOptions) => {
            seen.push(opts);
            return {
              text: '{"answer": true, "reason": "It says so."}',
              usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
              model: 'test',
              durationMs: 1,
            };
          },
        }),
        recordUsage: () => {},
      },
      subject: {
        doc: {
          id: 1,
          title: 'Letter',
          content: 'Hello',
          correspondent: null,
          document_type: null,
          created: '2027-01-01',
          modified: '',
        },
        meta: { correspondentName: () => null, documentTypeName: () => null },
        intake: {},
      },
      steps: [],
      tokens: { used: 0 },
    } as unknown as EvalEnv;

    await expect(askAi(env, 'Is this a letter?')).resolves.toMatchObject({ answer: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.maxTokens).toBe(300);
    expect(seen[0]?.timeoutMs).toBeUndefined();
  });
});
