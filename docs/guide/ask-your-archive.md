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

**A model of its own for the chat:** the background document processing uses the AI provider and model from *Settings → AI provider*. *Settings → Ask your archive* has a switch *Separate AI provider for the chat* (`RAG_CHAT_LLM_ENABLED`): when enabled, the chat (and the single-document chat) and its smart search terms use only the dedicated chat settings (`rag.chat`, with the exact same options and defaults as the main AI settings: provider, model, base URL, API key, Ollama `num_ctx`/`think`/`keep_alive`, custom `extraBody`, Azure `apiVersion`, context window, answer tokens, temperature and timeout). Nothing is inherited from the main AI settings. Environment variables: `RAG_CHAT_LLM_ENABLED`, `RAG_CHAT_AI_PROVIDER`, `RAG_CHAT_MODEL`, `RAG_CHAT_BASE_URL`, `RAG_CHAT_API_KEY`, `RAG_CHAT_TOKEN_LIMIT`, `RAG_CHAT_RESPONSE_TOKENS`, `RAG_CHAT_TEMPERATURE`, `RAG_CHAT_TIMEOUT_SECONDS`, `RAG_CHAT_OLLAMA_CONTEXT_SIZE`, `RAG_CHAT_OLLAMA_THINK`, `RAG_CHAT_OLLAMA_KEEP_ALIVE`, `RAG_CHAT_CUSTOM_EXTRA_BODY`, `RAG_CHAT_AZURE_API_VERSION`. So a fast, inexpensive model can process the documents while a stronger reasoning model answers the questions. The chat has no queue, so *Unload the model when the queue is empty* does not apply to it: with Ollama, *Keep model loaded* (`RAG_CHAT_OLLAMA_KEEP_ALIVE`, e.g. `0`) decides when the chat model leaves memory.

**Chat instructions:** *Settings → Ask your archive → Chat instructions* (`RAG_CHAT_INSTRUCTIONS`) holds your own instructions for the chat and the chat about one document, e.g. "Never give an estimated amount: say that you cannot find it" or "For a balance, look for the line that states it instead of adding up transactions". They are added after the built-in rules (shown under *Built-in rules of the chat*) and take precedence over them for language, tone and format. They never replace them: the excerpts are still cited as [1], [2] and so on, which the chat needs for its source links, and the date of today stays in the prompt. Up to 4000 characters; in the environment variable, `\n` starts a new line.

**Answers that stop in the middle:** an answer can be at most *Answer tokens* long (*Settings → AI provider*, or in the settings of the separate chat provider). A note under the answer says when it reached that limit; ask for the missing part, or raise the limit. With models that think first, the thinking counts too.

**Search instructions:** chat instructions only change how answers are written; the search has run by then. *Settings → Ask your archive → Search instructions* (`RAG_SEARCH_INSTRUCTIONS`) reaches the step before it, where the AI turns the question into a search query and search terms (*Smart search terms*; with them off, only follow-up questions). Use it for what the AI cannot guess about your documents: the words they use ("annual premium", "amount due" instead of "pay"), how they write dates, or that statements close at the end of a month, e.g. "For a balance on a day that is not the end of a month, also add the last day of that month as DD/MM/YYYY and the words closing balance". The instructions come after the built-in rules (shown under *Built-in rules of the search terms*) and may ask for up to 10 search terms; the answer of that step stays the JSON the search reads, and if the AI does not return it, the question is searched as it is. They apply to every question, so keep them general. Up to 4000 characters; in the environment variable, `\n` starts a new line.

**Smart search terms** (on by default, `RAG_QUERY_EXPANSION=false` to disable): before searching, the AI adds a few search terms to the question – synonyms, names and translations into the language of your archive. This costs one short extra AI call per question and noticeably improves the hit rate, especially when you ask in a different language than your documents are written in.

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
