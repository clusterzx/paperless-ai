/**
 * #1141: the "Ask your archive" chat (answers and query analysis) goes to the separate chat
 * provider; document processing keeps the primary AI provider.
 */
import { describe, expect, it } from 'vitest';
import type { ChatStreamEvent } from '../../src/shared/api.js';
import { createHarness, parseSsePayload } from '../helpers/appHarness.js';
import { MockLlm } from '../helpers/mockLlm.js';

describe('separate chat AI provider', () => {
  it('sends chat and query analysis to the chat provider, not to the AI provider', async () => {
    const h = await createHarness();
    const chatLlm = await new MockLlm().start();
    try {
      chatLlm.reply((req) => {
        if (req.system.startsWith('You prepare searches')) {
          return { content: JSON.stringify({ query: 'electricity bill', keywords: ['electricity'] }) };
        }
        return { content: 'The bill was 89.50 EUR.', chunkSize: 8 };
      });
      h.paperless.addDocument({ id: 1, title: 'Electricity bill', content: 'City Power electricity invoice. Total 89.50 EUR.' });
      await h.rag.sync();

      h.ctx.config.update({
        rag: {
          chatProvider: 'custom',
          chatBaseUrl: chatLlm.openaiUrl,
          chatApiKey: 'sk-chat-only',
          chatModel: 'chat-big',
        },
      });

      const res = await h.inject({
        method: 'POST',
        url: '/api/rag/chat',
        headers: h.apiKeyHeaders(),
        payload: { question: 'How much was the electricity bill?', history: [] },
      });
      expect(res.statusCode).toBe(200);
      const events = (parseSsePayload(res.body) as ChatStreamEvent[]).filter((e) => e.type === 'done');
      expect(events).toHaveLength(1);

      const chatReqs = chatLlm.chatRequests();
      expect(chatReqs.length).toBe(2); // query analysis + answer
      for (const req of chatReqs) {
        expect(req.headers.authorization).toBe('Bearer sk-chat-only');
        expect(req.body?.model).toBe('chat-big');
      }
      // Nothing went to the primary AI provider.
      expect(h.llm.chatRequests()).toHaveLength(0);

      // Document processing still uses the primary provider.
      expect(h.ctx.llm().model).toBe('test-model');
      expect(h.ctx.chatLlm().model).toBe('chat-big');
    } finally {
      await chatLlm.close();
      await h.close();
    }
  });
});
