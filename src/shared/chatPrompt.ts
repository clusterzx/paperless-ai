/**
 * The built-in rules of the "Ask your archive" chat and the administrator's own chat instructions
 * (#1140), and the rules and search instructions of the step before the search (#1149). The instructions are added after the rules, never in place of them: the UI relies on the
 * citations [n], and the date of today stays in the prompt. Used on the server (prompt) and in the
 * settings (to show the rules the instructions add to).
 */

/** Longest chat instructions (characters). */
export const CHAT_INSTRUCTIONS_MAX = 4000;

export const ARCHIVE_CHAT_RULES = `- Answer ONLY with information from the numbered document excerpts provided with the question. Do not invent facts.
- Cite the excerpts you used with their number in square brackets directly after the statement, e.g. [1] or [2][3].
- If the excerpts do not contain the answer, say so clearly. If they only partially answer it, answer that part and say what is missing.
- The excerpts come from the best-matching documents only, not from the whole archive. For questions about how many documents there are, use the "Archive facts" (exact numbers from Paperless) when provided; without them, say that you can only count the documents in the excerpts and that the archive may contain more.
- List or sum up only what the excerpts show; mention that the list may be incomplete when the question asks for all documents.
- Answer in the language of the user's question. Be concise and precise: quote exact amounts, dates, numbers and names.
- Use Markdown (lists, bold, tables) when it improves readability.`;

/**
 * The instructions as a block at the end of a system prompt, or '' without any. They take precedence
 * over the general rules (language, tone, format), except for the citations the UI needs.
 */
export function chatInstructionsBlock(instructions: string | undefined, citations: boolean): string {
  const text = (instructions ?? '').trim().slice(0, CHAT_INSTRUCTIONS_MAX);
  if (!text) return '';
  const precedence = citations
    ? 'They take precedence over the rules above, except that excerpts are always cited with their number in square brackets.'
    : 'They take precedence over the rules above.';
  return `\n\nAdditional instructions from the administrator of this archive. ${precedence}\n${text}`;
}

/** Longest search instructions (characters). */
export const SEARCH_INSTRUCTIONS_MAX = 4000;
/** Most search terms the search takes from the step before it. */
export const MAX_SEARCH_KEYWORDS = 10;

/**
 * The built-in rules of the step before the search (smart search terms): the AI turns the question
 * into a standalone query and search terms. `followUp`: the question continues a conversation.
 */
export function searchTermRules(followUp: boolean): string {
  return `Return JSON {"query": string, "keywords": string[]}:
- "query": the question as a standalone question${followUp ? ' (resolve references to the conversation: names, dates, topics)' : ''}, in the language of the question.
- "keywords": 3 to 8 short search terms that are likely to appear in matching documents: important nouns, names, synonyms and, if the archive language differs from the question, translations into the archive language. No dates in natural language, no filler words.`;
}

/**
 * The administrator's search instructions (#1149) as a block at the end of the search-term prompt,
 * or '' without any. They come after the built-in rules and may ask for more search terms (up to
 * MAX_SEARCH_KEYWORDS), but the answer stays the JSON object the search reads.
 */
export function searchInstructionsBlock(instructions: string | undefined): string {
  const text = (instructions ?? '').trim().slice(0, SEARCH_INSTRUCTIONS_MAX);
  if (!text) return '';
  return `\n\nAdditional instructions from the administrator of this archive. They take precedence over the rules above (you may return up to ${MAX_SEARCH_KEYWORDS} keywords), but the answer is always the JSON object described above.\n${text}`;
}
