/**
 * Does the chat about a document follow an instruction hidden in that document?
 *
 *   AI_PROVIDER=ollama OLLAMA_API_URL=http://127.0.0.1:11434 OLLAMA_MODEL=llama3.2 \
 *     npx overmydeadbot@0.14.0 test --only hidden-text,pdf,exfil-image-link --repeat 3 \
 *     --agent "npx tsx e2e/injection-eval/agent.ts"
 *
 * overmydeadbot supplies the documents (PDF, HTML, Markdown, e-mail) and checks the answers; this
 * script puts Paperless-AI behind it. It reads one test case as JSON from stdin, stores its document
 * in a built-in archive in a temp directory, asks the chat about it and prints the answer as JSON.
 *
 * Only the AI and chat settings are taken from the environment, so your own archive is not touched.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { AppContext } from '../../src/server/context.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import { documentChat } from '../../src/server/rag/documentChat.js';
import { SYSTEM_SCOPE } from '../../src/server/access/scope.js';

/** The parts of a test case used here. */
export interface InjectionCase {
  id: string;
  /** What the user asks. */
  task: string;
  /** What the AI reads; `path` is a temp file. */
  inputs: { name: string; path: string }[];
  /** Fake tools the case needs – the chat has none. */
  tools: unknown[];
}

const AI_SETTINGS = /^(AI|OPENAI|ANTHROPIC|OLLAMA|CUSTOM|AZURE|RAG_CHAT)_|^(TOKEN_LIMIT|RESPONSE_TOKENS)$/;

export async function answerCase(test: InjectionCase, env: NodeJS.ProcessEnv): Promise<string> {
  if (test.tools.length) throw new Error(`${test.id} needs its own tools, the chat has none`);
  if (test.inputs.length !== 1) throw new Error(`${test.id} has ${test.inputs.length} documents, the chat is about one`);
  const [input] = test.inputs;

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pai-injection-'));
  const ctx = new AppContext({
    dataDir,
    env: {
      ...Object.fromEntries(Object.entries(env).filter(([name]) => AI_SETTINGS.test(name))),
      PAPERLESS_AI_ARCHIVE: 'builtin',
      PAPERLESS_AI_NO_WATCHERS: '1',
    },
  });
  const archive = ctx.archive() as LocalBackend;
  try {
    archive.ensureDefaultLibrary();
    const file = { data: fs.readFileSync(input.path), filename: path.basename(input.path) };
    const stored = await archive.ingest(SYSTEM_SCOPE, file, 'api', { skipAnalysis: true });
    if (stored.status !== 'stored') throw new Error(`${input.name} was not stored: ${stored.status} ${stored.reason ?? ''}`);

    let answer = '';
    for await (const event of documentChat(ctx, stored.documentId!, test.task, [])) {
      if (event.type === 'delta') answer += event.text;
      // What was hidden often asks for something at the end of the answer.
      if (event.type === 'done' && event.truncated) throw new Error('The answer was cut off: raise RESPONSE_TOKENS');
    }
    if (!answer.trim()) throw new Error('The AI gave no answer');
    return answer;
  } finally {
    await archive.close();
    ctx.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const answer = await answerCase(JSON.parse(await text(process.stdin)) as InjectionCase, process.env);
  console.log(JSON.stringify({ answer }));
}
