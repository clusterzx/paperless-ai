# Ask your archive

← [Documentation](README.md)

*Ask your archive* answers questions in plain language over all documents: a hybrid keyword and vector search, streamed answers with cited sources, exact numbers from the archive for “how many …?” questions, and a search mode without AI costs. *Settings → Ask your archive* turns it on and chooses the embeddings.

## Choosing embeddings

| Option | Notes |
| --- | --- |
| **Local** (default) | `Xenova/multilingual-e5-small` (~120 MB, downloaded once to `data/models`), 100+ languages incl. cross-lingual search, runs on the CPU in a worker thread (≈ 0.5 GB RAM while indexing, released after 5 minutes idle) |
| Ollama | e.g. `nomic-embed-text`, `bge-m3`, `mxbai-embed-large` (`ollama pull …`) |
| OpenAI / OpenAI-compatible / Azure | e.g. `text-embedding-3-small` |
| None | keyword search only (BM25) – smallest footprint |

**A server of its own for the embeddings:** *Embedding server* and its *API key* (`RAG_EMBEDDING_BASE_URL`, `RAG_EMBEDDING_API_KEY`) send the embeddings somewhere else than the analysis and the chat, e.g. a small embedding model on a second llama.cpp or Ollama next to a large model for the analysis. Empty, the address and key of the AI provider are used. Changing only the server embeds nothing again: the same model gives the same vectors.

Changing the embedding model re-embeds the passages automatically; the keyword search keeps working meanwhile.

**When documents are indexed:** every 15 minutes (at :07, :22, :37 and :52) and when the processing queue is empty. A document the AI is still to analyse is indexed afterwards, so it is embedded once, with the title and tags the AI gave it. Each passage is embedded together with the title, correspondent, document type, tags and date of its document, so a change of these embeds the document again; a change of anything else (a note, a custom field, the processed tag) does not.

## Embedding prompts

Many embedding models expect a prompt in front of questions and passages. *Settings → Ask your archive* has a field for each: `{query}` stands for the question, `{text}` for the passage and `{title}` for the document title; without a placeholder the text is appended. A bare `{query}` or `{text}` means no prompt.

Left empty, these models get their prompts automatically – each found more with them in both a pure vector search and the complete search of Paperless-AI (German/English test archive): **e5** (`query: ` / `passage: `), **mxbai-embed-large**, **snowflake-arctic-embed** v1/v1.5 and **Qwen3-Embedding**. The built-in local model keeps its prompts as before. *nomic-embed-text*, *EmbeddingGemma*, *snowflake-arctic-embed2* and *e5-…-instruct* get none automatically – the complete search did not get better with them; set them yourself if you like, e.g. EmbeddingGemma `task: search result | query: {query}` and `title: none | text: {text}`.

An index built before this existed keeps working unchanged after an update. If its model now has automatic prompts, the settings offer to switch – all passages are embedded again.

Memory: the vector index keeps one byte per dimension and passage in RAM (a document has about one passage per 1,000 characters) – e.g. 100,000 passages need ≈ 40 MB with the local model (384 dimensions) and ≈ 155 MB with `text-embedding-3-small` (1,536 dimensions).

**Smart search terms** (on by default, `RAG_QUERY_EXPANSION=false` to disable): before searching, the AI adds a few search terms to the question – synonyms, names and translations into the language of your archive. This costs one short extra AI call per question and noticeably improves the hit rate, especially when you ask in a different language than your documents are written in.

**Suggested questions** (off by default): the chat page shows starter questions that the AI wrote from your archive – about your correspondents, your recent documents and, with the calendar on, upcoming dates – instead of the general examples. They cost tokens, so they are opt-in (*Settings → Ask your archive*):

- One AI request (about 1–2k input tokens) writes ten questions per language and per set of libraries. Users who can read the same libraries share them.
- The questions are kept and written again only when the overview of the archive changed – at most every 6 hours, at least every 7 days so that upcoming dates stay current. Comparing the overview costs no tokens; tagging old documents changes nothing.
- Opening the chat never waits for the AI. Until the questions are ready, the general examples are shown.
- *Regenerate suggestions now* writes them again at once. The tokens are listed under the usage feature `suggestions`.
- Apps fetch them with [`GET /api/rag/suggestions`](api.md#chat-suggestions).

Retrieval quality, measured with `npx tsx e2e/rag-eval/run.ts` (49 German/English documents, 27 questions in both languages; “hit@k” = the right document is among the first k sources the AI sees):

| Retrieval | hit@1 | hit@3 | hit@5 |
| --- | --- | --- | --- |
| Keyword only | 56 % | 70 % | 70 % |
| Hybrid, local model | 81 % | 89 % | 93 % |
| Hybrid, local model + smart search terms (`qwen2.5:3b` via Ollama) | 85 % | **100 %** | **100 %** |

**Documents per answer** and **Context budget** decide what the AI reads. Every document found first gets its best passages (short documents completely). The budget left over then goes to the best documents: the whole document when it fits, otherwise more of its passages, those with the search terms first. A larger budget therefore helps with long documents such as annual bills of several pages, at the cost of more input tokens per question. Up to version 4.8.1 every document gave the AI at most three passages, so a larger budget changed nothing.

Answers fully correct, measured on a German test archive (170 household documents with about 1,900 passages, 77 questions such as comparisons of annual bills; local embeddings, answers graded blind):

| Context budget | `gpt-4.1-mini` up to 4.8.1 | `gpt-4.1-mini` now | `gpt-4o-mini` up to 4.8.1 | `gpt-4o-mini` now | Input tokens per question |
| --- | --- | --- | --- | --- | --- |
| 8,000 (default) | 80 % | 84 % | 74 % | 75 % | +21 % |
| 24,000 | 80 % | **95 %** | 74 % | **88 %** | ≈ 3.3× |
