/**
 * #1141: the "Ask your archive" chat (answers and query analysis) and single-document chat go to
 * the separate chat provider; document processing keeps the primary AI provider.
 */
import { describe, expect, it } from 'vitest';
import type { ChatStreamEvent } from '../../src/shared/api.js';
import { SECRET_MASK } from '../../src/server/config/schema.js';
import { createHarness, parseSsePayload } from '../helpers/appHarness.js';
import { MockLlm } from '../helpers/mockLlm.js';
import { hashPassword, issueSession, SESSION_COOKIE } from '../../src/server/auth.js';

describe('separate chat AI provider', () => {
  it('sends chat, query analysis and document chat to the chat provider and records usage', async () => {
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
          chatLlmEnabled: true,
          chat: {
            provider: 'custom',
            custom: {
              baseUrl: chatLlm.openaiUrl,
              apiKey: 'sk-chat-only',
              model: 'chat-big',
            },
          },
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

      // Single-document chat also uses the separate chat provider.
      const docRes = await h.inject({
        method: 'POST',
        url: '/api/chat/document/1',
        headers: h.apiKeyHeaders(),
        payload: { message: 'Summarize the bill.', history: [] },
      });
      expect(docRes.statusCode).toBe(200);
      expect((parseSsePayload(docRes.body) as ChatStreamEvent[]).filter((e) => e.type === 'done')).toHaveLength(1);
      expect(chatLlm.chatRequests()).toHaveLength(3);
      expect(h.llm.chatRequests()).toHaveLength(0);

      // Usage records store the chat provider and model.
      const rows = h.ctx.db.prepare('SELECT feature, provider, model FROM usage ORDER BY id').all() as {
        feature: string;
        provider: string;
        model: string;
      }[];
      expect(rows).toEqual([
        { feature: 'rag', provider: 'custom', model: 'chat-big' },
        { feature: 'rag', provider: 'custom', model: 'chat-big' },
        { feature: 'chat', provider: 'custom', model: 'chat-big' },
      ]);

      // Document processing still uses the primary provider.
      expect(h.ctx.llm().model).toBe('test-model');
      expect(h.ctx.chatLlm().model).toBe('chat-big');
    } finally {
      await chatLlm.close();
      await h.close();
    }
  });

  it('tests chat AI connection and models against rag.chat secrets, and rejects invalid saves', async () => {
    const h = await createHarness();
    const chatLlm = await new MockLlm().start();
    try {
      const cookie = await h.login();
      h.ctx.config.update({
        rag: {
          chatLlmEnabled: true,
          chat: {
            provider: 'custom',
            custom: { baseUrl: chatLlm.openaiUrl, apiKey: 'sk-chat-secret', model: 'chat-big' },
          },
        },
      });

      const testRes = await h.inject({
        method: 'POST',
        url: '/api/settings/test-rag-chat',
        headers: { cookie },
        payload: { ai: { provider: 'custom', custom: { baseUrl: chatLlm.openaiUrl, apiKey: SECRET_MASK, model: 'chat-big' } } },
      });
      expect(testRes.json()).toMatchObject({ ok: true, details: { provider: 'custom', model: 'chat-big' } });
      expect(chatLlm.requests.every((r) => r.headers.authorization === 'Bearer sk-chat-secret')).toBe(true);
      expect(h.llm.requests).toHaveLength(0);

      const modelsRes = await h.inject({
        method: 'POST',
        url: '/api/settings/rag-chat-models',
        headers: { cookie },
        payload: { ai: { provider: 'custom', custom: { baseUrl: chatLlm.openaiUrl, apiKey: SECRET_MASK } } },
      });
      expect(modelsRes.statusCode).toBe(200);
      expect(modelsRes.json().models).toBeInstanceOf(Array);

      const badSave = await h.inject({
        method: 'PUT',
        url: '/api/settings',
        headers: { cookie },
        payload: {
          config: {
            rag: {
              chatLlmEnabled: true,
              chat: { provider: 'anthropic', anthropic: { apiKey: '', model: '' } },
            },
          },
        },
      });
      expect(badSave.statusCode).toBe(400);
      expect(badSave.json()).toMatchObject({ step: 'rag-chat', canForce: true });

      // Both endpoints send the stored chat key to the URL in the request: admins only.
      const uid = h.ctx.repos.users.create('mia', await hashPassword('mia password 1'), 'member');
      const member = `${SESSION_COOKIE}=${await issueSession(h.ctx, h.ctx.repos.users.byId(uid)!)}`;
      const before = chatLlm.requests.length;
      for (const url of ['/api/settings/test-rag-chat', '/api/settings/rag-chat-models']) {
        const res = await h.inject({ method: 'POST', url, headers: { cookie: member }, payload: { ai: { provider: 'custom', custom: { baseUrl: chatLlm.openaiUrl, apiKey: SECRET_MASK } } } });
        expect(res.statusCode, url).toBe(403);
      }
      expect(chatLlm.requests).toHaveLength(before);
    } finally {
      await chatLlm.close();
      await h.close();
    }
  });
});
