/**
 * #1149: the administrator's own search instructions, added after the built-in rules of the step
 * that turns a question into search terms (smart search terms). The chat instructions (#1140) only
 * reach the answer; these reach what is searched.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatStreamEvent, RagSource } from '../../src/shared/api.js';
import {
  CHAT_INSTRUCTIONS_MAX,
  MAX_SEARCH_KEYWORDS,
  SEARCH_INSTRUCTIONS_MAX,
  searchInstructionsBlock,
  searchTermRules,
} from '../../src/shared/chatPrompt.js';
import { configFromEnv } from '../../src/server/config/legacy.js';
import { createHarness, parseSsePayload, type Harness } from '../helpers/appHarness.js';

let h: Harness;
afterEach(async () => {
  await h?.close();
});

const SEARCH =
  'For a balance on a day that is not the end of a month, also add the last day of that month as DD/MM/YYYY.\nAdd "closing balance".';
const CHAT = 'Never give an estimated amount.';

type Message = { role: string; content: string };
const messagesOf = (r: { body?: Record<string, unknown> }) => (r.body?.messages as Message[]) ?? [];
const systemOf = (r: { body?: Record<string, unknown> }) => messagesOf(r).find((m) => m.role === 'system')?.content ?? '';
const isSearchStep = (r: { body?: Record<string, unknown> }) => systemOf(r).startsWith('You prepare searches');
/** The requests of the search step and of the answer, in order. */
const requests = () => {
  const all = h.llm.chatRequests();
  return { search: all.filter(isSearchStep), answer: all.filter((r) => !isSearchStep(r)) };
};
const tokensOf = (r: { body?: Record<string, unknown> }) => Number(r.body?.max_tokens ?? r.body?.max_completion_tokens);

async function ask(question: string, history: { role: 'user' | 'assistant'; content: string }[] = []) {
  const res = await h.inject({
    method: 'POST',
    url: '/api/rag/chat',
    headers: h.apiKeyHeaders(),
    payload: { question, history },
  });
  expect(res.statusCode, res.body).toBe(200);
  const events = parseSsePayload(res.body) as ChatStreamEvent[];
  expect(events.filter((e) => e.type === 'done')).toHaveLength(1);
  return events;
}

describe('search instructions', () => {
  it('are added after the built-in rules of the search step, not to the answer', async () => {
    h = await createHarness();
    let keywords = ['Example Bank', 'balance'];
    h.llm.reply((req) =>
      req.system.startsWith('You prepare searches')
        ? { content: JSON.stringify({ query: 'Balance of the Example Bank account on 29/05/2026', keywords }) }
        : { content: 'The closing balance on 31/05/2026 was 4,210.55 [1].' },
    );
    h.paperless.addDocument({
      id: 1,
      title: 'Example Bank statement May 2026',
      content: 'Example Bank account statement. Transactions of May 2026. CLOSING BALANCE AT 31/05/2026 4,210.55',
    });
    h.paperless.addDocument({
      id: 2,
      title: 'Example Bank new terms',
      content: 'Example Bank informs you about new terms and conditions for your account.',
    });
    await h.rag.sync();
    const cookie = await h.login();

    // Without instructions: the built-in rules only, the usual room for the answer.
    await ask('What was the balance of my Example Bank account on 29 May 2026?');
    const before = requests().search.at(-1)!;
    expect(systemOf(before)).toContain(searchTermRules(false));
    expect(systemOf(before)).not.toContain('Additional instructions');
    expect(tokensOf(before)).toBe(250);

    // Saved in the settings like the chat instructions.
    const saved = await h.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { config: { rag: { searchInstructions: SEARCH, chatInstructions: CHAT } } },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(
      (await h.inject({ method: 'GET', url: '/api/settings', headers: { cookie } })).json().config.rag.searchInstructions,
    ).toBe(SEARCH);

    keywords = ['Example Bank', '29/05/2026', '31/05/2026', '01/06/2026', 'closing balance'];
    const events = await ask('What was the balance of my Example Bank account on 29 May 2026?');
    const { search, answer } = requests();
    const prompt = systemOf(search.at(-1)!);
    // The rules and the JSON format stay; the instructions come last, line breaks kept.
    expect(prompt).toContain(searchTermRules(false));
    expect(prompt.endsWith(SEARCH)).toBe(true);
    expect(prompt.indexOf(searchTermRules(false))).toBeLessThan(prompt.indexOf(SEARCH));
    expect(prompt).toContain(`up to ${MAX_SEARCH_KEYWORDS} keywords`);
    expect(prompt).toContain('the answer is always the JSON object described above');
    expect(prompt).not.toContain(CHAT);
    expect(tokensOf(search.at(-1)!)).toBe(400);
    // The answer gets the chat instructions, not the search instructions.
    const answerPrompt = systemOf(answer.at(-1)!);
    expect(answerPrompt).toContain(CHAT);
    expect(answerPrompt).not.toContain(SEARCH);
    // The search terms reached the search: the statement with the closing balance is the first source.
    const sources = events.find((e) => e.type === 'sources') as { sources: RagSource[] } | undefined;
    expect(sources?.sources[0]?.documentId).toBe(1);
    expect(messagesOf(answer.at(-1)!).at(-1)?.content).toContain('CLOSING BALANCE AT 31/05/2026');
  });

  it('reach follow-up questions as well, and take up to 10 search terms', async () => {
    h = await createHarness({ config: { rag: { queryExpansion: false, searchInstructions: SEARCH } } });
    const twelve = Array.from({ length: 12 }, (_, i) => `term${i + 1}`);
    h.llm.reply((req) =>
      req.system.startsWith('You prepare searches')
        ? { content: JSON.stringify({ query: 'standalone', keywords: twelve }) }
        : { content: 'Answer [1].' },
    );
    h.paperless.addDocument({ id: 1, title: 'Note', content: 'A note about term1 and term2 for the test.' });
    await h.rag.sync();

    // Smart search terms off: a first question does not run the step at all.
    await ask('What does the note say?');
    expect(requests().search).toHaveLength(0);
    // A follow-up question does, with the instructions and the conversation rule.
    await ask('And the other one?', [
      { role: 'user', content: 'What does the note say?' },
      { role: 'assistant', content: 'It is about term1 [1].' },
    ]);
    const { search } = requests();
    expect(search).toHaveLength(1);
    expect(systemOf(search[0])).toContain(searchTermRules(true));
    expect(systemOf(search[0]).endsWith(SEARCH)).toBe(true);

    const analysis = await h.rag.analyzeQuery('What does the note say?');
    expect(analysis.keywords).toEqual(twelve.slice(0, MAX_SEARCH_KEYWORDS));
  });

  it('fall back to the question when the instructions break the JSON answer', async () => {
    h = await createHarness({ config: { rag: { searchInstructions: 'Answer in prose, not JSON.' } } });
    h.llm.reply((req) =>
      req.system.startsWith('You prepare searches') ? { content: 'Sure, I would search for the bank.' } : { content: 'Answer.' },
    );
    const analysis = await h.rag.analyzeQuery('Where is the bank statement?');
    expect(analysis).toEqual({ query: 'Where is the bank statement?', keywords: [] });
  });

  it('refuses instructions that are too long and reads RAG_SEARCH_INSTRUCTIONS with \\n as line breaks', async () => {
    h = await createHarness();
    const cookie = await h.login();
    const res = await h.inject({
      method: 'PUT',
      url: '/api/settings',
      headers: { cookie },
      payload: { config: { rag: { searchInstructions: 'x'.repeat(SEARCH_INSTRUCTIONS_MAX + 1) } } },
    });
    expect(res.statusCode).toBe(400);
    expect(h.ctx.cfg.rag.searchInstructions).toBe('');

    expect(configFromEnv({ RAG_SEARCH_INSTRUCTIONS: 'Dates as DD/MM/YYYY.\\nAdd "closing balance".' }).values.rag).toEqual({
      searchInstructions: 'Dates as DD/MM/YYYY.\nAdd "closing balance".',
    });
    expect(configFromEnv({ RAG_SEARCH_INSTRUCTIONS: 'x'.repeat(5000) }).values.rag?.searchInstructions).toHaveLength(
      SEARCH_INSTRUCTIONS_MAX,
    );
    expect(configFromEnv({ RAG_SEARCH_INSTRUCTIONS: '' }).values.rag).toBeUndefined();
    expect(SEARCH_INSTRUCTIONS_MAX).toBe(CHAT_INSTRUCTIONS_MAX);
  });

  it('builds no block without instructions', () => {
    expect(searchInstructionsBlock('')).toBe('');
    expect(searchInstructionsBlock('  \n ')).toBe('');
    expect(searchInstructionsBlock(undefined)).toBe('');
    expect(searchInstructionsBlock(' Add "total". ')).toBe(
      `\n\nAdditional instructions from the administrator of this archive. They take precedence over the rules above (you may return up to ${MAX_SEARCH_KEYWORDS} keywords), but the answer is always the JSON object described above.\nAdd "total".`,
    );
  });
});
