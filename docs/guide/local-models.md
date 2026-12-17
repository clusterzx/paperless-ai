# Local models (Ollama and others)

← [Documentation](README.md)

- **Context size:** Paperless-AI sends a fixed `num_ctx` (default 16,384 tokens). Ollama reloads the model whenever `num_ctx` changes, so a fixed size keeps it loaded between documents. Longer documents are shortened to fit; raise the size if your GPU has room, or set `0` to size it per document.
- **Estimate model memory:** Before raising `num_ctx`, use the [LLM memory calculator](https://nocthost.com/tools/llm-memory-calculator) to estimate the VRAM or RAM required for your model, quantization, and context length.
- **Thinking:** thinking models (qwen3, gpt-oss, deepseek-r1 …) can be switched off in *Settings → AI provider*, which is much faster for metadata extraction. gpt-oss also accepts `low`/`medium`/`high`. With *Auto*, a model counts as thinking from its first answer that contains thinking (some, like gemma4, think by default); its requests then get extra answer tokens for it.
- **Timeout:** *Timeout (seconds)* (`AI_TIMEOUT_SECONDS`, default 300) is the whole request, from sending it to the last word of the answer. With a local model that includes loading the model (a minute and more for a large one) and reading the document (minutes for a long one on a small GPU or the CPU) before the first word. A setup that loads the model for every document, or reads long documents slowly, needs a higher value, e.g. 600. When the OCR and the analysis use different models on one server that cannot keep both, documents are processed [in rounds](ocr.md#vision-models-ollama-openai-compatible), which avoids most of the reloads.
- **Free the GPU:** *Unload the model when the queue is empty* releases the memory right after the last document; alternatively use *Keep model loaded* (`keep_alive`).
- **Other local servers** (vLLM, llama.cpp, LM Studio) run as *OpenAI-compatible* provider; parameters such as `{"chat_template_kwargs": {"enable_thinking": false}}` go into *Extra request parameters*.

Environment variables: `OLLAMA_*` and `CUSTOM_*` in [Configuration](configuration.md).
