# OCR

← [Documentation](README.md)

*Settings → OCR* turns OCR on. The modes:

- **No text or poor text** (recommended): before the AI analysis, documents without text or with garbled text (text-quality score below 50) are read with OCR.
- **Only documents without text**: for archives where Paperless' own OCR is fine.
- **Every document**: best text for every document, costs time per document.
- **Manual**: only from the *OCR* page or the API (`POST /api/ocr/run`). The documents are analyzed by the AI afterwards; with `"analyze": false` in the request only the OCR runs, and title, tags and the other metadata stay as they are.

The OCR text replaces the text in Paperless only when its text-quality score is higher than that of the existing text – a clean text layer of a digital PDF or well-read print is never replaced by a weaker OCR result (e.g. of handwriting); the AI then analyses the existing text, too. On the *OCR* page you can compare both texts and save the OCR text anyway.

- **Speed:** on a 4-core CPU an A4 page takes about 1–2 s (*Balanced*); *Accurate* reads small print better but is slow without a GPU. PP-OCRv6 *tiny* is about twice as fast (see below).
- **Memory:** reading a document with several pages takes at most about 1 GB with *Balanced*, about 3 GB with *Accurate* and about 1.3 GB with PP-OCRv6 *medium* (measured on a 4-core CPU with dense A4 pages). For the two large variants the memory goes back after each page, which makes them about a fifth slower. On a machine with little memory (a NAS, a container with a memory limit) use *Balanced* or PP-OCRv6 *small*/*tiny*: when the OCR runs out of memory, the system ends it and the document fails with *OCR worker exited unexpectedly (SIGKILL)*.
- **GPU memory:** on the GPU the OCR models are unloaded after each document (*Unload the OCR models: Automatic*), so a local model (Ollama, llama.cpp …) on the same GPU gets all of the memory back. Without such a model choose *After 10 idle minutes*.
- **Models** are stored in `data/models/paddleocr` and downloaded once, pinned to a fixed version; behind a proxy or offline set `HF_ENDPOINT` to a Hugging Face mirror. ONNX Runtime telemetry is switched off.

## The OCR page

*OCR* lists every document with the quality of its text. The tabs (*Needs OCR*, *No text*, *Poor*, *Fair*, *Good*, *OCR done*, *Failed*, *All*) split the list; inside a tab:

- **The column headers sort and filter**, as a spreadsheet does. *ID* sorts at once (a second click turns the order round); *Title*, *Text quality* and *OCR* open a small menu with what the column sorts and filters by:
  - *Title*: sort by title, document date or pages; filter by correspondent, document type and tag.
  - *Text quality*: sort by score; filter by a score range.
  - *OCR*: sort by the date of the OCR run, improvement by OCR (score after minus score before), confidence, characters found or duration; filter by OCR result (*Text replaced*, *Original kept*, *Failed*, *Reverted*, *Not read yet*), confidence below a value, OCR model, device (CPU, CUDA …) and searchable PDF.
- Each sort starts with what needs a look first: the worst text, the oldest document, the biggest gain, the least confidence. Documents without the value (not read yet) come last. The arrow in a header shows the sort, the funnel a filter of that column.
- Active filters are shown as chips above the list, each with × to remove it. A click on a correspondent, type or tag in the list filters by it. With filters, the tabs count only the documents that match them.
- Tab, sort, filters and page size are remembered in the browser.
- **All at once:** tick all documents on the page, then *Select all N* to run OCR for everything the list shows with its filters, for example all *Original kept* again after switching to another model (at most 5,000 per run).
- The OCR model (e.g. *PP-OCRv6 small*, or the vision model) is stored with each new result; older results show none.
- Correspondent, type and tags come from the archive with the check of the text quality: when the page is opened and the last check is older than 6 hours, or with *Re-check text quality*. Changes made in Paperless-AI (analysis, bulk edit, document page) show at once, changes made in Paperless-ngx with the next check.
- **API:** `GET /api/ocr/documents` takes `sort` (`score`, `id`, `title`, `created`, `pages`, `ocr`, `improvement`, `confidence`, `chars`, `duration`), `order` (`asc`, `desc`) and the filters `result` (`replaced`, `kept`, `failed`, `reverted`, `none`), `confidenceBelow` (percent), `scoreMin`, `scoreMax`, `provider`, `model`, `pdf` (`yes`, `no`), `correspondent`, `documentType` and `tag` (ids, comma-separated). The answer has `facets` (the values that occur) and, with filters, `filteredCounts` per tab. `POST /api/ocr/run` with `{"query": {…}}` reads all documents that match the same tab, search and filters.

## Vision models (Ollama, OpenAI-compatible)

Instead of PaddleOCR, a vision language model on another server can read the documents: *Settings → OCR → Engine → Vision model*. That helps when Paperless-AI runs on a small machine and a stronger one serves models, and with scans PaddleOCR reads poorly (old fonts, bad copies).

- **Provider:** *Ollama* (address like `http://ollama:11434`) or an *OpenAI-compatible API* (address with `/v1`, e.g. vLLM, LM Studio, llama.cpp, OpenRouter or OpenAI; with an API key if the server needs one).
- **Model:** one that reads images, e.g. `glm-ocr`, `qwen2.5vl`, `minicpm-v`. Models made for OCR often want their own short instruction (*Instruction*, e.g. `Text Recognition:` for glm-ocr); empty means "transcribe the page exactly, nothing else".
- *Test with a sample page* sends a printed A4 page at the size real pages get and shows what the model read.
- **Used everywhere documents are read:** the automatic OCR before the analysis, *Documents → OCR* and *OCR → Run OCR* all use the chosen engine. With the mode *Every document*, every page of every new document goes to the model; *No text or poor text* is usually the better choice.
- Every page is sent as an image (PNG), one after the other, its longest side at most *Max. page size* (default 2200 px).
- **Text per page:** a page may produce up to *Max. text per page* tokens of text (default 4,096, enough for a dense A4 page). A text cut off there is kept as it is, and the log names the limit (`the text of a page was cut off at 4096 tokens`). Dense pages such as registers, tables or small print may need 8,192. On Ollama the context grows with a higher limit (14,336 tokens at 2200 px with 8,192), which needs more GPU memory; a model that writes more per page also needs more time, so raise *Time per page* along with it.
- **Context on Ollama:** the page requests ask for a context (`num_ctx`) large enough for the image of an A4 page at the size limit and the text of a dense page: 8,192 tokens at 2200 px, 6,144 at 1300 px (with a *Max. text per page* above 4,096, room for all of it). Ollama's own default (often 4096) would cut off dense pages, and much more only costs GPU memory, more so with `OLLAMA_NUM_PARALLEL` above 1. The value follows the size limit, not each page, so Ollama does not load the model again between documents. When the analysis uses the same model on the same server with a fixed *Context size*, the page requests take that value if it is large enough, so that switching between OCR and analysis does not reload the model. An `OLLAMA_CONTEXT_LENGTH` on the server is overridden; other applications that use the same model with another context make Ollama reload it.
- **OpenAI-compatible servers with a small context** (vLLM, llama.cpp): when the server refuses the request because image and token limit do not fit, it is sent again without the token limit, and if the image alone is too large, smaller (see below).
- **Too little GPU memory:** when the model runs out of memory on a page, or stops without a complete answer, the page is sent again a quarter smaller, down to 1000 px, and the following pages go out at the size that worked, with a context to match (until a restart: after a short shortage, for example while the analysis model was still loaded, the pages stay smaller until then). The test shows the size to set. When the OCR model and the analysis model share one GPU, they are loaded in turn (see the next point): glm-ocr on a 12 GB card reads pages up to about 1800 px, and long documents may need a longer timeout under *Settings → AI provider*.
- **OCR and analysis on one server take turns in rounds:** when the vision model and a different analysis model run on the same server (same host and port, Ollama or OpenAI-compatible), a server that cannot keep both in memory would load one of them for every document. Paperless-AI asks Ollama after an analysis (`/api/ps`) whether the vision model is still loaded. If it is, both fit, and every document is read and analysed in one go. If Ollama unloaded it, Paperless-AI reads all waiting documents first, also those that arrive meanwhile, and analyses them afterwards, so each model is loaded once per round. It asks again after later analyses and switches back when both fit again (e.g. once another model left the memory). An OpenAI-compatible server cannot tell what it holds: two models on one of them (llama-swap, LM Studio, LocalAI) are always read and analysed in rounds. The dashboard shows the round and how many documents wait for the OCR and for the analysis. With a large import, the first analyses come once the whole import is read. A manual analysis (document page, *Manual review*, *Retry*, the API) does not wait for the round. Documents read but not analysed before a restart are analysed afterwards without being read again (by the next scan, with automatic processing on). On different servers, with the same model for both, or with PaddleOCR, every document is read and analysed in one go.
- **Both models in memory at once:** with room for both on the GPU, nothing has to be loaded again at all. Ollama keeps several models loaded as long as they fit, and it is often the context memory that tips it over: `OLLAMA_FLASH_ATTENTION=1` with `OLLAMA_KV_CACHE_TYPE=q8_0` on the Ollama server roughly halves it, and a smaller *Context size* under *Settings → AI provider* helps too. `ollama ps` shows what is loaded while documents are processed.
- **Tokens:** the pages read by the model count in the token statistics of the dashboard (as `ocr` in the API), when the service reports them. Pages taken from the kept ones (see below) are not sent and not counted again.
- **Rate limits (cloud services, free tiers):** a page that the service refuses for now (HTTP 429 rate limit, 5xx such as "overloaded", no answer) is sent again, up to 5 times, after the wait the service names (`Retry-After`, or Google's "Please retry in 34s") or else after 5, 10, 20 … s. After a rate limit the following pages go out slower by themselves (from 4 s between pages, up to 60 s; faster again after 20 pages without one). *Time between pages* sets a fixed minimum between the starts of two page requests, e.g. `4` for at most 15 pages a minute (Gemini free tier); it holds for all documents together. A used-up quota or credit balance is not tried again.
- **A document continues where it stopped:** every page the model has read is kept (in `data/ocr-pages`) until the document is done. When the service keeps refusing even after waiting, the document is not failed: it waits in the queue, the dashboard says *Waiting for the OCR model*, and the next attempt sends only the pages still missing, also after a restart or a manual *Run OCR*. Kept pages belong to the file and the settings (server, model, instruction, page size, text per page): other settings read the document anew. Pages of documents that never finish are removed after a week.
- *Temperature* is 0 by default, which reads most exactly; some models want a higher value. A server that refuses the parameter (OpenAI's reasoning models take only their default) gets none, and `max_completion_tokens` instead of `max_tokens` when it asks for that. Markdown fences and a leading "Here is the text:" are removed from the answer.
- **The same quality check** decides as with PaddleOCR: the text of the model replaces the existing one only when it scores better. Models tend to produce clean-looking text with invented or "corrected" numbers; a good text that is there stays.
- **Text only:** a model gives no positions of the lines, so there is no [searchable PDF](#searchable-pdf) from it. The [OCR API server](#ocr-api-server) always reads with PaddleOCR.
- With a cloud service, the page images of your documents leave your network.

| Variable | Meaning |
| --- | --- |
| `OCR_ENGINE` (`paddle`, `vision`) | what reads the documents (default `paddle`) |
| `OCR_VISION_PROVIDER` (`ollama`, `openai`), `OCR_VISION_URL`, `OCR_VISION_MODEL`, `OCR_VISION_API_KEY` | the vision model |
| `OCR_VISION_PROMPT`, `OCR_VISION_TIMEOUT`, `OCR_VISION_TEMPERATURE`, `OCR_VISION_MAX_SIDE` | own instruction, seconds per page (default `180`), temperature (default `0`), longest side of a page image in px (default `2200`) |
| `OCR_VISION_PAGE_DELAY` | time between pages in seconds, for services with a rate limit (default `0`) |
| `OCR_VISION_MAX_OUTPUT_TOKENS` | most text per page in tokens, 256 to 32768 (default `4096`) |

## OCR API server

*Settings → OCR → OCR API server* lets other applications send files to Paperless-AI to be read: they get the text and a searchable PDF back. It works on its own – with Paperless-ngx or the built-in archive, and also while *Enable OCR with PaddleOCR* (reading the own documents) is off. A file comes in, the models load if they are not loaded yet, the file is read, the answer goes back; the models are unloaded as *Unload the OCR models* says. Model, language, quality, device and *Max. pages per document* are the ones of the OCR settings.

All callers need an API key with the permission *OCR API* – it can only have files read, nothing else. The settings page shows the lines below with your address and creates the key with one click.

### Paperless-ngx (remote OCR)

Paperless-ngx can hand the scans it consumes to a remote OCR engine instead of reading them with Tesseract. Paperless-AI answers like Azure AI Document Intelligence, which Paperless-ngx supports for that – no Azure account is needed, nothing leaves your network. Set in Paperless-ngx:

```env
PAPERLESS_REMOTE_OCR_ENGINE=azureai
PAPERLESS_REMOTE_OCR_ENDPOINT=http://paperless-ai:3000
PAPERLESS_REMOTE_OCR_API_KEY=<API key of Paperless-AI with the permission "OCR API">
```

The endpoint is the address at which Paperless-ngx reaches Paperless-AI (here: the same Docker network). Paperless-ngx then sends each scan and photo, stores the searchable PDF as its archive file and the text as the content. The document arrives with good text, so the AI analysis after the webhook uses it right away. Digital PDFs keep their own text and are not sent.

- **Availability:** while Paperless-AI cannot be reached, Paperless-ngx cannot consume scans – it stops with an error instead of storing a document without text (try again from its file tasks). When the OCR itself fails, Paperless-ngx gets the file without text, and Paperless-AI's own OCR (*When should OCR run?*) can read the document once it has arrived.
- **Not read twice:** a document whose text came from the OCR API server is not read again by Paperless-AI, also not in the mode *Every document*.
- **Existing documents:** the remote OCR covers new documents; for the existing ones use the *OCR* page or *When should OCR run?*.
- **Digital PDFs with a broken text layer** (e.g. text made of private-use characters that no search finds): Paperless-ngx considers them digital and does not send them. Let Paperless-AI read them instead: once with `POST /api/ocr/run` and `{"ids": […], "analyze": false}`, and for new ones from the same senders with a Paperless-ngx workflow (trigger *Document Added*, filtered by correspondent or filename) whose webhook has the parameters `ocr` = `true` and `analyze` = `false` (see [Instant processing](installation.md#instant-processing-with-a-paperless-ngx-workflow)). The API key then needs permission to change documents, not just the OCR API.

### Other apps

`POST /api/ocr/read` reads a PDF or an image and answers once it is done – the file as the multipart field `file`, or as the body with its content type:

```bash
curl -H "x-api-key: <key>" -F file=@scan.pdf "http://paperless-ai:3000/api/ocr/read?format=pdf" -o scan-searchable.pdf
```

| `format` | Answer |
| --- | --- |
| `json` (default) | `text`, and per page its `text` and `lines` – each with `text` and `box`: the corners top left, top right, bottom right, bottom left in reading order, as fractions of the page (0…1, origin top left) |
| `text` | the text |
| `pdf` | the searchable PDF (an image becomes a PDF) |

A file that cannot be read answers `422` with the reason. Apps that support Azure AI Document Intelligence use the address of Paperless-AI as their endpoint (model `prebuilt-read`).

Files are read one after the other – an A4 page takes 1–2 s on a 4-core CPU; the *OCR* page shows how many files the OCR API server read in the last 24 hours.

## Searchable PDF

*Settings → OCR → Make searchable PDFs* lays the OCR text into the PDF as an invisible text layer, in the places where PaddleOCR read it. The page looks exactly as before; search, select and copy work in every PDF viewer (also on the phone). Off by default.

- **Built-in archive:** the searchable PDF becomes the archive PDF of the document – it is shown and downloaded, the original stays as it is (*Download → original*). Images (JPEG, PNG, TIFF …) become a PDF; JPEG photos keep their image data.
- **Paperless-ngx:** the searchable PDF is uploaded as a new version of the document (*OCR text layer (Paperless-AI)*); the original stays as the first version. This needs a Paperless-ngx with document versions – older ones answer that they have none, the OCR page says so and the OCR text is saved as before. Paperless-ngx reads the text of the new version from its PDF; with *Save the OCR text in Paperless* on, Paperless-AI puts the OCR text into the version once Paperless-ngx has consumed it (its line order can be better). Keep `PAPERLESS_OCR_MODE` at `skip` (the default): with `redo` or `force` Paperless-ngx replaces the text layer with its own OCR.

The PDF is made when the OCR text is used (it scores better than the existing text). Pages that already carry most of their text – a digital page, a page OCRed before – keep their own text layer; a document whose pages all have one gets no searchable PDF. A text layer that cannot be read counts as none: some PDF producers write the text of digital pages as private-use glyph codes, which no search finds, and such pages get the OCR text layer. *Restore the text before OCR* on the *OCR* page also takes the PDF away again (the archive PDF, or the version in Paperless-ngx). The own version is never read by the OCR again, also not in the mode *Every document*.

Skewed scans: a line turned by up to 10° from the page is written word by word along the page – each word where it lies – because PDF text extraction (pdftotext, which Paperless-ngx uses) would otherwise cut its words into pieces. Text turned further (a stamp, the spine of a folder) follows its direction.

## Models: PP-OCRv5 or PP-OCRv6

*Settings → OCR → Model* chooses the generation of PaddleOCR. The *OCR* page and *Settings → Diagnostics* show the model in use.

| Model | Languages | Download | Notes |
| --- | --- | --- | --- |
| **PP-OCRv5** (default) | all languages of the list | ~13 MB (*Accurate*: ~100 MB) | a recognition model per language group |
| **PP-OCRv6 tiny** | Latin script, English, Chinese – no Japanese | ~6 MB | about twice as fast as PP-OCRv5 on the CPU, least memory – for small servers and NAS |
| **PP-OCRv6 small** | Latin script, English, Chinese, Japanese | ~31 MB | about as fast as PP-OCRv5 |
| **PP-OCRv6 medium** | Latin script, English, Chinese, Japanese | ~139 MB | the most accurate, about three times slower on the CPU – best with a GPU |

*Latin script* covers German, French, Spanish, Italian, Dutch, Polish, Czech, Turkish, the Scandinavian languages and more (46 in PP-OCRv6). For Cyrillic, Greek, Arabic, Korean, Thai and the Indian scripts PP-OCRv6 has no model: with one of these languages PP-OCRv5 is used and the settings say so (as for Japanese with *tiny*).

With PP-OCRv6, *Quality* sets the resolution of the pages and the size the detector works on; the model size decides the models. The first use of a model downloads it.

Environment variables: `OCR_*` in [Configuration](configuration.md) – among them `OCR_MODEL_VERSION` (`v5`, `v6`) and `OCR_MODEL_SIZE` (`tiny`, `small`, `medium`).
