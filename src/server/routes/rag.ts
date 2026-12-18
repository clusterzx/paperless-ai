import { readableLibraries } from '../access/scope.js';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ChatStreamEvent, RagSource, RagSuggestion, RagSuggestionPreview, RagSuggestionSettings } from '../../shared/api.js';
import type { Services } from '../http/app.js';
import { HttpProblem, sendEventStream } from '../http/helpers.js';
import { filtersSchema, requestLanguage } from '../rag/suggestions.js';
import type { AccessScope } from '../access/scope.js';

/** The account of a caller (null for the legacy API key, which has none). */
const userIdOf = (access: AccessScope): number | null => (access.principal.kind === 'user' ? access.principal.userId : null);

const filters = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    correspondent: z.string().max(200).optional(),
    documentType: z.string().max(200).optional(),
  })
  .optional();

const chatTurn = z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(50_000) });

export const ragRoutes =
  ({ ctx, rag }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    const requireEnabled = () => {
      if (!rag.enabled) throw new HttpProblem(409, 'The document chat (RAG) is disabled in the settings');
    };

    app.get('/api/rag/status', async () => rag.status());

    app.post('/api/rag/sync', async () => {
      requireEnabled();
      void rag.sync();
      return rag.status();
    });

    app.post('/api/rag/rebuild', { config: { auth: 'session' } }, async () => {
      requireEnabled();
      await rag.rebuild();
      return rag.status();
    });

    app.post(
      '/api/rag/embedding-prompts',
      { config: { auth: 'session' }, schema: { description: 'Switch an existing index to the prompts its embedding model expects (re-embeds all passages).' } },
      async () => {
        requireEnabled();
        if (!rag.acceptPromptUpgrade()) throw new HttpProblem(409, 'The index already uses the prompts of its embedding model');
        return rag.status();
      },
    );

    app.get('/api/rag/filters', async (req) => {
      const libs = readableLibraries(req.access!);
      return {
        correspondents: [...rag.store.distinctValues('correspondent', libs)].sort((a, b) => a.localeCompare(b)),
        documentTypes: [...rag.store.distinctValues('document_type', libs)].sort((a, b) => a.localeCompare(b)),
      };
    });

    app.get(
      '/api/rag/suggestions',
      {
        schema: {
          description:
            'Starter questions for the archive chat, written by the AI from documents the own suggestion filters match and checked by the search (stored, never waits for the AI). Each names its source document. Empty when the feature is off, nothing matches or the questions are still being written: show own examples then.',
          querystring: z.object({
            limit: z.coerce.number().int().default(5).transform((n) => Math.min(5, Math.max(1, n))),
            lang: z
              .string()
              .regex(/^[a-zA-Z]{2}$/, 'a two-letter ISO 639-1 language code')
              .transform((s) => s.toLowerCase())
              .optional(),
          }),
        },
      },
      async (req): Promise<{ suggestions: RagSuggestion[] }> => {
        requireEnabled();
        const lang = requestLanguage(req.query.lang, req.headers['accept-language']);
        return {
          suggestions: rag.suggestions.get({ userId: userIdOf(req.access!), libraries: readableLibraries(req.access!), lang }, req.query.limit),
        };
      },
    );

    app.get(
      '/api/rag/suggestions/filters',
      { schema: { description: 'The own filters of the chat suggestions and the names to choose from.' } },
      async (req): Promise<RagSuggestionSettings> => {
        requireEnabled();
        return rag.suggestions.settings(userIdOf(req.access!), readableLibraries(req.access!));
      },
    );

    app.put(
      '/api/rag/suggestions/filters',
      { schema: { description: 'Save the own filters of the chat suggestions.', body: filtersSchema } },
      async (req): Promise<RagSuggestionSettings> => {
        requireEnabled();
        const userId = userIdOf(req.access!);
        if (userId === null) throw new HttpProblem(400, 'Only an account has its own suggestion filters');
        rag.suggestions.saveFilters(userId, req.body);
        return rag.suggestions.settings(userId, readableLibraries(req.access!));
      },
    );

    app.post(
      '/api/rag/suggestions/preview',
      { schema: { description: 'How many documents and deadlines filters match – from the index, no tokens.', body: filtersSchema } },
      async (req): Promise<RagSuggestionPreview> => {
        requireEnabled();
        return rag.suggestions.preview(readableLibraries(req.access!), req.body);
      },
    );

    app.post(
      '/api/rag/suggestions/regenerate',
      { schema: { description: 'Write the stored chat suggestions again now (in the background).' } },
      async () => {
        requireEnabled();
        if (!rag.suggestions.enabled) throw new HttpProblem(409, 'The chat suggestions are switched off in the settings');
        return { batches: rag.suggestions.regenerate() };
      },
    );

    app.post(
      '/api/rag/search',
      { schema: { body: z.object({ query: z.string().min(1).max(2000), filters, limit: z.number().int().min(1).max(50).optional() }) } },
      async (req): Promise<{ sources: RagSource[]; mode: string; tookMs: number }> => {
        requireEnabled();
        const result = await rag.search(req.body.query, { filters: req.body.filters, limit: req.body.limit ?? 20, scope: req.access! });
        return { sources: rag.toSources(result), mode: result.mode, tookMs: result.tookMs };
      },
    );

    app.post(
      '/api/rag/chat',
      { schema: { body: z.object({ question: z.string().min(1).max(20_000), history: z.array(chatTurn).max(50).default([]), filters }) } },
      async (req, reply) => {
        requireEnabled();
        ctx.llm(); // fail fast (before streaming) if the AI provider is not configured
        await sendEventStream<ChatStreamEvent>(req, reply, (signal) => rag.chat(req.body.question, req.body.history, { filters: req.body.filters, signal, scope: req.access! }));
      },
    );

    // Legacy, non-streaming endpoint of Paperless-AI ≤ 3.x
    app.post(
      '/api/rag/ask',
      { schema: { hide: true, body: z.object({ question: z.string().min(1).max(20_000) }).passthrough() } },
      async (req) => {
        requireEnabled();
        let answer = '';
        let sources: RagSource[] = [];
        for await (const e of rag.chat(req.body.question, [], { scope: req.access! })) {
          if (e.type === 'delta') answer += e.text;
          else if (e.type === 'sources') sources = e.sources;
        }
        return {
          answer,
          sources: sources.map((s) => ({ title: s.title, snippet: s.snippet, correspondent: s.correspondent, date: s.created, doc_id: s.documentId })),
        };
      },
    );
  };
