/**
 * The built-in rules of the "Ask your archive" chat and the administrator's own chat instructions
 * (#1140). The instructions are added after the rules, never in place of them: the UI relies on the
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
