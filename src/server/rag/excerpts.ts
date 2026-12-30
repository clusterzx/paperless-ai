/**
 * The text of a document in the context of an archive question: the passages chosen for it, joined
 * in document order, and more passages of the same document when the token budget has room.
 */
import { estimateTokens } from '../ai/tokens.js';
import { foldWord } from '../archive/words.js';
import { stem } from './text.js';

export interface Passage {
  idx: number;
  text: string;
}

/** The longest end of `a` that `b` starts with (the overlap the chunker puts between two passages). */
function overlapLength(a: string, b: string): number {
  for (let n = Math.min(300, a.length, b.length); n >= 20; n--) {
    if (a.endsWith(b.slice(0, n))) return n;
  }
  return 0;
}

/** Passages in document order: neighbours joined without their overlap, gaps marked with "…". */
export function joinPassages(passages: Passage[]): string {
  const sorted = [...passages].sort((a, b) => a.idx - b.idx);
  let text = '';
  let prev: Passage | null = null;
  for (const p of sorted) {
    if (!prev) text = p.text;
    else if (p.idx === prev.idx + 1) text += p.text.slice(overlapLength(prev.text, p.text));
    else text += `\n…\n${p.text}`;
    prev = p;
  }
  return text;
}

/** Stems of the search terms, as the keyword search compares them: without accents. */
export function termStems(terms: string[]): string[] {
  return [...new Set(terms.map((t) => foldWord(t.length >= 4 && !/^\d+$/.test(t) ? stem(t) : t)))];
}

/**
 * The passages of a document that fit into `maxTokens`: all of them when the whole document fits,
 * otherwise the ones already chosen plus further passages - those containing more of the search
 * terms first, then those next to a chosen one, then in document order.
 */
export function morePassages(all: Passage[], chosen: Passage[], stems: string[], maxTokens: number): Passage[] {
  if (estimateTokens(joinPassages(all)) <= maxTokens) return all;
  const have = new Set(chosen.map((p) => p.idx));
  const near = (idx: number) => have.has(idx - 1) || have.has(idx + 1);
  const ranked = all
    .filter((p) => !have.has(p.idx))
    .map((p) => {
      const text = foldWord(p.text);
      return { p, hits: stems.filter((s) => text.includes(s)).length };
    })
    .sort((a, b) => b.hits - a.hits || Number(near(b.p.idx)) - Number(near(a.p.idx)) || a.p.idx - b.p.idx);
  const picked = [...chosen];
  // Counted without the overlap a neighbour saves, so the joined text never exceeds the limit.
  let used = estimateTokens(joinPassages(chosen));
  for (const { p } of ranked) {
    const cost = estimateTokens(p.text) + 2;
    if (used + cost > maxTokens) continue;
    picked.push(p);
    used += cost;
  }
  return picked;
}
