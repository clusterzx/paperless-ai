/**
 * #1140: the administrator's own chat instructions, added after the built-in rules of the archive
 * chat and of the chat about one document. The citations [n] and the date of today stay.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatStreamEvent } from '../../src/shared/api.js';
import { ARCHIVE_CHAT_RULES, CHAT_INSTRUCTIONS_MAX, chatInstructionsBlock } from '../../src/shared/chatPrompt.js';
import { configFromEnv } from '../../src/server/config/legacy.js';
import { localDay } from '../../src/shared/dates.js';
import { createHarness, parseSsePayload, type Harness } from '../helpers/appHarness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const INSTRUCTIONS = 'Never give an estimated amount: say that you cannot find it.\nAlways answer in German.';

async function ask(question: string) {
  const res = await h.inject({
    method: 'POST',
    url: '/api/rag/chat',
    headers: h.apiKeyHeaders(),
    payload: { question, history: [] },
  });
  expect(res.statusCode, res.body).toBe(200);
  expect((parseSsePayload(res.body) as ChatStreamEvent[]).filter((e) => e.type === 'done')).toHaveLength(1);
}

async function askDocument(id: number, message: string) {
  const res = await h.inject({
    method: 'POST',
    url: `/api/chat/document/${id}`,
    headers: h.apiKeyHeaders(),
    payload: { message, history: [] },
  });
  expect(res.statusCode, res.body).toBe(200);
  expect((parseSsePayload(res.body) as ChatStreamEvent[]).filter((e) => e.type === 'done')).toHaveLength(1);
}

/** System prompt of the last answer (not of the query analysis). */
const lastAnswerSystem = () =>
  h.llm
    .chatRequests()
    .map((r) => (r.body?.messages as { role: string; content: string }[]).find((m) => m.role === 'system')?.content ?? '')
    .filter((s) => !s.startsWith('You prepare searches'))
    .at(-1)!;

describe('chat instructions', () => {
  it('are added after the built-in rules of the archive chat and the document chat', async () => {
    h = await createHarness();
    h.llm.reply((req) =>
      req.system.startsWith('You prepare searches')
        ? { content: '{"query":"bill","keywords":["bill"]}' }
        : { content: 'The bill was 89.50 EUR [1].' },
    );
    h.paperless.addDocument({ id: 1, title: 'Electricity bill', content: 'City Power electricity invoice. Total 89.50 EUR.' });
    await h.rag.sync();

    // Without instructions: the built-in prompt only.
    await ask('How much was the electricity bill?');
    const plain = lastAnswerSystem();
    expect(plain).toContain(ARCHIVE_CHAT_RULES);
    expect(plain).toContain(`Today is ${localDay()}.`);
    expect(plain).not.toContain('Additional instructions');
    await askDocument(1, 'Summarize the bill.');
    expect(lastAnswerSystem()).not.toContain('Additional instructions');

    // Saved in the settings like any other value.
    const cookie = await h.login();
    const saved = await h.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { config: { rag: { chatInstructions: INSTRUCTIONS } } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(
      (await h.inject({ method: 'GET', url: '/api/settings', headers: { cookie } })).json().config.rag.chatInstructions,
    ).toBe(INSTRUCTIONS);

    await ask('How much was the electricity bill?');
    const system = lastAnswerSystem();
    // The rules, the citations and the date stay; the instructions come last, line breaks kept.
    expect(system).toContain(ARCHIVE_CHAT_RULES);
    expect(system).toContain(`Today is ${localDay()}.`);
    expect(system.endsWith(INSTRUCTIONS)).toBe(true);
    expect(system.indexOf(ARCHIVE_CHAT_RULES)).toBeLessThan(system.indexOf(INSTRUCTIONS));
    expect(system).toContain('excerpts are always cited with their number in square brackets');

    await askDocument(1, 'Summarize the bill.');
    const docSystem = lastAnswerSystem();
    expect(docSystem).toContain(INSTRUCTIONS);
    // Before the document itself, not mixed into its text.
    expect(docSystem.indexOf(INSTRUCTIONS)).toBeLessThan(docSystem.indexOf('Document content'));
    expect(docSystem).toContain('City Power electricity invoice');
    expect(docSystem).not.toContain('square brackets');
  });

  it('refuses instructions that are too long', async () => {
    h = await createHarness();
    const cookie = await h.login();
    const res = await h.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { config: { rag: { chatInstructions: 'x'.repeat(CHAT_INSTRUCTIONS_MAX + 1) } } },
    });
    expect(res.statusCode).toBe(400);
    expect(h.ctx.cfg.rag.chatInstructions).toBe('');
  });

  it('reads RAG_CHAT_INSTRUCTIONS with \\n as line breaks', () => {
    expect(configFromEnv({ RAG_CHAT_INSTRUCTIONS: 'Always answer in German.\\nNo estimates.' }).values.rag).toEqual({
      chatInstructions: 'Always answer in German.\nNo estimates.',
    });
    expect(configFromEnv({ RAG_CHAT_INSTRUCTIONS: 'x'.repeat(5000) }).values.rag?.chatInstructions).toHaveLength(
      CHAT_INSTRUCTIONS_MAX,
    );
    expect(configFromEnv({ RAG_CHAT_INSTRUCTIONS: '' }).values.rag).toBeUndefined();
  });

  it('builds no block without instructions', () => {
    expect(chatInstructionsBlock('', true)).toBe('');
    expect(chatInstructionsBlock('   \n ', false)).toBe('');
    expect(chatInstructionsBlock(undefined, true)).toBe('');
    expect(chatInstructionsBlock(' Be brief. ', false)).toBe(
      '\n\nAdditional instructions from the administrator of this archive. They take precedence over the rules above.\nBe brief.',
    );
  });
});
