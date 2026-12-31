/** German texts – see src/web/lib/i18n.tsx. Key: the English text in the code. */
const de: Record<string, string> = {
  // components/settingsForms.tsx: OCR engine and vision model (#1055)
  'Enable OCR': 'OCR aktivieren',
  Engine: 'Engine',
  'Runs on this server. The models (6 to 140 MB, depending on the choice below) are downloaded on first use into the data directory.':
    'Läuft auf diesem Server. Die Modelle (6 bis 140 MB, je nach Auswahl unten) werden bei der ersten Nutzung ins Datenverzeichnis geladen.',
  'PaddleOCR (local, on this server)': 'PaddleOCR (lokal, auf diesem Server)',
  'Vision model (Ollama or OpenAI-compatible API)': 'Vision-Modell (Ollama oder OpenAI-kompatible API)',
  'PaddleOCR settings for the OCR API server (it always reads with PaddleOCR):':
    'PaddleOCR-Einstellungen für den OCR-API-Server (er liest immer mit PaddleOCR):',
  Provider: 'Anbieter',
  'OpenAI-compatible API (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI …)':
    'OpenAI-kompatible API (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI …)',
  Address: 'Adresse',
  'The base address with /v1.': 'Die Basisadresse mit /v1.',
  'A model that reads images, e.g. glm-ocr, qwen2.5vl, minicpm-v.':
    'Ein Modell, das Bilder liest, z. B. glm-ocr, qwen2.5vl, minicpm-v.',
  'Empty for servers without a key.': 'Leer bei Servern ohne Schlüssel.',
  'Time per page (seconds)': 'Zeit pro Seite (Sekunden)',
  'Time between pages (seconds)': 'Zeit zwischen Seiten (Sekunden)',
  'For services with a rate limit, e.g. 4 for at most 15 pages a minute. 0: no pause.':
    'Für Dienste mit Ratenlimit, z. B. 4 für höchstens 15 Seiten pro Minute. 0: keine Pause.',
  'At least this long between the starts of two page requests. After a rate limit (HTTP 429) the pages slow down by themselves, a page is tried again, and a document continues after the pages it has already read.':
    'Mindestens so lange zwischen dem Start zweier Seitenanfragen. Nach einem Ratenlimit (HTTP 429) werden die Seiten von selbst langsamer gesendet, eine Seite wird erneut versucht, und ein Dokument macht nach den bereits gelesenen Seiten weiter.',
  'Instruction (optional)': 'Anweisung (optional)',
  'Empty: transcribe the page exactly, nothing else. Models made for OCR often want their own short instruction, e.g. glm-ocr: Text Recognition:':
    'Leer: die Seite genau abschreiben, sonst nichts. Modelle speziell für OCR erwarten oft eine eigene kurze Anweisung, z. B. glm-ocr: Text Recognition:',
  'The pages are sent as images to this server. With a cloud service, your documents leave your network.':
    'Die Seiten werden als Bilder an diesen Server geschickt. Bei einem Cloud-Dienst verlassen deine Dokumente dein Netzwerk.',
  'Test with a sample page': 'Mit einer Beispielseite testen',
  'Answer of the model': 'Antwort des Modells',
  // OCR options (src/shared/ocr.ts)
  'Latin script – German, English, French, Spanish, Italian, Dutch, Polish, … (30+ languages)':
    'Lateinische Schrift – Deutsch, Englisch, Französisch, Spanisch, Italienisch, Niederländisch, Polnisch, … (30+ Sprachen)',
  'English only': 'Nur Englisch',
  'Chinese, English, Japanese': 'Chinesisch, Englisch, Japanisch',
  'Cyrillic – Russian, Bulgarian, Serbian, …': 'Kyrillisch – Russisch, Bulgarisch, Serbisch, …',
  'East Slavic – Russian, Ukrainian, Belarusian': 'Ostslawisch – Russisch, Ukrainisch, Belarussisch',
  Greek: 'Griechisch',
  'Arabic script': 'Arabische Schrift',
  'Devanagari – Hindi, Marathi, Nepali, …': 'Devanagari – Hindi, Marathi, Nepali, …',
  Korean: 'Koreanisch',
  Thai: 'Thailändisch',
  Tamil: 'Tamilisch',
  Telugu: 'Telugu',
  Fast: 'Schnell',
  Accurate: 'Genau',
  'Fast – good for clean scans and large print': 'Schnell – gut für saubere Scans und große Schrift',
  'Balanced – recommended': 'Ausgewogen – empfohlen',
  'Accurate – small print and difficult scans (larger model, slow on CPU)':
    'Genau – kleine Schrift und schwierige Scans (größeres Modell, langsam auf der CPU)',
  Tiny: 'Winzig',
  Small: 'Klein',
  Medium: 'Mittel',
  'Tiny – fastest, least memory (6 MB download, no Japanese)':
    'Winzig – am schnellsten, am wenigsten Speicher (6 MB Download, kein Japanisch)',
  'Small – recommended (31 MB download)': 'Klein – empfohlen (31 MB Download)',
  'Medium – most accurate, slow on the CPU (139 MB download)': 'Mittel – am genauesten, langsam auf der CPU (139 MB Download)',
  'Automatic – GPU: after each document': 'Automatisch – GPU: nach jedem Dokument',
  'After each document': 'Nach jedem Dokument',
  'After 10 idle minutes': 'Nach 10 Minuten ohne OCR',
  'PP-OCRv6 tiny does not read Japanese – PP-OCRv5 is used (small and medium do)':
    'PP-OCRv6 „Winzig“ liest kein Japanisch – PP-OCRv5 wird verwendet („Klein“ und „Mittel“ können es)',
  'PP-OCRv6 does not read {language} – PP-OCRv5 is used': 'PP-OCRv6 liest {language} nicht – PP-OCRv5 wird verwendet',
  'Select|field type': 'Auswahl',
  // components/settingsForms.tsx
  'Stored – leave empty to keep the current value': 'Gespeichert – leer lassen, um den aktuellen Wert zu behalten',
  'Removed when you save': 'Wird beim Speichern entfernt',
  'Remove the stored value': 'Gespeicherten Wert entfernen',
  Clear: 'Leeren',
  'Paperless-ngx URL': 'Paperless-ngx-URL',
  'Address Paperless-AI uses to reach Paperless-ngx, e.g. http://paperless:8000 (without /api).':
    'Adresse, unter der Paperless-AI Paperless-ngx erreicht, z. B. http://paperless:8000 (ohne /api).',
  'API token': 'API-Token',
  'Paperless → profile menu → “My Profile” → API Auth Token.': 'Paperless → Profilmenü → „Mein Profil“ → API-Auth-Token.',
  'Token of the Paperless user': 'Token des Paperless-Benutzers',
  'Public URL (optional)': 'Öffentliche URL (optional)',
  'Used for links that open in your browser, if it differs from the URL above.':
    'Für Links, die sich in deinem Browser öffnen – falls sie von der URL oben abweicht.',
  'Test connection': 'Verbindung testen',
  'GPT models via api.openai.com': 'GPT-Modelle über api.openai.com',
  'Claude models via api.anthropic.com': 'Claude-Modelle über api.anthropic.com',
  'Local models, fully private': 'Lokale Modelle, komplett privat',
  'OpenAI-compatible': 'OpenAI-kompatibel',
  'Deployments in Azure': 'Deployments in Azure',
  'Must be a JSON object': 'Muss ein JSON-Objekt sein',
  'Invalid JSON': 'Ungültiges JSON',
  'The provider returned no models': 'Der Anbieter hat keine Modelle geliefert',
  'Load the models offered by the provider': 'Die Modelle des Anbieters laden',
  Load: 'Laden',
  'Use {model}': '{model} verwenden',
  'OpenAI shut {model} down on {date} – requests to it fail. Its recommended replacement is {replacement}.':
    'OpenAI hat {model} am {date} abgeschaltet – Anfragen daran schlagen fehl. Der empfohlene Nachfolger ist {replacement}.',
  'OpenAI shuts {model} down on {date}. Its recommended replacement is {replacement}.':
    'OpenAI schaltet {model} am {date} ab. Der empfohlene Nachfolger ist {replacement}.',
  'AI provider': 'KI-Anbieter',
  'Provider set by {name}': 'Anbieter festgelegt durch {name}',
  'API key': 'API-Schlüssel',
  Model: 'Modell',
  'A small, fast model is enough for document analysis – the suggestions are the models of your account. Reasoning models run with low reasoning effort.':
    'Für die Dokumentanalyse reicht ein kleines, schnelles Modell – die Vorschläge sind die Modelle deines Kontos. Reasoning-Modelle laufen mit geringem Reasoning-Aufwand.',
  'console.anthropic.com → API keys': 'console.anthropic.com → API keys',
  'Haiku is fast and inexpensive for document analysis; Sonnet and Opus are more thorough for difficult documents – the suggestions are the current models.':
    'Haiku ist schnell und günstig für die Dokumentanalyse; Sonnet und Opus arbeiten bei schwierigen Dokumenten gründlicher – die Vorschläge sind die aktuellen Modelle.',
  'Base URL (optional)': 'Basis-URL (optional)',
  'Only for an API gateway or proxy – leave empty for api.anthropic.com.':
    'Nur für ein API-Gateway oder einen Proxy – für api.anthropic.com leer lassen.',
  'Ollama URL': 'Ollama-URL',
  'From Docker use e.g. http://host.docker.internal:11434': 'Aus Docker heraus z. B. http://host.docker.internal:11434',
  'Models with JSON / structured output support work best – the suggestions are the models installed in Ollama.':
    'Am besten eignen sich Modelle mit Unterstützung für JSON / strukturierte Ausgabe – die Vorschläge sind die in Ollama installierten Modelle.',
  'Context size (num_ctx)': 'Kontextgröße (num_ctx)',
  'Tokens for prompt, thinking and answer. A fixed size keeps the model loaded – Ollama reloads it whenever num_ctx changes. 0 = sized per document. Larger sizes need more (V)RAM.':
    'Tokens für Prompt, Denken und Antwort. Eine feste Größe hält das Modell geladen – Ollama lädt es neu, sobald sich num_ctx ändert. 0 = Größe je Dokument. Größere Werte brauchen mehr (V)RAM.',
  Thinking: 'Denkmodus',
  'For thinking models (qwen3, gpt-oss, deepseek-r1 …). Off is much faster and gives non-thinking models the whole context window.':
    'Für Modelle mit Denkmodus (qwen3, gpt-oss, deepseek-r1 …). „Aus“ ist deutlich schneller und lässt Modellen ohne Denkmodus das ganze Kontextfenster.',
  'Model default': 'Standard des Modells',
  Off: 'Aus',
  On: 'An',
  'Low (gpt-oss)': 'Niedrig (gpt-oss)',
  'Medium (gpt-oss)': 'Mittel (gpt-oss)',
  'High (gpt-oss)': 'Hoch (gpt-oss)',
  'Keep model loaded (optional)': 'Modell geladen halten (optional)',
  'Ollama keep_alive, e.g. "5m", "1h" or "0" to unload right after each request.':
    'Ollama keep_alive, z. B. „5m“, „1h“ oder „0“, um es direkt nach jeder Anfrage zu entladen.',
  'Ollama default': 'Ollama-Standard',
  'Unload the model when the queue is empty': 'Modell entladen, wenn die Warteschlange leer ist',
  'Base URL': 'Basis-URL',
  'OpenAI-compatible endpoint including the version, e.g. https://api.deepseek.com/v1 or https://openrouter.ai/api/v1':
    'OpenAI-kompatibler Endpunkt einschließlich Version, z. B. https://api.deepseek.com/v1 oder https://openrouter.ai/api/v1',
  'Leave empty if the endpoint needs no key.': 'Leer lassen, wenn der Endpunkt keinen Schlüssel braucht.',
  'Extra request parameters (optional)': 'Zusätzliche Anfrageparameter (optional)',
  'JSON object added to every request. Turn off thinking on vLLM / llama.cpp: {vllm}, OpenRouter: {openrouter}':
    'JSON-Objekt, das jeder Anfrage hinzugefügt wird. Denkmodus abschalten bei vLLM / llama.cpp: {vllm}, OpenRouter: {openrouter}',
  Endpoint: 'Endpunkt',
  'Deployment name': 'Deployment-Name',
  'API version': 'API-Version',
  'Advanced model settings': 'Erweiterte Modelleinstellungen',
  'Context window (tokens)': 'Kontextfenster (Tokens)',
  'Long documents are truncated to fit.': 'Lange Dokumente werden passend gekürzt.',
  'Answer tokens': 'Antwort-Tokens',
  "Reserved for the model's answer.": 'Für die Antwort des Modells reserviert.',
  Temperature: 'Temperatur',
  'Low values = consistent results.': 'Niedrige Werte = gleichbleibende Ergebnisse.',
  '0 reads most exactly.': '0 liest am genauesten.',
  'Max. page size (px)': 'Max. Seitengröße (px)',
  'Longest side of a page image. Smaller needs less GPU memory.': 'Längste Seite des Seitenbilds. Kleiner braucht weniger GPU-Speicher.',
  'Timeout (seconds)': 'Timeout (Sekunden)',
  'The whole request. With a local model this includes loading the model and reading the document before the first word.':
    'Die ganze Anfrage. Bei einem lokalen Modell zählen auch das Laden des Modells und das Lesen des Dokuments vor dem ersten Wort dazu.',
  'Test AI connection': 'KI-Verbindung testen',
  'Every 5 minutes': 'Alle 5 Minuten',
  'Every 15 minutes': 'Alle 15 Minuten',
  'Every 30 minutes': 'Alle 30 Minuten',
  Hourly: 'Stündlich',
  'Daily at 02:00': 'Täglich um 02:00',
  'Process new documents automatically': 'Neue Dokumente automatisch verarbeiten',
  'Off: no document goes to the AI by itself, also not a new one in the built-in archive. It is stored and read; “Scan now” analyses the documents that wait.':
    'Aus: Kein Dokument geht von selbst zur KI, auch kein neues im eingebauten Archiv. Es wird gespeichert und gelesen; „Jetzt scannen“ analysiert die wartenden Dokumente.',
  'Scan interval (cron)': 'Scan-Intervall (Cron)',
  'Five-field cron expression in server time, e.g. */30 * * * * = every 30 minutes, 0 * * * * = at every full hour.':
    'Cron-Ausdruck mit fünf Feldern in Serverzeit, z. B. */30 * * * * = alle 30 Minuten, 0 * * * * = zu jeder vollen Stunde.',
  Presets: 'Vorlagen',
  'Presets…': 'Vorlagen …',
  'Parallel analyses': 'Parallele Analysen',
  'Use 1 for local models; cloud APIs can handle 2–4.': '1 für lokale Modelle; Cloud-APIs schaffen 2–4.',
  'Only process documents with specific tags': 'Nur Dokumente mit bestimmten Tags verarbeiten',
  'Trigger tags': 'Auslöser-Tags',
  'Documents with at least one of these tags are processed.': 'Dokumente mit mindestens einem dieser Tags werden verarbeitet.',
  'e.g. pre-process': 'z. B. pre-process',
  'Remove trigger tags after processing': 'Auslöser-Tags nach der Verarbeitung entfernen',
  'Re-adding a trigger tag later processes the document again.':
    'Wird ein Auslöser-Tag später wieder hinzugefügt, wird das Dokument erneut verarbeitet.',
  'All documents of your archive will be analyzed. With large archives and paid APIs this can be expensive.':
    'Alle Dokumente deines Archivs werden analysiert. Bei großen Archiven und kostenpflichtigen APIs kann das teuer werden.',
  'Exclude tags': 'Ausschluss-Tags',
  'Documents with any of these tags are never sent to the AI automatically (scan, Paperless workflow, new in the built-in archive), even if they match the filters above. Manual review and the OCR page still work.':
    'Dokumente mit einem dieser Tags gehen nie automatisch zur KI (Scan, Paperless-Workflow, neu im eingebauten Archiv), auch wenn sie zu den Filtern oben passen. Manuelles Prüfen und die OCR-Seite funktionieren weiterhin.',
  'e.g. do-not-ai': 'z. B. do-not-ai',
  'Mark processed documents with a tag': 'Verarbeitete Dokumente mit einem Tag markieren',
  'Tag name': 'Tag-Name',
  'Retries for failed documents': 'Wiederholungen für fehlgeschlagene Dokumente',
  'Generate a meaningful title': 'Einen aussagekräftigen Titel erzeugen',
  'Assign thematic tags (existing tags are kept)': 'Thematische Tags zuweisen (vorhandene Tags bleiben erhalten)',
  'Detect the sender': 'Den Absender erkennen',
  'Classify the document': 'Das Dokument klassifizieren',
  'Document date': 'Dokumentdatum',
  'Extract the date of the document': 'Das Datum des Dokuments auslesen',
  'Custom fields': 'Benutzerdefinierte Felder',
  'Fill the custom fields configured below': 'Die unten eingerichteten benutzerdefinierten Felder ausfüllen',
  'Appointments & deadlines': 'Termine & Fristen',
  'Find due dates, appointments and deadlines for the calendar (iCal subscription)':
    'Fälligkeiten, Termine und Fristen für den Kalender finden (iCal-Abo)',
  'Overwrite existing correspondents': 'Vorhandene Korrespondenten überschreiben',
  "Off: the AI only fills in empty correspondents and keeps the ones set by you or Paperless' matching.":
    'Aus: Die KI füllt nur leere Korrespondenten aus und behält die, die du oder die automatische Zuweisung von Paperless gesetzt habt.',
  'Share created tags, correspondents and types': 'Erstellte Tags, Korrespondenten und Typen teilen',
  'New objects get no owner, so every Paperless user can see and use them. Off: they belong to the API user.':
    'Neue Objekte bekommen keinen Besitzer, sodass jeder Paperless-Benutzer sie sehen und verwenden kann. Aus: Sie gehören dem API-Benutzer.',
  'Restrict the AI to existing values': 'KI auf vorhandene Werte beschränken',
  'The AI only uses values that already exist in Paperless instead of creating new ones.':
    'Die KI verwendet nur Werte, die es in Paperless schon gibt, statt neue anzulegen.',
  Correspondents: 'Korrespondenten',
  'Document types': 'Dokumenttypen',
  'Send existing tags, correspondents and document types to the AI':
    'Vorhandene Tags, Korrespondenten und Dokumenttypen an die KI senden',
  'Helps the AI to reuse existing values. Increases the prompt size for large archives.':
    'Hilft der KI, vorhandene Werte wiederzuverwenden. Vergrößert den Prompt bei großen Archiven.',
  'Prompt wizard': 'Prompt-Assistent',
  'in use': 'in Verwendung',
  'edited by hand': 'von Hand bearbeitet',
  'Open wizard': 'Assistent öffnen',
  'Start wizard': 'Assistent starten',
  '{n} prompt rule analyse matching documents with other prompts and settings – the system prompt applies to all other documents.':
    '{n} Prompt-Regel analysiert passende Dokumente mit anderen Prompts und Einstellungen – der System-Prompt gilt für alle anderen Dokumente.',
  '{n} prompt rules analyse matching documents with other prompts and settings – the system prompt applies to all other documents.':
    '{n} Prompt-Regeln analysieren passende Dokumente mit anderen Prompts und Einstellungen – der System-Prompt gilt für alle anderen Dokumente.',
  'Prompt library': 'Prompt-Bibliothek',
  'System prompt': 'System-Prompt',
  'Describe how documents should be analyzed. The required JSON output format is appended automatically. Placeholders:':
    'Beschreibe, wie Dokumente analysiert werden sollen. Das nötige JSON-Ausgabeformat wird automatisch angehängt. Platzhalter:',
  'Use default prompt': 'Standard-Prompt verwenden',
  'Only use a fixed list of tags': 'Nur eine feste Liste von Tags verwenden',
  'Replaces the system prompt with a prompt that only assigns tags from this list.':
    'Ersetzt den System-Prompt durch einen Prompt, der nur Tags aus dieser Liste vergibt.',
  'Allowed tags': 'Erlaubte Tags',
  Text: 'Text',
  'Long text': 'Langer Text',
  Integer: 'Ganzzahl',
  Number: 'Zahl',
  Monetary: 'Geldbetrag',
  Date: 'Datum',
  'Yes / No': 'Ja / Nein',
  URL: 'URL',
  'Set by {name}': 'Festgelegt durch {name}',
  'No custom fields configured. Add fields the AI should fill (e.g. invoice amount, invoice number, due date).':
    'Keine benutzerdefinierten Felder eingerichtet. Füge Felder hinzu, die die KI ausfüllen soll (z. B. Rechnungsbetrag, Rechnungsnummer, Fälligkeitsdatum).',
  'Invoice amount': 'Rechnungsbetrag',
  Type: 'Typ',
  Currency: 'Währung',
  'Hint for the AI (optional)': 'Hinweis für die KI (optional)',
  'Total amount incl. VAT': 'Gesamtbetrag inkl. MwSt.',
  'Move up': 'Nach oben verschieben',
  'Move down': 'Nach unten verschieben',
  'Add custom field': 'Benutzerdefiniertes Feld hinzufügen',
  'Fields that do not exist in Paperless yet are created when you save. Select fields must exist in Paperless – the AI picks one of their options.':
    'Felder, die es in Paperless noch nicht gibt, werden beim Speichern angelegt. Auswahlfelder müssen in Paperless existieren – die KI wählt eine ihrer Optionen.',
  'Add data from an external API to the prompt': 'Daten einer externen API zum Prompt hinzufügen',
  Method: 'Methode',
  'Timeout (ms)': 'Timeout (ms)',
  'Headers (JSON)': 'Header (JSON)',
  'Body (JSON, POST/PUT only)': 'Body (JSON, nur POST/PUT)',
  'Transformation (optional)': 'Transformation (optional)',
  'JavaScript receiving the response as `data`, e.g. `return data.items.map(i => i.name)`. It runs in a sandbox (QuickJS): it sees only the response – no files, network or server – within 2 s and 64 MB.':
    'JavaScript, das die Antwort als `data` erhält, z. B. `return data.items.map(i => i.name)`. Es läuft in einer Sandbox (QuickJS): Es sieht nur die Antwort – keine Dateien, kein Netzwerk, keinen Server – innerhalb von 2 s und 64 MB.',
  'Test request': 'Anfrage testen',
  'Prompt for questions': 'Prompt für Fragen',
  'Empty: automatic (shown) for this model.': 'Leer: automatisch (wie angezeigt) für dieses Modell.',
  'Empty: no prompt – this model gets none automatically.': 'Leer: kein Prompt – dieses Modell bekommt automatisch keinen.',
  'Prompt for documents': 'Prompt für Dokumente',
  'Some embedding models expect a prompt in front of the text. In a prompt, {query} stands for the question, {text} for the passage and {title} for the document title. Example EmbeddingGemma: {queryExample} and {documentExample}. Changing a prompt embeds all documents again.':
    'Manche Embedding-Modelle erwarten einen Prompt vor dem Text. In einem Prompt steht {query} für die Frage, {text} für den Textabschnitt und {title} für den Dokumenttitel. Beispiel EmbeddingGemma: {queryExample} und {documentExample}. Wenn du einen Prompt änderst, werden alle Dokumente neu eingebettet.',
  'Your index was built without the prompts this model works better with ({prompts}). Switching to them embeds all documents again; until that is done, the search finds fewer documents by meaning.':
    'Dein Index wurde ohne die Prompts erstellt, mit denen dieses Modell besser arbeitet ({prompts}). Der Wechsel bettet alle Dokumente neu ein; bis das erledigt ist, findet die Suche weniger Dokumente nach ihrer Bedeutung.',
  'Use the prompts and re-embed': 'Prompts verwenden und neu einbetten',
  'Built-in multilingual model (runs on the CPU, no external service). Default: Xenova/multilingual-e5-small':
    'Eingebautes mehrsprachiges Modell (läuft auf der CPU, kein externer Dienst). Standard: Xenova/multilingual-e5-small',
  'Uses the Ollama URL from the AI settings. Default: nomic-embed-text (run "ollama pull nomic-embed-text")':
    'Verwendet die Ollama-URL aus den KI-Einstellungen. Standard: nomic-embed-text („ollama pull nomic-embed-text“ ausführen)',
  'Uses the OpenAI API key. Default: text-embedding-3-small':
    'Verwendet den OpenAI-API-Schlüssel. Standard: text-embedding-3-small',
  'Uses the base URL / key of the OpenAI-compatible provider. Default: text-embedding-3-small':
    'Verwendet Basis-URL / Schlüssel des OpenAI-kompatiblen Anbieters. Standard: text-embedding-3-small',
  'Uses the Azure endpoint and key; enter the name of your embedding deployment as model.':
    'Verwendet Azure-Endpunkt und -Schlüssel; gib als Modell den Namen deines Embedding-Deployments ein.',
  'Keyword search only (BM25). Smallest footprint, no semantic search.':
    'Nur Stichwortsuche (BM25). Geringster Ressourcenbedarf, keine semantische Suche.',
  'Enable “Ask your archive”': '„Frag dein Archiv“ aktivieren',
  'Embeddings (semantic search)': 'Embeddings (semantische Suche)',
  'Local model (not installed)': 'Lokales Modell (nicht installiert)',
  'Local model': 'Lokales Modell',
  'OpenAI-compatible provider': 'OpenAI-kompatibler Anbieter',
  'None (keyword search only)': 'Keine (nur Stichwortsuche)',
  'Embedding model': 'Embedding-Modell',
  'Embedding server (optional)': 'Embedding-Server (optional)',
  'Empty: the address of the AI provider.': 'Leer: die Adresse des KI-Anbieters.',
  'API key of the embedding server (optional)': 'API-Schlüssel des Embedding-Servers (optional)',
  'Empty: the key of the AI provider.': 'Leer: der Schlüssel des KI-Anbieters.',
  'Leave empty for the default. Changing the model re-embeds all documents.':
    'Leer lassen für den Standard. Ein Modellwechsel bettet alle Dokumente neu ein.',
  Default: 'Standard',
  'Documents per answer': 'Dokumente pro Antwort',
  'How many documents are given to the AI.': 'Wie viele Dokumente die KI bekommt.',
  'Context budget (tokens)': 'Kontextbudget (Tokens)',
  'Maximum size of the document excerpts.': 'Maximale Größe der Dokumentauszüge.',
  'Keep index up to date automatically': 'Index automatisch aktuell halten',
  'Smart search terms': 'Intelligente Suchbegriffe',
  'One short additional AI request per question extracts keywords, synonyms and translations (e.g. “rental agreement” → “Mietvertrag”). Noticeably better results; turn off for very slow local models.':
    'Eine kurze zusätzliche KI-Anfrage pro Frage ermittelt Stichwörter, Synonyme und Übersetzungen (z. B. „Mietvertrag“ → „rental agreement“). Spürbar bessere Ergebnisse; bei sehr langsamen lokalen Modellen abschalten.',
  'Chat instructions (optional)': 'Anweisungen für den Chat (optional)',
  'Added to the built-in rules of the chat and of the chat about one document: language, tone, format or what the AI may answer. The citations [n] and the date of today stay.':
    'Werden an die eingebauten Regeln des Chats und des Chats zu einem Dokument angehängt: Sprache, Ton, Format oder was die KI antworten darf. Die Quellenangaben [n] und das heutige Datum bleiben erhalten.',
  'e.g. Never give an estimated amount: say that you cannot find it. For a balance, look for the line that states it instead of adding up transactions.':
    'z. B. Nenne nie einen geschätzten Betrag, sondern sag, dass du ihn nicht findest. Suche für einen Kontostand die Zeile, in der er steht, statt Buchungen zu addieren.',
  'Built-in rules of the chat': 'Eingebaute Regeln des Chats',
  'Search instructions (optional)': 'Anweisungen für die Suche (optional)',
  'Added to the built-in rules of the step that turns a question into search terms, before anything is searched: the words your documents use, how they write dates. They apply to every question.':
    'Werden an die eingebauten Regeln des Schritts angehängt, der aus der Frage Suchbegriffe macht, bevor gesucht wird: die Wörter, die deine Dokumente verwenden, wie sie Daten schreiben. Sie gelten für jede Frage.',
  'Used for follow-up questions only while “Smart search terms” is off.': 'Werden nur für Folgefragen genutzt, solange „Intelligente Suchbegriffe“ aus ist.',
  'e.g. For a balance on a day that is not the end of a month, also search for the last day of that month (statements close at month end) and for “closing balance”.':
    'z. B. Suche bei einem Kontostand an einem Tag, der nicht das Monatsende ist, auch nach dem letzten Tag dieses Monats (Auszüge schließen zum Monatsende) und nach „Endsaldo“.',
  'Built-in rules of the search terms': 'Eingebaute Regeln der Suchbegriffe',
  'Max. text per page (tokens)': 'Max. Text pro Seite (Tokens)',
  'Most text the model may write for one page. 4096 is enough for most pages; dense ones (registers, tables) may need 8192. On Ollama a higher value needs more GPU memory.':
    'So viel Text darf das Modell für eine Seite schreiben. 4096 reicht für die meisten Seiten; dichte Seiten (Register, Tabellen) brauchen eventuell 8192. Bei Ollama braucht ein höherer Wert mehr GPU-Speicher.',
  'Used for:': 'Genutzt für:',
  'Receives:': 'Bekommt:',
  'Stays on this server.': 'Bleibt auf diesem Server.',
  'Goes to {host} in your network, not to the internet.': 'Geht an {host} in deinem Netzwerk, nicht ins Internet.',
  'Leaves your network: goes to {host}.': 'Verlässt dein Netzwerk: geht an {host}.',
  'Goes to the address below once it is filled in.': 'Geht an die Adresse unten, sobald sie eingetragen ist.',
  'The analysis of documents (title, tags, correspondent, document type, dates, custom fields), AI questions and AI fields of workflows, and the chat unless it has a provider of its own.':
    'Die Analyse der Dokumente (Titel, Tags, Korrespondent, Dokumenttyp, Daten, benutzerdefinierte Felder), KI-Fragen und KI-Felder von Workflows und den Chat, wenn er keinen eigenen Anbieter hat.',
  'The text of each analysed document and the names of your tags, correspondents and document types.':
    'Den Text jedes analysierten Dokuments und die Namen deiner Tags, Korrespondenten und Dokumenttypen.',
  'The answers of “Ask your archive”, the chat about one document and the smart search terms.':
    'Die Antworten von „Frag dein Archiv“, den Chat zu einem Dokument und die intelligenten Suchbegriffe.',
  'Each question, the conversation so far and the passages found in your documents.':
    'Jede Frage, den bisherigen Gesprächsverlauf und die in deinen Dokumenten gefundenen Passagen.',
  '(The AI provider of the AI settings.)': '(Der KI-Anbieter aus den KI-Einstellungen.)',
  'The search index of “Ask your archive” and the search for each question.': 'Den Suchindex von „Frag dein Archiv“ und die Suche zu jeder Frage.',
  'The text of all documents, in passages, and each question.': 'Den Text aller Dokumente, in Passagen, und jede Frage.',
  '(The embedding server is empty: the address and key of the AI provider are used.)':
    '(Der Embedding-Server ist leer: Adresse und Schlüssel des KI-Anbieters werden genutzt.)',
  'Reading the pages of documents without a good text layer (OCR).': 'Das Lesen der Seiten von Dokumenten ohne gute Textebene (OCR).',
  'An image of each page that is read.': 'Ein Bild jeder gelesenen Seite.',
  'Separate AI provider for the chat': 'Eigener KI-Anbieter für den Chat',
  'Document processing keeps the AI provider and model from the AI settings. When enabled, the chat and its smart search terms use only the settings below. Nothing is inherited from the main AI settings.':
    'Die Dokumentverarbeitung nutzt weiter den KI-Anbieter und das Modell aus den KI-Einstellungen. Wenn aktiviert, nutzen der Chat und die intelligenten Suchbegriffe ausschließlich die folgenden Einstellungen. Nichts wird aus den Haupt-KI-Einstellungen übernommen.',
  'Automatic – no text or poor text': 'Automatisch – kein oder schlechter Text',
  'Recommended. Before the AI analysis, documents without text or with garbled text are read with OCR.':
    'Empfohlen. Vor der KI-Analyse werden Dokumente ohne Text oder mit verstümmeltem Text per OCR gelesen.',
  'Automatic – only documents without text': 'Automatisch – nur Dokumente ohne Text',
  'Only documents for which Paperless has (almost) no text are read before the AI analysis.':
    'Vor der KI-Analyse werden nur Dokumente gelesen, für die Paperless (fast) keinen Text hat.',
  'Automatic – every document': 'Automatisch – jedes Dokument',
  'Every document is read with OCR before the AI analysis. Best text, but costs time for every document.':
    'Jedes Dokument wird vor der KI-Analyse per OCR gelesen. Bester Text, kostet aber bei jedem Dokument Zeit.',
  Manual: 'Manuell',
  'OCR only runs when you start it on the OCR page (or via the API). The documents are analyzed by the AI afterwards.':
    'OCR läuft nur, wenn du sie auf der OCR-Seite (oder über die API) startest. Danach analysiert die KI die Dokumente.',
  '<API key with the permission "OCR API">': '<API-Schlüssel mit der Berechtigung „OCR-API“>',
  'Add these lines to the environment of Paperless-ngx (e.g. its {file}) and restart it: it then sends the scans and photos it consumes here instead of reading them with Tesseract. The endpoint is the address at which Paperless-ngx reaches Paperless-AI – in the same Docker network for example {url}.':
    'Füge diese Zeilen zur Umgebung von Paperless-ngx hinzu (z. B. in seiner {file}) und starte es neu: Es schickt die Scans und Fotos, die es verarbeitet, dann hierher, statt sie mit Tesseract zu lesen. Der Endpunkt ist die Adresse, unter der Paperless-ngx Paperless-AI erreicht – im selben Docker-Netzwerk zum Beispiel {url}.',
  'Digital PDFs keep their own text and are not sent. While Paperless-AI cannot be reached, Paperless-ngx cannot consume scans – it stops with an error instead of storing a document without text.':
    'Digitale PDFs behalten ihren eigenen Text und werden nicht gesendet. Solange Paperless-AI nicht erreichbar ist, kann Paperless-ngx keine Scans verarbeiten – es bricht mit einem Fehler ab, statt ein Dokument ohne Text zu speichern.',
  'Other apps': 'Andere Apps',
  'Send a file to {endpoint} and get its text back ({json} with the lines and where they are, {text}, or {pdf} for the searchable PDF). Apps that support Azure AI Document Intelligence use the address of Paperless-AI as their endpoint (model {model}).':
    'Schicke eine Datei an {endpoint} und erhalte ihren Text zurück ({json} mit den Zeilen und ihrer Position, {text} oder {pdf} für das durchsuchbare PDF). Apps, die Azure AI Document Intelligence unterstützen, verwenden die Adresse von Paperless-AI als Endpunkt (Modell {model}).',
  'The key is shown only now – copy the lines. It can only have files read, nothing else; revoke it under Settings → API keys.':
    'Der Schlüssel wird nur jetzt angezeigt – kopiere die Zeilen. Er kann nur Dateien lesen lassen, sonst nichts; widerrufe ihn unter Einstellungen → API-Schlüssel.',
  'Create the API key': 'API-Schlüssel erstellen',
  'Save the settings first. Files are read one after the other; Max. pages per document applies.':
    'Speichere zuerst die Einstellungen. Dateien werden nacheinander gelesen; es gilt „Max. Seiten pro Dokument“.',
  'OCR is not available': 'OCR ist nicht verfügbar',
  'The OCR libraries (onnxruntime-node, sharp, @hyzyla/pdfium) are not installed in this installation.':
    'Die OCR-Bibliotheken (onnxruntime-node, sharp, @hyzyla/pdfium) sind in dieser Installation nicht vorhanden.',
  'When should OCR run?': 'Wann soll OCR laufen?',
  'Save the OCR text in Paperless': 'OCR-Text in Paperless speichern',
  'Replaces the document text in Paperless with the OCR result when it scores better than the existing text – the Paperless full-text search improves too. The previous text is kept and can be restored on the OCR page.':
    'Ersetzt den Dokumenttext in Paperless durch das OCR-Ergebnis, wenn es besser abschneidet als der vorhandene Text – auch die Volltextsuche von Paperless wird besser. Der vorherige Text bleibt erhalten und lässt sich auf der OCR-Seite wiederherstellen.',
  'Make searchable PDFs': 'Durchsuchbare PDFs erstellen',
  'Lays the OCR text into the PDF as an invisible text layer, exactly where it was read, and uploads it to Paperless-ngx as a new version of the document (needs a Paperless-ngx with document versions). Paperless-ngx then shows that PDF, searchable and selectable, and takes its text; the original stays as the first version.':
    'Legt den OCR-Text als unsichtbare Textebene genau dort ins PDF, wo er gelesen wurde, und lädt es als neue Version des Dokuments in Paperless-ngx hoch (braucht ein Paperless-ngx mit Dokumentversionen). Paperless-ngx zeigt dann dieses PDF – durchsuchbar und markierbar – und übernimmt seinen Text; das Original bleibt als erste Version erhalten.',
  'OCR API server': 'OCR-API-Server',
  'Other applications send files here and get the text and a searchable PDF back – Paperless-ngx as its remote OCR engine, or any app through a simple API. Works on its own, whatever the archive and the setting above: the models load with the first file and are unloaded as set below.':
    'Andere Anwendungen schicken Dateien hierher und bekommen den Text und ein durchsuchbares PDF zurück – Paperless-ngx als seine externe OCR-Engine oder jede App über eine einfache API. Funktioniert eigenständig, unabhängig vom Archiv und der Einstellung oben: Die Modelle laden mit der ersten Datei und werden wie unten eingestellt entladen.',
  'Language / script': 'Sprache / Schrift',
  'The recognition model. “Latin script” covers German, English and most European languages.':
    'Das Erkennungsmodell. „Lateinische Schrift“ deckt Deutsch, Englisch und die meisten europäischen Sprachen ab.',
  Quality: 'Qualität',
  '{quality} – with PP-OCRv6 it sets the resolution, the model size sets the models':
    '{quality} – bei PP-OCRv6 bestimmt sie die Auflösung, die Modellgröße bestimmt die Modelle',
  'PP-OCRv5 – all languages': 'PP-OCRv5 – alle Sprachen',
  'PP-OCRv6 – Latin, Chinese, Japanese': 'PP-OCRv6 – Lateinisch, Chinesisch, Japanisch',
  'Model size': 'Modellgröße',
  Device: 'Gerät',
  'NVIDIA GPU support (CUDA) is installed.': 'NVIDIA-GPU-Unterstützung (CUDA) ist installiert.',
  'GPU needs the CUDA image (:latest-cuda) – otherwise the CPU is used.':
    'Für die GPU ist das CUDA-Image (:latest-cuda) nötig – sonst wird die CPU verwendet.',
  'Automatic (GPU if available)': 'Automatisch (GPU, falls verfügbar)',
  'NVIDIA GPU (CUDA)': 'NVIDIA-GPU (CUDA)',
  'CPU threads': 'CPU-Threads',
  '0 = automatic (all cores, at most 8).': '0 = automatisch (alle Kerne, höchstens 8).',
  'Max. pages per document': 'Max. Seiten pro Dokument',
  '0 = all pages.': '0 = alle Seiten.',
  'Unload the OCR models': 'OCR-Modelle entladen',
  'Frees their memory. Automatic: on the GPU after each document – before the AI analysis, so that a local model (Ollama, llama.cpp) on the same GPU gets it; on the CPU after 10 idle minutes. Loading them again takes a few seconds.':
    'Gibt ihren Speicher frei. Automatisch: auf der GPU nach jedem Dokument – vor der KI-Analyse, damit ein lokales Modell (Ollama, llama.cpp) auf derselben GPU ihn bekommt; auf der CPU nach 10 Minuten Leerlauf. Erneutes Laden dauert ein paar Sekunden.',
  'Straighten rotated pages': 'Gedrehte Seiten ausrichten',
  'Detects pages scanned sideways or upside down.': 'Erkennt seitlich oder kopfüber gescannte Seiten.',
  '“Poor text” below score': '„Schlechter Text“ unter Bewertung',
  'Text quality is rated 0–100. Lower values read fewer documents automatically.':
    'Die Textqualität wird mit 0–100 bewertet. Bei niedrigeren Werten werden automatisch weniger Dokumente gelesen.',
  'Single sign-on (OpenID Connect)': 'Single Sign-on (OpenID Connect)',
  'Sign in with Authentik, Keycloak, Authelia, Zitadel, Pocket ID or any other OpenID Connect provider.':
    'Anmelden mit Authentik, Keycloak, Authelia, Zitadel, Pocket ID oder jedem anderen OpenID-Connect-Anbieter.',
  'Issuer URL': 'Issuer-URL',
  'e.g. https://auth.example.com/application/o/paperless-ai/ (Authentik) or https://sso.example.com/realms/home (Keycloak)':
    'z. B. https://auth.example.com/application/o/paperless-ai/ (Authentik) oder https://sso.example.com/realms/home (Keycloak)',
  'Public address of Paperless-AI': 'Öffentliche Adresse von Paperless-AI',
  'As your browser opens it. Empty: the address of the current request.':
    'So, wie dein Browser sie öffnet. Leer: die Adresse der aktuellen Anfrage.',
  'Client ID': 'Client-ID',
  'Client secret': 'Client-Secret',
  'Empty for a public client.': 'Leer bei einem öffentlichen Client.',
  'Redirect URI to register at the provider': 'Beim Anbieter einzutragende Redirect-URI',
  'Redirect URI': 'Redirect-URI',
  'Post-logout redirect URI (if the provider asks for one): {url}':
    'Redirect-URI nach dem Abmelden (falls der Anbieter danach fragt): {url}',
  'Paperless-AI sees itself as {server}, your browser opens {browser} – the sign-in would come back to the wrong address. Enter the public address above (or {env}), or let the reverse proxy send X-Forwarded-Proto and X-Forwarded-Host.':
    'Paperless-AI sieht sich selbst als {server}, dein Browser öffnet {browser} – die Anmeldung käme an der falschen Adresse zurück. Trag oben die öffentliche Adresse ein (oder {env}) oder lass den Reverse-Proxy X-Forwarded-Proto und X-Forwarded-Host senden.',
  'Test provider': 'Anbieter testen',
  'Button label': 'Beschriftung des Buttons',
  Scopes: 'Scopes',
  'Add “groups” if your provider needs it for the groups claim.':
    'Füge „groups“ hinzu, wenn dein Anbieter es für den Gruppen-Claim braucht.',
  'User name claim': 'Benutzernamen-Claim',
  'For new accounts; falls back to email, name and sub.': 'Für neue Konten; ersatzweise email, name und sub.',
  'Groups claim': 'Gruppen-Claim',
  'Allowed groups': 'Erlaubte Gruppen',
  'Apps that may sign in with single sign-on': 'Apps, die sich per Single Sign-on anmelden dürfen',
  'The address the app returns to, as its documentation names it. Empty: apps sign in with a password or an API key.':
    'Die Adresse, zu der die App zurückkehrt, wie ihre Doku sie nennt. Leer: Apps melden sich mit Passwort oder API-Schlüssel an.',
  'The app opens the sign-in of your provider in the browser; afterwards you confirm in Paperless-AI that the app may sign in, and it gets a personal API key (Settings → API keys). Only add addresses of apps you trust: the sign-in goes to whatever app waits at the address.':
    'Die App öffnet die Anmeldung deines Anbieters im Browser; danach bestätigst du in Paperless-AI, dass die App sich anmelden darf, und sie bekommt einen persönlichen API-Schlüssel (Einstellungen → API-Schlüssel). Trage nur Adressen von Apps ein, denen du vertraust: Die Anmeldung geht an die App, die unter der Adresse wartet.',
  'e.g. paperlessai://auth': 'z. B. paperlessai://auth',
  'Only members of one of these groups may sign in. Empty: everyone your provider lets through.':
    'Nur Mitglieder einer dieser Gruppen dürfen sich anmelden. Leer: alle, die dein Anbieter durchlässt.',
  'e.g. paperless-admins': 'z. B. paperless-admins',
  'Without allowed groups, everyone your provider lets through for this application can sign in – and every Paperless-AI account can change all settings. Restrict access at the provider (e.g. application bindings in Authentik) or name allowed groups here.':
    'Ohne erlaubte Gruppen kann sich jeder anmelden, den dein Anbieter für diese Anwendung durchlässt – und jedes Paperless-AI-Konto kann alle Einstellungen ändern. Schränke den Zugriff beim Anbieter ein (z. B. mit Application Bindings in Authentik) oder nenne hier erlaubte Gruppen.',
  'Create accounts automatically': 'Konten automatisch erstellen',
  'On the first sign-in. Off: only accounts linked in Settings → Account can sign in.':
    'Bei der ersten Anmeldung. Aus: Nur unter Einstellungen → Konto verknüpfte Konten können sich anmelden.',
  'Sign out at the provider too': 'Auch beim Anbieter abmelden',
  'Signing out of Paperless-AI also ends the session at the provider (if it supports it).':
    'Das Abmelden von Paperless-AI beendet auch die Sitzung beim Anbieter (falls er das unterstützt).',
  'Sign in with user name and password': 'Mit Benutzername und Passwort anmelden',
  'Off: only single sign-on. Two-factor authentication applies to the password login only.':
    'Aus: nur Single Sign-on. Die Zwei-Faktor-Authentifizierung gilt nur für die Anmeldung mit Passwort.',
  'To switch it off, link your account with single sign-on first (Settings → Account) – otherwise you could not sign in any more.':
    'Um das abzuschalten, verknüpfe zuerst dein Konto mit Single Sign-on (Einstellungen → Konto) – sonst könntest du dich nicht mehr anmelden.',
  'Can be switched off once single sign-on is set up.': 'Lässt sich abschalten, sobald Single Sign-on eingerichtet ist.',

  // components/singleSignOn.tsx
  'Unlink single sign-on?': 'Single Sign-on trennen?',
  'Afterwards you sign in with your user name and password only. You can link the account again at any time.':
    'Danach meldest du dich nur noch mit Benutzername und Passwort an. Du kannst das Konto jederzeit wieder verknüpfen.',
  Unlink: 'Trennen',
  'Single sign-on unlinked': 'Single Sign-on getrennt',
  'Single sign-on': 'Single Sign-on',
  Linked: 'Verknüpft',
  'Signing in with single sign-on skips the two-factor code of Paperless-AI – protect the account at your provider with multi-factor authentication.':
    'Die Anmeldung per Single Sign-on überspringt den Zwei-Faktor-Code von Paperless-AI – schütze das Konto bei deinem Anbieter mit Multi-Faktor-Authentifizierung.',
  'This account was created by single sign-on and has no password – it signs in with single sign-on only.':
    'Dieses Konto wurde per Single Sign-on angelegt und hat kein Passwort – es meldet sich nur per Single Sign-on an.',
  'The password login is switched off – the link cannot be removed (you could not sign in any more).':
    'Die Anmeldung mit Passwort ist abgeschaltet – die Verknüpfung lässt sich nicht entfernen (du könntest dich sonst nicht mehr anmelden).',
  'Link this account once – afterwards you can sign in with single sign-on. You are sent to your provider and come back here.':
    'Verknüpfe dieses Konto einmalig – danach kannst du dich per Single Sign-on anmelden. Du wirst zu deinem Anbieter weitergeleitet und kommst hierher zurück.',
  'Link with single sign-on': 'Mit Single Sign-on verknüpfen',
  'Single sign-on is not set up (Settings → Sign-in).': 'Single Sign-on ist nicht eingerichtet (Einstellungen → Anmeldung).',

  // components/twoFactor.tsx
  'Two-factor authentication': 'Zwei-Faktor-Authentifizierung',
  'since {date}': 'seit {date}',
  '{n} recovery code left': '{n} Wiederherstellungscode übrig',
  '{n} recovery codes left': '{n} Wiederherstellungscodes übrig',
  'Only a few recovery codes are left – create new ones and store them in a safe place.':
    'Nur noch wenige Wiederherstellungscodes übrig – erstelle neue und bewahre sie an einem sicheren Ort auf.',
  'API keys (webhooks, scripts, browser extension) keep working without a code.':
    'API-Schlüssel (Webhooks, Skripte, Browsererweiterung) funktionieren weiterhin ohne Code.',
  'New recovery codes': 'Neue Wiederherstellungscodes',
  'Switch off': 'Ausschalten',
  'Not enabled. Signing in needs only your password.': 'Nicht aktiviert. Zum Anmelden genügt dein Passwort.',
  'Set up': 'Einrichten',
  'Two-factor authentication switched off': 'Zwei-Faktor-Authentifizierung ausgeschaltet',
  'Two-factor authentication enabled – other sessions were signed out':
    'Zwei-Faktor-Authentifizierung aktiviert – andere Sitzungen wurden abgemeldet',
  'Set up two-factor authentication': 'Zwei-Faktor-Authentifizierung einrichten',
  Enable: 'Aktivieren',
  '1. Scan the QR code with your authenticator app – or enter the key by hand.':
    '1. Scanne den QR-Code mit deiner Authenticator-App – oder gib den Schlüssel von Hand ein.',
  'QR code for the authenticator app': 'QR-Code für die Authenticator-App',
  Key: 'Schlüssel',
  'Secret key': 'Geheimer Schlüssel',
  'Key copied': 'Schlüssel kopiert',
  'Copying failed': 'Kopieren fehlgeschlagen',
  'Copy key': 'Schlüssel kopieren',
  '2. Enter the 6-digit code the app shows and your password.': '2. Gib den 6-stelligen Code aus der App und dein Passwort ein.',
  'Code from the app': 'Code aus der App',
  'Current password': 'Aktuelles Passwort',
  'Switch off two-factor authentication?': 'Zwei-Faktor-Authentifizierung ausschalten?',
  'Create new codes': 'Neue Codes erstellen',
  'The old recovery codes stop working.': 'Die alten Wiederherstellungscodes funktionieren dann nicht mehr.',
  'Signing in will need only your password again.': 'Zum Anmelden genügt dann wieder dein Passwort.',
  'Confirm with your password and a code from the app (or a recovery code).':
    'Bestätige mit deinem Passwort und einem Code aus der App (oder einem Wiederherstellungscode).',
  Code: 'Code',
  'Paperless-AI recovery codes ({date})': 'Paperless-AI-Wiederherstellungscodes ({date})',
  'Each code works once.': 'Jeder Code funktioniert einmal.',
  'Your recovery codes': 'Deine Wiederherstellungscodes',
  'I have stored them': 'Ich habe sie gespeichert',
  'Store these codes in a safe place (password manager, printout). They are shown only now. Each code signs you in once if your phone is not at hand.':
    'Bewahre diese Codes an einem sicheren Ort auf (Passwort-Manager, Ausdruck). Sie werden nur jetzt angezeigt. Jeder Code meldet dich einmal an, wenn dein Handy nicht zur Hand ist.',
  'Recovery codes': 'Wiederherstellungscodes',
  'Recovery codes copied': 'Wiederherstellungscodes kopiert',
  Download: 'Herunterladen',

  // components/avatarEditor.tsx
  'The picture is larger than 2 MB': 'Das Bild ist größer als 2 MB',
  'Profile picture saved': 'Profilbild gespeichert',
  'Profile picture removed': 'Profilbild entfernt',
  'Choose a profile picture': 'Profilbild auswählen',
  'Change picture': 'Bild ändern',
  'Upload picture': 'Bild hochladen',

  // components/mailOAuthCard.tsx
  'E-mail sign-in (OAuth)': 'E-Mail-Anmeldung (OAuth)',
  'Redirect URI to register at Microsoft and Google': 'Bei Microsoft und Google einzutragende Redirect-URI',
  'E-mail redirect URI': 'E-Mail-Redirect-URI',
  'Google accepts it only with https:// (or http://localhost). Behind a reverse proxy, set the public address of Paperless-AI under Settings → Sign-in (single sign-on) first.':
    'Google akzeptiert sie nur mit https:// (oder http://localhost). Hinter einem Reverse-Proxy trägst du zuerst die öffentliche Adresse von Paperless-AI unter Einstellungen → Anmeldung (Single Sign-on) ein.',
  'Microsoft Entra admin center → App registrations → New registration: account types “any organizational directory and personal Microsoft accounts” (or only yours), platform “Web” with the redirect URI above. Then Certificates & secrets → New client secret, and API permissions → Add → APIs my organization uses → “Office 365 Exchange Online” → Delegated → IMAP.AccessAsUser.All (plus offline_access, openid, email from Microsoft Graph).':
    'Microsoft Entra Admin Center → App-Registrierungen → Neue Registrierung: Kontotypen „Konten in einem beliebigen Organisationsverzeichnis und persönliche Microsoft-Konten“ (oder nur deine), Plattform „Web“ mit der Redirect-URI oben. Dann Zertifikate & Geheimnisse → Neuer geheimer Clientschlüssel und API-Berechtigungen → Berechtigung hinzufügen → Von meiner Organisation verwendete APIs → „Office 365 Exchange Online“ → Delegierte Berechtigungen → IMAP.AccessAsUser.All (dazu offline_access, openid, email aus Microsoft Graph).',
  'Application (client) ID': 'Anwendungs-ID (Client)',
  Tenant: 'Mandant',
  '“common” for any account, “consumers” for Outlook.com only, or your directory (tenant) ID.':
    '„common“ für jedes Konto, „consumers“ nur für Outlook.com oder deine Verzeichnis-ID (Mandant).',
  'Google Cloud console → APIs & Services → OAuth consent screen (add the scope https://mail.google.com/ and, while the app is in testing, your accounts as test users) → Credentials → Create credentials → OAuth client ID, type “Web application”, with the redirect URI above.':
    'Google Cloud Console → APIs & Dienste → OAuth-Zustimmungsbildschirm (füge den Bereich https://mail.google.com/ hinzu und, solange die App im Test ist, deine Konten als Testnutzer) → Anmeldedaten → Anmeldedaten erstellen → OAuth-Client-ID, Typ „Webanwendung“, mit der Redirect-URI oben.',

  // components/SupportReminder.tsx
  'Enjoying Paperless-AI?': 'Gefällt dir Paperless-AI?',
  'Maybe later': 'Vielleicht später',
  'Paperless-AI is free and open source and is developed in my spare time. If it saves you time and keeps your archive tidy, please consider supporting the project – every contribution helps to keep it going.':
    'Paperless-AI ist kostenlos und Open Source und wird in meiner Freizeit entwickelt. Wenn es dir Zeit spart und dein Archiv ordentlich hält, unterstütze doch das Projekt – jeder Beitrag hilft, es am Leben zu halten.',
  'Ways to support the project': 'Möglichkeiten, das Projekt zu unterstützen',
  'Support on {name}': 'Auf {name} unterstützen',
  '“Maybe later” hides this for {n} days. You can find it again in the account menu.':
    '„Vielleicht später“ blendet das für {n} Tage aus. Du findest es jederzeit im Kontomenü wieder.',
  'Archive & data': 'Archiv & Daten',
  'AI & processing': 'KI & Verarbeitung',
  'Access & integrations': 'Zugang & Integrationen',
  'System & diagnostics': 'System & Diagnose',
  'Archive & connection': 'Archiv & Verbindung',
  'Processing & fields': 'Verarbeitung & Felder',
  'Prompts & rules': 'Prompts & Regeln',
  'Settings section': 'Bereich der Einstellungen',
  'Takes documents of a Paperless-ngx into this archive, with new ids.': 'Übernimmt Dokumente aus einem Paperless-ngx in dieses Archiv, mit neuen IDs.',
  'Moves the documents of Paperless-ngx into the built-in archive, with their ids.': 'Zieht die Dokumente aus Paperless-ngx ins integrierte Archiv um, mit ihren IDs.',
  'Open the assistant': 'Assistent öffnen',
  'Test in playground': 'Im Playground testen',
};

export default de;
