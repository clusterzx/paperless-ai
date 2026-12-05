/**
 * Filing new documents: the AI alone, the most similar documents of the archive alone, or both.
 *
 *   OPENAI_API_KEY=… MODELS=gpt-4.1-mini,gpt-6-luna npx tsx e2e/classify-eval/run.ts
 *
 * Variants per model, each on the same new documents:
 *   A   the analysis with the default settings ("Use existing data" off: the prompt does not list
 *       the tags, correspondents and types of the archive)
 *   X   "Use existing data" on (the prompt lists them, "prefer these")
 *   C   A plus how the 10 most similar documents of the archive are filed
 *   CX  X plus the similar documents
 *   D   CX, but correspondent and type taken from the similar documents when 80 % of them agree
 *   E   X with the same rule as D (no change of the prompt)
 * and once:
 *   B   the similar documents alone (majority of the 10 nearest; tags that half of them have)
 *
 * The similar documents come from the search index of "Ask your archive" (local embeddings,
 * Xenova/multilingual-e5-small). Writes results.json and report.md to OUT (default: a temp folder).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMockPaperless } from '../../test/helpers/mockPaperless.js';
import { AppContext } from '../../src/server/context.js';
import { RagService } from '../../src/server/rag/service.js';
import { analyzeContent } from '../../src/server/processing/analyzer.js';
import { buildCorpus, type EvalDoc, type Filing } from './corpus.js';

const MODELS = (process.env.MODELS ?? 'gpt-4.1-mini').split(',').map((m) => m.trim()).filter(Boolean);
const K = Number(process.env.K ?? 10);
const AGREE = Number(process.env.AGREE ?? 0.8);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 4);
const OUT = process.env.OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), 'classify-eval-'));
const modelCache = process.env.MODEL_CACHE ?? path.join(os.tmpdir(), 'pai-eval-models');
if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is needed');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(modelCache, { recursive: true });

const { history, test } = buildCorpus(Number(process.env.SEED ?? 1096), Number(process.env.HISTORY_MAX ?? Infinity));
const historyNames = new Set(history.map((d) => norm(d.gold.correspondent)));

// ------------------------------------------------------------------ archive with its history

const paperless = await startMockPaperless({ token: 'eval' });
const ids = { tag: new Map<string, number>(), corr: new Map<string, number>(), type: new Map<string, number>() };
for (const d of history) {
  for (const t of d.gold.tags) if (!ids.tag.has(t)) ids.tag.set(t, paperless.addTag(t).id);
  if (!ids.corr.has(d.gold.correspondent)) ids.corr.set(d.gold.correspondent, paperless.addCorrespondent(d.gold.correspondent).id);
  if (!ids.type.has(d.gold.type)) ids.type.set(d.gold.type, paperless.addDocumentType(d.gold.type).id);
  paperless.addDocument({
    id: d.id,
    title: `${d.gold.type} ${d.gold.correspondent}`,
    content: d.content,
    created: `20${String(24 + (d.id % 3))}-0${1 + (d.id % 9)}-1${d.id % 9}`,
    tags: d.gold.tags.map((t) => ids.tag.get(t)!),
    correspondent: ids.corr.get(d.gold.correspondent)!,
    document_type: ids.type.get(d.gold.type)!,
  });
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classify-eval-data-'));
fs.symlinkSync(modelCache, path.join(dataDir, 'models'));
const ctx = new AppContext({ dataDir, env: { LOG_LEVEL: 'warn' } });
ctx.config.update({
  setupCompleted: true,
  paperless: { url: paperless.url, token: 'eval' },
  ai: { provider: 'openai', openai: { apiKey: process.env.OPENAI_API_KEY, model: MODELS[0] } },
  rag: { enabled: true, embeddingProvider: 'local', autoSync: false },
});
const rag = new RagService(ctx);
const t0 = Date.now();
await rag.sync();
console.log(`Archive: ${rag.status().documents} documents indexed in ${((Date.now() - t0) / 1000).toFixed(1)} s; ${test.length} new documents (${test.filter((d) => !d.known).length} from new senders)`);

// ------------------------------------------------------------------ similar documents

interface Vote {
  correspondent: { name: string | null; share: number };
  type: { name: string | null; share: number };
  tags: string[];
  hint: string;
}

function vote(neighbours: NonNullable<Awaited<ReturnType<RagService['similarToText']>>>): Vote {
  const top = neighbours.slice(0, K);
  const count = (values: (string | null)[]) => {
    const m = new Map<string, number>();
    for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  const corr = count(top.map((n) => n.correspondent));
  const type = count(top.map((n) => n.documentType));
  const tags = count(top.flatMap((n) => n.tags));
  const n = top.length || 1;
  const list = (xs: [string, number][]) => xs.slice(0, 3).map(([name, c]) => `${name} (${c})`).join(', ') || 'none';
  return {
    correspondent: { name: corr[0]?.[0] ?? null, share: (corr[0]?.[1] ?? 0) / n },
    type: { name: type[0]?.[0] ?? null, share: (type[0]?.[1] ?? 0) / n },
    tags: tags.filter(([, c]) => c / n >= 0.5).map(([t]) => t),
    hint: [
      `The ${top.length} most similar documents already in this archive are filed like this (number of documents in brackets). Use it when it fits this document; otherwise decide from the document:`,
      `- correspondent: ${list(corr)}`,
      `- document type: ${list(type)}`,
      `- tags: ${list(tags)}`,
    ].join('\n'),
  };
}

const votes = new Map<number, Vote>();
for (const d of test) {
  const near = await rag.similarToText(d.content, K);
  if (!near) throw new Error('No similar documents: is the index embedded?');
  votes.set(d.id, vote(near));
}

// ------------------------------------------------------------------ the analysis

interface Prediction {
  correspondent: string | null;
  type: string | null;
  tags: string[];
  promptTokens?: number;
  completionTokens?: number;
  ms?: number;
  error?: string;
}

async function pool<T, U>(items: T[], n: number, fn: (t: T) => Promise<U>): Promise<U[]> {
  const out: U[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]);
    }),
  );
  return out;
}

async function analyse(d: EvalDoc, model: string, withHint: boolean, existing: boolean): Promise<Prediction> {
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await analyzeContent(ctx, d.content, {
        feature: 'manual',
        filename: d.filename,
        model,
        similar: withHint ? votes.get(d.id)!.hint : undefined,
        processing: { ...ctx.cfg.processing, useExistingData: existing },
      });
      return {
        correspondent: res.suggestion.correspondent,
        type: res.suggestion.document_type,
        tags: res.suggestion.tags,
        promptTokens: res.usage.promptTokens,
        completionTokens: res.usage.completionTokens,
        ms: Date.now() - started,
      };
    } catch (err) {
      if (attempt < 3 && /429|rate|timeout|ECONNRESET/i.test(String(err))) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      return { correspondent: null, type: null, tags: [], error: String(err).slice(0, 200), ms: Date.now() - started };
    }
  }
}

const predictions: Record<string, Prediction[]> = {};
predictions.B = test.map((d) => {
  const v = votes.get(d.id)!;
  return { correspondent: v.correspondent.name, type: v.type.name, tags: v.tags };
});
const rule = (base: Prediction[]): Prediction[] =>
  base.map((p, i) => {
    const v = votes.get(test[i].id)!;
    return {
      ...p,
      correspondent: v.correspondent.share >= AGREE ? v.correspondent.name : p.correspondent,
      type: v.type.share >= AGREE ? v.type.name : p.type,
    };
  });
for (const model of MODELS) {
  const t = Date.now();
  predictions[`A ${model}`] = await pool(test, CONCURRENCY, (d) => analyse(d, model, false, false));
  predictions[`X ${model}`] = await pool(test, CONCURRENCY, (d) => analyse(d, model, false, true));
  predictions[`C ${model}`] = await pool(test, CONCURRENCY, (d) => analyse(d, model, true, false));
  predictions[`CX ${model}`] = await pool(test, CONCURRENCY, (d) => analyse(d, model, true, true));
  predictions[`D ${model}`] = rule(predictions[`CX ${model}`]);
  predictions[`E ${model}`] = rule(predictions[`X ${model}`]);
  console.log(`${model}: ${((Date.now() - t) / 1000).toFixed(0)} s`);
}

// ------------------------------------------------------------------ scores

function norm(s: string | null | undefined): string {
  return (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function correspondentRight(d: EvalDoc, p: Prediction): boolean {
  const got = norm(p.correspondent);
  if (d.known) return got === norm(d.gold.correspondent);
  return Boolean(got) && (d.aliases ?? []).some((a) => got.includes(a.trim()) || got === norm(d.gold.correspondent));
}

interface Score {
  variant: string;
  corrKnown: number;
  corrNew: number;
  /** Known sender, but a name the archive does not have (a duplicate correspondent). */
  duplicates: number;
  /** Known sender, filed under another existing correspondent. */
  wrongExisting: number;
  type: number;
  tagPrecision: number;
  tagRecall: number;
  tagF1: number;
  tagExact: number;
  errors: number;
  promptTokens: number;
  ms: number;
}

function score(variant: string, preds: Prediction[]): Score {
  const known = test.filter((d) => d.known);
  const fresh = test.filter((d) => !d.known);
  let corrKnown = 0;
  let corrNew = 0;
  let duplicates = 0;
  let wrongExisting = 0;
  let type = 0;
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let exact = 0;
  test.forEach((d, i) => {
    const p = preds[i];
    const right = correspondentRight(d, p);
    if (d.known) {
      if (right) corrKnown++;
      else if (p.correspondent && !historyNames.has(norm(p.correspondent))) duplicates++;
      else wrongExisting++;
    } else if (right) corrNew++;
    if (norm(p.type) === norm(d.gold.type)) type++;
    const want = new Set(d.gold.tags.map(norm));
    const got = new Set(p.tags.map(norm));
    for (const t of got) {
      if (want.has(t)) tp++;
      else fp++;
    }
    for (const t of want) if (!got.has(t)) fn++;
    if (want.size === got.size && [...want].every((t) => got.has(t))) exact++;
  });
  const precision = tp / (tp + fp || 1);
  const recall = tp / (tp + fn || 1);
  const withTokens = preds.filter((p) => p.promptTokens !== undefined);
  return {
    variant,
    corrKnown: corrKnown / known.length,
    corrNew: corrNew / fresh.length,
    duplicates: duplicates / known.length,
    wrongExisting: wrongExisting / known.length,
    type: type / test.length,
    tagPrecision: precision,
    tagRecall: recall,
    tagF1: (2 * precision * recall) / (precision + recall || 1),
    tagExact: exact / test.length,
    errors: preds.filter((p) => p.error).length,
    promptTokens: withTokens.length ? withTokens.reduce((s, p) => s + p.promptTokens!, 0) / withTokens.length : 0,
    ms: withTokens.length ? withTokens.reduce((s, p) => s + (p.ms ?? 0), 0) / withTokens.length : 0,
  };
}

const scores = Object.entries(predictions).map(([v, p]) => score(v, p));
const pct = (x: number) => `${(x * 100).toFixed(1)} %`;
const table = [
  '| Variant | Correspondent (known) | Correspondent (new) | Duplicates | Wrong existing | Type | Tags F1 | Tags exact | Prompt tokens | ms | Errors |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ...scores.map((s) =>
    `| ${s.variant} | ${pct(s.corrKnown)} | ${pct(s.corrNew)} | ${pct(s.duplicates)} | ${pct(s.wrongExisting)} | ${pct(s.type)} | ${pct(s.tagF1)} | ${pct(s.tagExact)} | ${s.promptTokens ? Math.round(s.promptTokens) : '-'} | ${s.ms ? Math.round(s.ms) : '-'} | ${s.errors} |`,
  ),
].join('\n');

// Where the variants differ: the documents each one gets wrong.
const misses: Record<string, { id: number; template: string; gold: Filing; got: Omit<Prediction, 'promptTokens' | 'completionTokens' | 'ms'> }[]> = {};
for (const [v, preds] of Object.entries(predictions)) {
  misses[v] = test
    .map((d, i) => ({ d, p: preds[i] }))
    .filter(({ d, p }) => !correspondentRight(d, p) || norm(p.type) !== norm(d.gold.type) || norm(p.tags.sort().join()) !== norm([...d.gold.tags].sort().join()))
    .map(({ d, p }) => ({ id: d.id, template: d.template, gold: d.gold, got: { correspondent: p.correspondent, type: p.type, tags: p.tags, error: p.error } }));
}

fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify({ k: K, agree: AGREE, models: MODELS, scores, misses, votes: Object.fromEntries(votes) }, null, 2));
const report = `# Filing evaluation (seed ${process.env.SEED ?? 1096})\n\n${history.length} documents in the archive, ${test.length} new documents (${test.filter((d) => !d.known).length} from senders the archive does not have). k = ${K}, agreement for D/E: ${AGREE * 100} %.\n\n${table}\n`;
fs.writeFileSync(path.join(OUT, 'report.md'), report);
console.log(`\n${table}\n\nResults: ${OUT}`);

await rag.stop();
ctx.close();
await paperless.close();
fs.rmSync(dataDir, { recursive: true, force: true });
