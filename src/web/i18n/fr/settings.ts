/** French texts – see src/web/lib/i18n.tsx. Key: the English text in the code. */
const fr: Record<string, string> = {
  // components/settingsForms.tsx: OCR engine and vision model (#1055)
  'Enable OCR': 'Activer l’OCR',
  Engine: 'Moteur',
  'Runs on this server. The models (6 to 140 MB, depending on the choice below) are downloaded on first use into the data directory.':
    'Fonctionne sur ce serveur. Les modèles (de 6 à 140 Mo selon le choix ci-dessous) sont téléchargés à la première utilisation dans le dossier de données.',
  'PaddleOCR (local, on this server)': 'PaddleOCR (local, sur ce serveur)',
  'Vision model (Ollama or OpenAI-compatible API)': 'Modèle de vision (Ollama ou API compatible OpenAI)',
  'PaddleOCR settings for the OCR API server (it always reads with PaddleOCR):':
    'Réglages PaddleOCR du serveur d’API OCR (il lit toujours avec PaddleOCR) :',
  Provider: 'Fournisseur',
  'OpenAI-compatible API (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI …)':
    'API compatible OpenAI (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI…)',
  Address: 'Adresse',
  'The base address with /v1.': 'L’adresse de base avec /v1.',
  'A model that reads images, e.g. glm-ocr, qwen2.5vl, minicpm-v.':
    'Un modèle capable de lire des images, par ex. glm-ocr, qwen2.5vl, minicpm-v.',
  'Empty for servers without a key.': 'Vide pour les serveurs sans clé.',
  'Time per page (seconds)': 'Temps par page (secondes)',
  'Time between pages (seconds)': 'Temps entre les pages (secondes)',
  'For services with a rate limit, e.g. 4 for at most 15 pages a minute. 0: no pause.':
    'Pour les services à débit limité, par ex. 4 pour 15 pages par minute au maximum. 0 : aucune pause.',
  'At least this long between the starts of two page requests. After a rate limit (HTTP 429) the pages slow down by themselves, a page is tried again, and a document continues after the pages it has already read.':
    'Délai minimal entre le début de deux requêtes de page. Après une limite de débit (HTTP 429), les pages ralentissent d’elles-mêmes, la page est retentée et le document reprend après les pages déjà lues.',
  'Instruction (optional)': 'Instruction (facultatif)',
  'Empty: transcribe the page exactly, nothing else. Models made for OCR often want their own short instruction, e.g. glm-ocr: Text Recognition:':
    'Vide : transcrire la page à l’identique, rien d’autre. Les modèles conçus pour l’OCR demandent souvent leur propre instruction courte, par ex. glm-ocr : Text Recognition:',
  'The pages are sent as images to this server. With a cloud service, your documents leave your network.':
    'Les pages sont envoyées à ce serveur sous forme d’images. Avec un service cloud, vos documents quittent votre réseau.',
  'Test with a sample page': 'Tester avec une page d’exemple',
  'Answer of the model': 'Réponse du modèle',
  // OCR options (src/shared/ocr.ts)
  'Latin script – German, English, French, Spanish, Italian, Dutch, Polish, … (30+ languages)':
    'Alphabet latin : allemand, anglais, français, espagnol, italien, néerlandais, polonais… (plus de 30 langues)',
  'English only': 'Anglais seulement',
  'Chinese, English, Japanese': 'Chinois, anglais, japonais',
  'Cyrillic – Russian, Bulgarian, Serbian, …': 'Cyrillique : russe, bulgare, serbe…',
  'East Slavic – Russian, Ukrainian, Belarusian': 'Slave oriental : russe, ukrainien, biélorusse',
  Greek: 'Grec',
  'Arabic script': 'Alphabet arabe',
  'Devanagari – Hindi, Marathi, Nepali, …': 'Devanagari : hindi, marathi, népalais…',
  Korean: 'Coréen',
  Thai: 'Thaï',
  Tamil: 'Tamoul',
  Telugu: 'Télougou',
  Fast: 'Rapide',
  Accurate: 'Précis',
  'Fast – good for clean scans and large print': 'Rapide : convient aux numérisations nettes et aux gros caractères',
  'Balanced – recommended': 'Équilibré : recommandé',
  'Accurate – small print and difficult scans (larger model, slow on CPU)':
    'Précis : petits caractères et numérisations difficiles (modèle plus gros, lent sur processeur)',
  Tiny: 'Minuscule',
  Small: 'Petit',
  Medium: 'Moyen',
  'Tiny – fastest, least memory (6 MB download, no Japanese)':
    'Minuscule : le plus rapide, le moins de mémoire (6 Mo à télécharger, pas de japonais)',
  'Small – recommended (31 MB download)': 'Petit : recommandé (31 Mo à télécharger)',
  'Medium – most accurate, slow on the CPU (139 MB download)':
    'Moyen : le plus précis, lent sur processeur (139 Mo à télécharger)',
  'Automatic – GPU: after each document': 'Automatique, sur GPU : après chaque document',
  'After each document': 'Après chaque document',
  'After 10 idle minutes': 'Après 10 minutes d’inactivité',
  'PP-OCRv6 tiny does not read Japanese – PP-OCRv5 is used (small and medium do)':
    'PP-OCRv6 minuscule ne lit pas le japonais : PP-OCRv5 est utilisé (petit et moyen le lisent)',
  'PP-OCRv6 does not read {language} – PP-OCRv5 is used': 'PP-OCRv6 ne lit pas : {language}. PP-OCRv5 est utilisé',
  'Select|field type': 'Sélection',
  // components/settingsForms.tsx
  'Stored – leave empty to keep the current value': 'Enregistré. Laissez vide pour garder la valeur actuelle',
  'Removed when you save': 'Effacé à l’enregistrement',
  'Remove the stored value': 'Effacer la valeur enregistrée',
  Clear: 'Effacer',
  'Paperless-ngx URL': 'URL de Paperless-ngx',
  'Address Paperless-AI uses to reach Paperless-ngx, e.g. http://paperless:8000 (without /api).':
    'Adresse avec laquelle Paperless-AI joint Paperless-ngx, par ex. http://paperless:8000 (sans /api).',
  'API token': 'Jeton d’API',
  'Paperless → profile menu → “My Profile” → API Auth Token.':
    'Paperless → menu du profil → « Mon profil » → Jeton d’authentification API.',
  'Token of the Paperless user': 'Jeton de l’utilisateur Paperless',
  'Public URL (optional)': 'URL publique (facultatif)',
  'Used for links that open in your browser, if it differs from the URL above.':
    'Utilisée pour les liens qui s’ouvrent dans votre navigateur, si elle diffère de l’URL ci-dessus.',
  'Test connection': 'Tester la connexion',
  'GPT models via api.openai.com': 'Modèles GPT via api.openai.com',
  'Claude models via api.anthropic.com': 'Modèles Claude via api.anthropic.com',
  'Local models, fully private': 'Modèles locaux, entièrement privés',
  'OpenAI-compatible': 'Compatible OpenAI',
  'Deployments in Azure': 'Déploiements dans Azure',
  'Must be a JSON object': 'Doit être un objet JSON',
  'Invalid JSON': 'JSON non valide',
  'The provider returned no models': 'Le fournisseur n’a renvoyé aucun modèle',
  'Load the models offered by the provider': 'Charger les modèles proposés par le fournisseur',
  Load: 'Charger',
  'Use {model}': 'Utiliser {model}',
  'OpenAI shut {model} down on {date} – requests to it fail. Its recommended replacement is {replacement}.':
    'OpenAI a arrêté {model} le {date} : les requêtes vers ce modèle échouent. Le remplaçant recommandé est {replacement}.',
  'OpenAI shuts {model} down on {date}. Its recommended replacement is {replacement}.':
    'OpenAI arrête {model} le {date}. Le remplaçant recommandé est {replacement}.',
  'AI provider': 'Fournisseur d’IA',
  'Provider set by {name}': 'Fournisseur défini par {name}',
  'API key': 'Clé API',
  Model: 'Modèle',
  'A small, fast model is enough for document analysis – the suggestions are the models of your account. Reasoning models run with low reasoning effort.':
    'Un petit modèle rapide suffit pour analyser les documents. Les modèles proposés sont ceux de votre compte. Les modèles à raisonnement sont utilisés avec un effort de raisonnement faible.',
  'console.anthropic.com → API keys': 'console.anthropic.com → API keys',
  'Haiku is fast and inexpensive for document analysis; Sonnet and Opus are more thorough for difficult documents – the suggestions are the current models.':
    'Haiku est rapide et peu coûteux pour analyser les documents ; Sonnet et Opus sont plus minutieux pour les documents difficiles. Les modèles proposés sont les modèles actuels.',
  'Base URL (optional)': 'URL de base (facultatif)',
  'Only for an API gateway or proxy – leave empty for api.anthropic.com.':
    'Seulement pour une passerelle d’API ou un proxy. Laissez vide pour api.anthropic.com.',
  'Ollama URL': 'URL d’Ollama',
  'From Docker use e.g. http://host.docker.internal:11434': 'Depuis Docker, utilisez par ex. http://host.docker.internal:11434',
  'Models with JSON / structured output support work best – the suggestions are the models installed in Ollama.':
    'Les modèles qui gèrent le JSON ou les sorties structurées conviennent le mieux. Les modèles proposés sont ceux installés dans Ollama.',
  'Context size (num_ctx)': 'Taille du contexte (num_ctx)',
  'Tokens for prompt, thinking and answer. A fixed size keeps the model loaded – Ollama reloads it whenever num_ctx changes. 0 = sized per document. Larger sizes need more (V)RAM.':
    'Tokens pour le prompt, la réflexion et la réponse. Une taille fixe garde le modèle chargé : Ollama le recharge à chaque changement de num_ctx. 0 = taille adaptée à chaque document. Une taille plus grande demande plus de mémoire (vidéo).',
  Thinking: 'Réflexion',
  'For thinking models (qwen3, gpt-oss, deepseek-r1 …). Off is much faster and gives non-thinking models the whole context window.':
    'Pour les modèles à réflexion (qwen3, gpt-oss, deepseek-r1…). Désactivée, l’analyse est beaucoup plus rapide et les modèles sans réflexion disposent de toute la fenêtre de contexte.',
  'Model default': 'Réglage du modèle',
  Off: 'Désactivé',
  On: 'Activé',
  'Low (gpt-oss)': 'Faible (gpt-oss)',
  'Medium (gpt-oss)': 'Moyen (gpt-oss)',
  'High (gpt-oss)': 'Élevé (gpt-oss)',
  'Keep model loaded (optional)': 'Garder le modèle chargé (facultatif)',
  'Ollama keep_alive, e.g. "5m", "1h" or "0" to unload right after each request.':
    'keep_alive d’Ollama, par ex. "5m", "1h" ou "0" pour décharger juste après chaque requête.',
  'Ollama default': 'Réglage d’Ollama',
  'Unload the model when the queue is empty': 'Décharger le modèle quand la file d’attente est vide',
  'Base URL': 'URL de base',
  'OpenAI-compatible endpoint including the version, e.g. https://api.deepseek.com/v1 or https://openrouter.ai/api/v1':
    'Point d’accès compatible OpenAI, version comprise, par ex. https://api.deepseek.com/v1 ou https://openrouter.ai/api/v1',
  'Leave empty if the endpoint needs no key.': 'Laissez vide si le point d’accès ne demande pas de clé.',
  'Extra request parameters (optional)': 'Paramètres de requête supplémentaires (facultatif)',
  'JSON object added to every request. Turn off thinking on vLLM / llama.cpp: {vllm}, OpenRouter: {openrouter}':
    'Objet JSON ajouté à chaque requête. Pour désactiver la réflexion avec vLLM / llama.cpp : {vllm}, avec OpenRouter : {openrouter}',
  Endpoint: 'Point d’accès',
  'Deployment name': 'Nom du déploiement',
  'API version': 'Version de l’API',
  'Advanced model settings': 'Réglages avancés du modèle',
  'Context window (tokens)': 'Fenêtre de contexte (tokens)',
  'Long documents are truncated to fit.': 'Les longs documents sont tronqués pour y tenir.',
  'Answer tokens': 'Tokens de réponse',
  "Reserved for the model's answer.": 'Réservés à la réponse du modèle.',
  Temperature: 'Température',
  'Low values = consistent results.': 'Valeurs basses = résultats réguliers.',
  '0 reads most exactly.': '0 donne la lecture la plus exacte.',
  'Max. page size (px)': 'Taille maximale de page (px)',
  'Longest side of a page image. Smaller needs less GPU memory.':
    'Plus grand côté de l’image d’une page. Plus petit, il demande moins de mémoire GPU.',
  'Timeout (seconds)': 'Délai maximal (secondes)',
  'The whole request. With a local model this includes loading the model and reading the document before the first word.':
    'Pour la requête entière. Avec un modèle local, cela comprend le chargement du modèle et la lecture du document avant le premier mot.',
  'Test AI connection': 'Tester la connexion à l’IA',
  'Every 5 minutes': 'Toutes les 5 minutes',
  'Every 15 minutes': 'Toutes les 15 minutes',
  'Every 30 minutes': 'Toutes les 30 minutes',
  Hourly: 'Toutes les heures',
  'Daily at 02:00': 'Tous les jours à 02:00',
  'Process new documents automatically': 'Traiter automatiquement les nouveaux documents',
  'Off: no document goes to the AI by itself, also not a new one in the built-in archive. It is stored and read; “Scan now” analyses the documents that wait.':
    'Désactivé : aucun document n’est envoyé de lui-même à l’IA, pas même un nouveau dans l’archive intégrée. Il est enregistré et lu ; « Rechercher maintenant » analyse les documents en attente.',
  'Scan interval (cron)': 'Intervalle de recherche (cron)',
  'Five-field cron expression in server time, e.g. */30 * * * * = every 30 minutes, 0 * * * * = at every full hour.':
    'Expression cron à cinq champs, à l’heure du serveur, par ex. */30 * * * * = toutes les 30 minutes, 0 * * * * = à chaque heure pile.',
  Presets: 'Préréglages',
  'Presets…': 'Préréglages…',
  'Parallel analyses': 'Analyses en parallèle',
  'Use 1 for local models; cloud APIs can handle 2–4.': 'Mettez 1 pour les modèles locaux ; les API cloud en acceptent de 2 à 4.',
  'Only process documents with specific tags': 'Traiter seulement les documents avec certaines étiquettes',
  'Trigger tags': 'Étiquettes de déclenchement',
  'Documents with at least one of these tags are processed.':
    'Les documents qui ont au moins une de ces étiquettes sont traités.',
  'e.g. pre-process': 'par ex. pre-process',
  'Remove trigger tags after processing': 'Retirer les étiquettes de déclenchement après le traitement',
  'Re-adding a trigger tag later processes the document again.':
    'Remettre plus tard une étiquette de déclenchement traite à nouveau le document.',
  'All documents of your archive will be analyzed. With large archives and paid APIs this can be expensive.':
    'Tous les documents de votre archive seront analysés. Avec une grande archive et une API payante, cela peut coûter cher.',
  'Exclude tags': 'Étiquettes d’exclusion',
  'Documents with any of these tags are never sent to the AI automatically (scan, Paperless workflow, new in the built-in archive), even if they match the filters above. Manual review and the OCR page still work.':
    'Les documents qui ont une de ces étiquettes ne sont jamais envoyés automatiquement à l’IA (recherche, workflow Paperless, nouveaux dans l’archive intégrée), même s’ils passent les filtres ci-dessus. La vérification manuelle et la page OCR fonctionnent toujours.',
  'e.g. do-not-ai': 'par ex. do-not-ai',
  'Mark processed documents with a tag': 'Marquer les documents traités avec une étiquette',
  'Tag name': 'Nom de l’étiquette',
  'Retries for failed documents': 'Nouvelles tentatives pour les documents en échec',
  'Generate a meaningful title': 'Générer un titre parlant',
  'Assign thematic tags (existing tags are kept)':
    'Attribuer des étiquettes thématiques (les étiquettes existantes sont gardées)',
  'Detect the sender': 'Reconnaître l’expéditeur',
  'Classify the document': 'Classer le document',
  'Document date': 'Date du document',
  'Extract the date of the document': 'Extraire la date du document',
  'Custom fields': 'Champs personnalisés',
  'Fill the custom fields configured below': 'Remplir les champs personnalisés définis ci-dessous',
  'Appointments & deadlines': 'Rendez-vous et échéances',
  'Find due dates, appointments and deadlines for the calendar (iCal subscription)':
    'Trouver les échéances, rendez-vous et dates limites pour le calendrier (abonnement iCal)',
  'Overwrite existing correspondents': 'Remplacer les correspondants existants',
  "Off: the AI only fills in empty correspondents and keeps the ones set by you or Paperless' matching.":
    'Désactivé : l’IA remplit seulement les correspondants vides et garde ceux que vous ou la correspondance automatique de Paperless avez définis.',
  'Share created tags, correspondents and types': 'Partager les étiquettes, correspondants et types créés',
  'New objects get no owner, so every Paperless user can see and use them. Off: they belong to the API user.':
    'Les nouveaux objets n’ont pas de propriétaire, donc tous les utilisateurs de Paperless peuvent les voir et les utiliser. Désactivé : ils appartiennent à l’utilisateur de l’API.',
  'Restrict the AI to existing values': 'Limiter l’IA aux valeurs existantes',
  'The AI only uses values that already exist in Paperless instead of creating new ones.':
    'L’IA utilise seulement les valeurs déjà présentes dans Paperless, sans en créer de nouvelles.',
  Correspondents: 'Correspondants',
  'Document types': 'Types de document',
  'Send existing tags, correspondents and document types to the AI':
    'Envoyer à l’IA les étiquettes, correspondants et types de document existants',
  'Helps the AI to reuse existing values. Increases the prompt size for large archives.':
    'Aide l’IA à réutiliser les valeurs existantes. Allonge le prompt pour les grandes archives.',
  'Prompt wizard': 'Assistant de prompt',
  'in use': 'utilisé',
  'edited by hand': 'modifié à la main',
  'Open wizard': 'Ouvrir l’assistant',
  'Start wizard': 'Lancer l’assistant',
  '{n} prompt rule analyse matching documents with other prompts and settings – the system prompt applies to all other documents.':
    '{n} règle de prompt analyse les documents concernés avec un autre prompt et d’autres paramètres. Le prompt système s’applique à tous les autres documents.',
  '{n} prompt rules analyse matching documents with other prompts and settings – the system prompt applies to all other documents.':
    '{n} règles de prompt analysent les documents concernés avec d’autres prompts et paramètres. Le prompt système s’applique à tous les autres documents.',
  'Prompt library': 'Bibliothèque de prompts',
  'System prompt': 'Prompt système',
  'Describe how documents should be analyzed. The required JSON output format is appended automatically. Placeholders:':
    'Décrivez comment les documents doivent être analysés. Le format de sortie JSON requis est ajouté automatiquement. Variables :',
  'Use default prompt': 'Utiliser le prompt par défaut',
  'Only use a fixed list of tags': 'Utiliser seulement une liste fixe d’étiquettes',
  'Replaces the system prompt with a prompt that only assigns tags from this list.':
    'Remplace le prompt système par un prompt qui attribue seulement des étiquettes de cette liste.',
  'Allowed tags': 'Étiquettes autorisées',
  Text: 'Texte',
  'Long text': 'Texte long',
  Integer: 'Nombre entier',
  Number: 'Nombre',
  Monetary: 'Montant',
  Date: 'Date',
  'Yes / No': 'Oui / Non',
  URL: 'URL',
  'Set by {name}': 'Défini par {name}',
  'No custom fields configured. Add fields the AI should fill (e.g. invoice amount, invoice number, due date).':
    'Aucun champ personnalisé configuré. Ajoutez les champs que l’IA doit remplir (par ex. montant, numéro de facture, échéance).',
  'Invoice amount': 'Montant de la facture',
  Type: 'Type',
  Currency: 'Devise',
  'Hint for the AI (optional)': 'Indication pour l’IA (facultatif)',
  'Total amount incl. VAT': 'Montant total TTC',
  'Move up': 'Monter',
  'Move down': 'Descendre',
  'Add custom field': 'Ajouter un champ personnalisé',
  'Fields that do not exist in Paperless yet are created when you save. Select fields must exist in Paperless – the AI picks one of their options.':
    'Les champs qui n’existent pas encore dans Paperless sont créés à l’enregistrement. Les champs de sélection doivent déjà exister dans Paperless : l’IA choisit une de leurs options.',
  'Add data from an external API to the prompt': 'Ajouter au prompt des données d’une API externe',
  Method: 'Méthode',
  'Timeout (ms)': 'Délai maximal (ms)',
  'Headers (JSON)': 'En-têtes (JSON)',
  'Body (JSON, POST/PUT only)': 'Corps (JSON, POST/PUT seulement)',
  'Transformation (optional)': 'Transformation (facultatif)',
  'JavaScript receiving the response as `data`, e.g. `return data.items.map(i => i.name)`. It runs in a sandbox (QuickJS): it sees only the response – no files, network or server – within 2 s and 64 MB.':
    'JavaScript qui reçoit la réponse dans `data`, par ex. `return data.items.map(i => i.name)`. Il s’exécute dans un bac à sable (QuickJS) : il ne voit que la réponse (ni fichiers, ni réseau, ni serveur), dans la limite de 2 s et 64 Mo.',
  'Test request': 'Tester la requête',
  'Prompt for questions': 'Prompt pour les questions',
  'Empty: automatic (shown) for this model.': 'Vide : automatique (affiché) pour ce modèle.',
  'Empty: no prompt – this model gets none automatically.': 'Vide : aucun prompt. Ce modèle n’en reçoit pas automatiquement.',
  'Prompt for documents': 'Prompt pour les documents',
  'Some embedding models expect a prompt in front of the text. In a prompt, {query} stands for the question, {text} for the passage and {title} for the document title. Example EmbeddingGemma: {queryExample} and {documentExample}. Changing a prompt embeds all documents again.':
    'Certains modèles d’embedding attendent un prompt devant le texte. Dans un prompt, {query} représente la question, {text} le passage et {title} le titre du document. Exemple pour EmbeddingGemma : {queryExample} et {documentExample}. Changer un prompt relance l’embedding de tous les documents.',
  'Your index was built without the prompts this model works better with ({prompts}). Switching to them embeds all documents again; until that is done, the search finds fewer documents by meaning.':
    'Votre index a été construit sans les prompts avec lesquels ce modèle fonctionne mieux ({prompts}). Les adopter relance l’embedding de tous les documents ; en attendant la fin, la recherche par le sens trouve moins de documents.',
  'Use the prompts and re-embed': 'Utiliser les prompts et relancer l’embedding',
  'Built-in multilingual model (runs on the CPU, no external service). Default: Xenova/multilingual-e5-small':
    'Modèle multilingue intégré (fonctionne sur le processeur, sans service externe). Par défaut : Xenova/multilingual-e5-small',
  'Uses the Ollama URL from the AI settings. Default: nomic-embed-text (run "ollama pull nomic-embed-text")':
    'Utilise l’URL d’Ollama des paramètres de l’IA. Par défaut : nomic-embed-text (lancez « ollama pull nomic-embed-text »)',
  'Uses the OpenAI API key. Default: text-embedding-3-small': 'Utilise la clé API d’OpenAI. Par défaut : text-embedding-3-small',
  'Uses the base URL / key of the OpenAI-compatible provider. Default: text-embedding-3-small':
    'Utilise l’URL de base et la clé du fournisseur compatible OpenAI. Par défaut : text-embedding-3-small',
  'Uses the Azure endpoint and key; enter the name of your embedding deployment as model.':
    'Utilise le point d’accès et la clé Azure ; indiquez comme modèle le nom de votre déploiement d’embedding.',
  'Keyword search only (BM25). Smallest footprint, no semantic search.':
    'Recherche par mots-clés seulement (BM25). La plus légère, sans recherche sémantique.',
  'Enable “Ask your archive”': 'Activer « Interroger vos archives »',
  'Embeddings (semantic search)': 'Embeddings (recherche sémantique)',
  'Local model (not installed)': 'Modèle local (non installé)',
  'Local model': 'Modèle local',
  'OpenAI-compatible provider': 'Fournisseur compatible OpenAI',
  'None (keyword search only)': 'Aucun (recherche par mots-clés seulement)',
  'Embedding model': 'Modèle d’embedding',
  'Embedding server (optional)': 'Serveur d’embedding (facultatif)',
  'Empty: the address of the AI provider.': 'Vide : l’adresse du fournisseur d’IA.',
  'API key of the embedding server (optional)': 'Clé API du serveur d’embedding (facultatif)',
  'Empty: the key of the AI provider.': 'Vide : la clé du fournisseur d’IA.',
  'Leave empty for the default. Changing the model re-embeds all documents.':
    'Laissez vide pour la valeur par défaut. Changer de modèle relance l’embedding de tous les documents.',
  Default: 'Par défaut',
  'Documents per answer': 'Documents par réponse',
  'How many documents are given to the AI.': 'Combien de documents sont donnés à l’IA.',
  'Context budget (tokens)': 'Budget de contexte (tokens)',
  'Maximum size of the document excerpts.': 'Taille maximale des extraits de documents.',
  'Keep index up to date automatically': 'Tenir l’index à jour automatiquement',
  'Smart search terms': 'Termes de recherche intelligents',
  'One short additional AI request per question extracts keywords, synonyms and translations (e.g. “rental agreement” → “Mietvertrag”). Noticeably better results; turn off for very slow local models.':
    'Une courte requête de plus à l’IA pour chaque question en tire des mots-clés, des synonymes et des traductions (par ex. « contrat de location » → « Mietvertrag »). Les résultats sont nettement meilleurs ; à désactiver pour les modèles locaux très lents.',
  'Chat instructions (optional)': 'Instructions pour le chat (facultatif)',
  'Added to the built-in rules of the chat and of the chat about one document: language, tone, format or what the AI may answer. The citations [n] and the date of today stay.':
    'Ajoutées aux règles intégrées du chat et du chat sur un seul document : langue, ton, format ou ce que l’IA peut répondre. Les citations [n] et la date du jour restent.',
  'e.g. Never give an estimated amount: say that you cannot find it. For a balance, look for the line that states it instead of adding up transactions.':
    'par ex. Ne donne jamais de montant estimé : dis que tu ne le trouves pas. Pour un solde, cherche la ligne qui l’indique au lieu d’additionner les opérations.',
  'Built-in rules of the chat': 'Règles intégrées du chat',
  'Search instructions (optional)': 'Instructions pour la recherche (facultatif)',
  'Added to the built-in rules of the step that turns a question into search terms, before anything is searched: the words your documents use, how they write dates. They apply to every question.':
    'Ajoutées aux règles intégrées de l’étape qui transforme une question en termes de recherche, avant toute recherche : les mots employés dans vos documents, la façon dont ils écrivent les dates. Elles s’appliquent à toutes les questions.',
  'Used for follow-up questions only while “Smart search terms” is off.':
    'Utilisées seulement pour les questions de suivi tant que « Termes de recherche intelligents » est désactivé.',
  'e.g. For a balance on a day that is not the end of a month, also search for the last day of that month (statements close at month end) and for “closing balance”.':
    'par ex. Pour un solde à une date qui n’est pas la fin du mois, cherche aussi le dernier jour de ce mois (les relevés sont arrêtés en fin de mois) et « solde final ».',
  'Built-in rules of the search terms': 'Règles intégrées des termes de recherche',
  'Max. text per page (tokens)': 'Texte maximal par page (tokens)',
  'Most text the model may write for one page. 4096 is enough for most pages; dense ones (registers, tables) may need 8192. On Ollama a higher value needs more GPU memory.':
    'Quantité maximale de texte que le modèle peut écrire pour une page. 4096 suffit pour la plupart des pages ; les pages denses (registres, tableaux) peuvent demander 8192. Avec Ollama, une valeur plus haute demande plus de mémoire GPU.',
  'Used for:': 'Utilisé pour :',
  'Receives:': 'Reçoit :',
  'Stays on this server.': 'Reste sur ce serveur.',
  'Goes to {host} in your network, not to the internet.': 'Va vers {host}, dans votre réseau, sans passer par Internet.',
  'Leaves your network: goes to {host}.': 'Quitte votre réseau : va vers {host}.',
  'Goes to the address below once it is filled in.': 'Va vers l’adresse ci-dessous une fois qu’elle est renseignée.',
  'The analysis of documents (title, tags, correspondent, document type, dates, custom fields), AI questions and AI fields of workflows, and the chat unless it has a provider of its own.':
    'L’analyse des documents (titre, étiquettes, correspondant, type de document, dates, champs personnalisés), les questions et champs IA des workflows, et le chat, sauf s’il a son propre fournisseur.',
  'The text of each analysed document and the names of your tags, correspondents and document types.':
    'Le texte de chaque document analysé et les noms de vos étiquettes, correspondants et types de document.',
  'The answers of “Ask your archive”, the chat about one document and the smart search terms.':
    'Les réponses de « Interroger vos archives », le chat sur un document et les termes de recherche intelligents.',
  'Each question, the conversation so far and the passages found in your documents.':
    'Chaque question, la conversation jusque-là et les passages trouvés dans vos documents.',
  '(The AI provider of the AI settings.)': '(Le fournisseur d’IA des paramètres de l’IA.)',
  'The search index of “Ask your archive” and the search for each question.':
    'L’index de recherche de « Interroger vos archives » et la recherche faite pour chaque question.',
  'The text of all documents, in passages, and each question.':
    'Le texte de tous les documents, par passages, et chaque question.',
  '(The embedding server is empty: the address and key of the AI provider are used.)':
    '(Le serveur d’embedding est vide : l’adresse et la clé du fournisseur d’IA sont utilisées.)',
  'Reading the pages of documents without a good text layer (OCR).':
    'La lecture des pages de documents sans bonne couche de texte (OCR).',
  'An image of each page that is read.': 'Une image de chaque page lue.',
  'Separate AI provider for the chat': 'Fournisseur d’IA distinct pour le chat',
  'Document processing keeps the AI provider and model from the AI settings. When enabled, the chat and its smart search terms use only the settings below. Nothing is inherited from the main AI settings.':
    'Le traitement des documents garde le fournisseur et le modèle des paramètres de l’IA. Si cette option est activée, le chat et ses termes de recherche intelligents utilisent uniquement les réglages ci-dessous. Rien n’est repris des paramètres principaux de l’IA.',
  'Automatic – no text or poor text': 'Automatique : pas de texte ou texte médiocre',
  'Recommended. Before the AI analysis, documents without text or with garbled text are read with OCR.':
    'Recommandé. Avant l’analyse par l’IA, les documents sans texte ou au texte illisible sont lus par OCR.',
  'Automatic – only documents without text': 'Automatique : seulement les documents sans texte',
  'Only documents for which Paperless has (almost) no text are read before the AI analysis.':
    'Seuls les documents pour lesquels Paperless n’a (presque) pas de texte sont lus avant l’analyse par l’IA.',
  'Automatic – every document': 'Automatique : tous les documents',
  'Every document is read with OCR before the AI analysis. Best text, but costs time for every document.':
    'Chaque document est lu par OCR avant l’analyse par l’IA. Le meilleur texte, mais cela prend du temps pour chaque document.',
  Manual: 'Manuel',
  'OCR only runs when you start it on the OCR page (or via the API). The documents are analyzed by the AI afterwards.':
    'L’OCR ne tourne que si vous le lancez depuis la page OCR (ou par l’API). Les documents sont ensuite analysés par l’IA.',
  '<API key with the permission "OCR API">': '<clé API avec le droit « API OCR »>',
  'Add these lines to the environment of Paperless-ngx (e.g. its {file}) and restart it: it then sends the scans and photos it consumes here instead of reading them with Tesseract. The endpoint is the address at which Paperless-ngx reaches Paperless-AI – in the same Docker network for example {url}.':
    'Ajoutez ces lignes à l’environnement de Paperless-ngx (par ex. son fichier {file}) et redémarrez-le : il envoie alors ici les numérisations et les photos qu’il importe, au lieu de les lire avec Tesseract. Le point d’accès est l’adresse à laquelle Paperless-ngx joint Paperless-AI, par exemple {url} dans le même réseau Docker.',
  'Digital PDFs keep their own text and are not sent. While Paperless-AI cannot be reached, Paperless-ngx cannot consume scans – it stops with an error instead of storing a document without text.':
    'Les PDF numériques gardent leur propre texte et ne sont pas envoyés. Tant que Paperless-AI est injoignable, Paperless-ngx ne peut pas importer de numérisations : il s’arrête avec une erreur plutôt que d’enregistrer un document sans texte.',
  'Other apps': 'Autres applications',
  'Send a file to {endpoint} and get its text back ({json} with the lines and where they are, {text}, or {pdf} for the searchable PDF). Apps that support Azure AI Document Intelligence use the address of Paperless-AI as their endpoint (model {model}).':
    'Envoyez un fichier à {endpoint} et recevez son texte ({json} avec les lignes et leur position, {text}, ou {pdf} pour le PDF interrogeable). Les applications compatibles avec Azure AI Document Intelligence utilisent l’adresse de Paperless-AI comme point d’accès (modèle {model}).',
  'The key is shown only now – copy the lines. It can only have files read, nothing else; revoke it under Settings → API keys.':
    'La clé n’est affichée que maintenant : copiez les lignes. Elle permet seulement de faire lire des fichiers ; révoquez-la dans Paramètres → Clés API.',
  'Create the API key': 'Créer la clé API',
  'Save the settings first. Files are read one after the other; Max. pages per document applies.':
    'Enregistrez d’abord les paramètres. Les fichiers sont lus l’un après l’autre ; le nombre maximal de pages par document s’applique.',
  'OCR is not available': 'L’OCR n’est pas disponible',
  'The OCR libraries (onnxruntime-node, sharp, @hyzyla/pdfium) are not installed in this installation.':
    'Les bibliothèques OCR (onnxruntime-node, sharp, @hyzyla/pdfium) ne sont pas présentes dans cette installation.',
  'When should OCR run?': 'Quand lancer l’OCR ?',
  'Save the OCR text in Paperless': 'Enregistrer le texte OCR dans Paperless',
  'Replaces the document text in Paperless with the OCR result when it scores better than the existing text – the Paperless full-text search improves too. The previous text is kept and can be restored on the OCR page.':
    'Remplace le texte du document dans Paperless par le résultat de l’OCR quand son score est meilleur que celui du texte existant. La recherche plein texte de Paperless s’améliore aussi. L’ancien texte est gardé et peut être restauré depuis la page OCR.',
  'Make searchable PDFs': 'Créer des PDF interrogeables',
  'Lays the OCR text into the PDF as an invisible text layer, exactly where it was read, and uploads it to Paperless-ngx as a new version of the document (needs a Paperless-ngx with document versions). Paperless-ngx then shows that PDF, searchable and selectable, and takes its text; the original stays as the first version.':
    'Place le texte OCR dans le PDF sous forme de couche invisible, exactement là où il a été lu, et l’envoie à Paperless-ngx comme nouvelle version du document (il faut un Paperless-ngx qui gère les versions). Paperless-ngx affiche alors ce PDF, où l’on peut chercher et sélectionner du texte, et reprend son texte ; l’original reste la première version.',
  'OCR API server': 'Serveur d’API OCR',
  'Other applications send files here and get the text and a searchable PDF back – Paperless-ngx as its remote OCR engine, or any app through a simple API. Works on its own, whatever the archive and the setting above: the models load with the first file and are unloaded as set below.':
    'D’autres applications envoient des fichiers ici et reçoivent le texte et un PDF interrogeable : Paperless-ngx comme moteur OCR distant, ou n’importe quelle application par une API simple. Fonctionne seul, quels que soient l’archive et le réglage ci-dessus : les modèles se chargent au premier fichier et sont déchargés selon le réglage ci-dessous.',
  'Language / script': 'Langue / alphabet',
  'The recognition model. “Latin script” covers German, English and most European languages.':
    'Le modèle de reconnaissance. « Alphabet latin » couvre l’allemand, l’anglais et la plupart des langues européennes, dont le français.',
  Quality: 'Qualité',
  '{quality} – with PP-OCRv6 it sets the resolution, the model size sets the models':
    '{quality}. Avec PP-OCRv6, ce réglage fixe la résolution et la taille du modèle fixe les modèles',
  'PP-OCRv5 – all languages': 'PP-OCRv5 : toutes les langues',
  'PP-OCRv6 – Latin, Chinese, Japanese': 'PP-OCRv6 : latin, chinois, japonais',
  'Model size': 'Taille du modèle',
  Device: 'Matériel',
  'NVIDIA GPU support (CUDA) is installed.': 'La prise en charge des GPU NVIDIA (CUDA) est installée.',
  'GPU needs the CUDA image (:latest-cuda) – otherwise the CPU is used.':
    'Le GPU demande l’image CUDA (:latest-cuda), sinon le processeur est utilisé.',
  'Automatic (GPU if available)': 'Automatique (GPU si disponible)',
  'NVIDIA GPU (CUDA)': 'GPU NVIDIA (CUDA)',
  'CPU threads': 'Threads du processeur',
  '0 = automatic (all cores, at most 8).': '0 = automatique (tous les cœurs, 8 au maximum).',
  'Max. pages per document': 'Nombre maximal de pages par document',
  '0 = all pages.': '0 = toutes les pages.',
  'Unload the OCR models': 'Décharger les modèles OCR',
  'Frees their memory. Automatic: on the GPU after each document – before the AI analysis, so that a local model (Ollama, llama.cpp) on the same GPU gets it; on the CPU after 10 idle minutes. Loading them again takes a few seconds.':
    'Libère leur mémoire. Automatique : sur GPU après chaque document, avant l’analyse par l’IA, pour qu’un modèle local (Ollama, llama.cpp) sur le même GPU en profite ; sur processeur après 10 minutes d’inactivité. Les recharger prend quelques secondes.',
  'Straighten rotated pages': 'Redresser les pages tournées',
  'Detects pages scanned sideways or upside down.': 'Détecte les pages numérisées de côté ou à l’envers.',
  '“Poor text” below score': '« Texte médiocre » sous le score',
  'Text quality is rated 0–100. Lower values read fewer documents automatically.':
    'La qualité du texte est notée de 0 à 100. Une valeur plus basse fait lire moins de documents automatiquement.',
  'Single sign-on (OpenID Connect)': 'Authentification unique (OpenID Connect)',
  'Sign in with Authentik, Keycloak, Authelia, Zitadel, Pocket ID or any other OpenID Connect provider.':
    'Connexion avec Authentik, Keycloak, Authelia, Zitadel, Pocket ID ou tout autre fournisseur OpenID Connect.',
  'Issuer URL': 'URL de l’émetteur (issuer)',
  'e.g. https://auth.example.com/application/o/paperless-ai/ (Authentik) or https://sso.example.com/realms/home (Keycloak)':
    'par ex. https://auth.example.com/application/o/paperless-ai/ (Authentik) ou https://sso.example.com/realms/home (Keycloak)',
  'Public address of Paperless-AI': 'Adresse publique de Paperless-AI',
  'As your browser opens it. Empty: the address of the current request.':
    'Telle que votre navigateur l’ouvre. Vide : l’adresse de la requête en cours.',
  'Client ID': 'ID client',
  'Client secret': 'Secret client',
  'Empty for a public client.': 'Vide pour un client public.',
  'Redirect URI to register at the provider': 'URI de redirection à enregistrer chez le fournisseur',
  'Redirect URI': 'URI de redirection',
  'Post-logout redirect URI (if the provider asks for one): {url}':
    'URI de redirection après déconnexion (si le fournisseur en demande une) : {url}',
  'Paperless-AI sees itself as {server}, your browser opens {browser} – the sign-in would come back to the wrong address. Enter the public address above (or {env}), or let the reverse proxy send X-Forwarded-Proto and X-Forwarded-Host.':
    'Paperless-AI se voit à l’adresse {server}, votre navigateur ouvre {browser} : la connexion reviendrait à la mauvaise adresse. Indiquez l’adresse publique ci-dessus (ou {env}), ou faites envoyer X-Forwarded-Proto et X-Forwarded-Host par le proxy inverse.',
  'Test provider': 'Tester le fournisseur',
  'Button label': 'Texte du bouton',
  Scopes: 'Scopes',
  'Add “groups” if your provider needs it for the groups claim.':
    'Ajoutez « groups » si votre fournisseur en a besoin pour le claim des groupes.',
  'User name claim': 'Claim du nom d’utilisateur',
  'For new accounts; falls back to email, name and sub.': 'Pour les nouveaux comptes ; à défaut, email, name puis sub.',
  'Groups claim': 'Claim des groupes',
  'Allowed groups': 'Groupes autorisés',
  'Apps that may sign in with single sign-on': 'Applications autorisées à utiliser l’authentification unique',
  'The address the app returns to, as its documentation names it. Empty: apps sign in with a password or an API key.':
    'L’adresse à laquelle l’application revient, telle que sa documentation l’indique. Vide : les applications se connectent avec un mot de passe ou une clé API.',
  'The app opens the sign-in of your provider in the browser; afterwards you confirm in Paperless-AI that the app may sign in, and it gets a personal API key (Settings → API keys). Only add addresses of apps you trust: the sign-in goes to whatever app waits at the address.':
    'L’application ouvre la connexion de votre fournisseur dans le navigateur ; vous confirmez ensuite dans Paperless-AI qu’elle peut se connecter, et elle reçoit une clé API personnelle (Paramètres → Clés API). N’ajoutez que les adresses d’applications de confiance : la connexion est transmise à l’application qui attend à cette adresse, quelle qu’elle soit.',
  'e.g. paperlessai://auth': 'par ex. paperlessai://auth',
  'Only members of one of these groups may sign in. Empty: everyone your provider lets through.':
    'Seuls les membres d’un de ces groupes peuvent se connecter. Vide : toutes les personnes que votre fournisseur laisse passer.',
  'e.g. paperless-admins': 'par ex. paperless-admins',
  'Without allowed groups, everyone your provider lets through for this application can sign in – and every Paperless-AI account can change all settings. Restrict access at the provider (e.g. application bindings in Authentik) or name allowed groups here.':
    'Sans groupes autorisés, toutes les personnes que votre fournisseur laisse passer pour cette application peuvent se connecter, et chaque compte Paperless-AI peut modifier tous les paramètres. Limitez l’accès chez le fournisseur (par ex. les liaisons d’application dans Authentik) ou indiquez ici les groupes autorisés.',
  'Create accounts automatically': 'Créer les comptes automatiquement',
  'On the first sign-in. Off: only accounts linked in Settings → Account can sign in.':
    'À la première connexion. Désactivé : seuls les comptes liés dans Paramètres → Compte peuvent se connecter.',
  'Sign out at the provider too': 'Se déconnecter aussi chez le fournisseur',
  'Signing out of Paperless-AI also ends the session at the provider (if it supports it).':
    'Se déconnecter de Paperless-AI ferme aussi la session chez le fournisseur (s’il le permet).',
  'Sign in with user name and password': 'Se connecter avec un nom d’utilisateur et un mot de passe',
  'Off: only single sign-on. Two-factor authentication applies to the password login only.':
    'Désactivé : authentification unique seulement. L’authentification à deux facteurs ne concerne que la connexion par mot de passe.',
  'To switch it off, link your account with single sign-on first (Settings → Account) – otherwise you could not sign in any more.':
    'Pour désactiver cette option, liez d’abord votre compte à l’authentification unique (Paramètres → Compte), sinon vous ne pourriez plus vous connecter.',
  'Can be switched off once single sign-on is set up.': 'Peut être désactivé une fois l’authentification unique configurée.',

  // components/singleSignOn.tsx
  'Unlink single sign-on?': 'Dissocier l’authentification unique ?',
  'Afterwards you sign in with your user name and password only. You can link the account again at any time.':
    'Vous vous connecterez ensuite uniquement avec votre nom d’utilisateur et votre mot de passe. Vous pourrez lier à nouveau le compte à tout moment.',
  Unlink: 'Dissocier',
  'Single sign-on unlinked': 'Authentification unique dissociée',
  'Single sign-on': 'Authentification unique',
  Linked: 'Lié',
  'Signing in with single sign-on skips the two-factor code of Paperless-AI – protect the account at your provider with multi-factor authentication.':
    'La connexion par authentification unique ne demande pas le code à deux facteurs de Paperless-AI : protégez le compte chez votre fournisseur avec une authentification à plusieurs facteurs.',
  'This account was created by single sign-on and has no password – it signs in with single sign-on only.':
    'Ce compte a été créé par l’authentification unique et n’a pas de mot de passe : il se connecte uniquement de cette façon.',
  'The password login is switched off – the link cannot be removed (you could not sign in any more).':
    'La connexion par mot de passe est désactivée : le lien ne peut pas être retiré (vous ne pourriez plus vous connecter).',
  'Link this account once – afterwards you can sign in with single sign-on. You are sent to your provider and come back here.':
    'Liez ce compte une fois, et vous pourrez ensuite utiliser l’authentification unique. Vous êtes envoyé chez votre fournisseur, puis vous revenez ici.',
  'Link with single sign-on': 'Lier à l’authentification unique',
  'Single sign-on is not set up (Settings → Sign-in).':
    'L’authentification unique n’est pas configurée (Paramètres → Connexion).',

  // components/twoFactor.tsx
  'Two-factor authentication': 'Authentification à deux facteurs',
  'since {date}': 'depuis le {date}',
  '{n} recovery code left': '{n} code de récupération restant',
  '{n} recovery codes left': '{n} codes de récupération restants',
  'Only a few recovery codes are left – create new ones and store them in a safe place.':
    'Il ne reste que quelques codes de récupération : créez-en de nouveaux et gardez-les en lieu sûr.',
  'API keys (webhooks, scripts, browser extension) keep working without a code.':
    'Les clés API (webhooks, scripts, extension de navigateur) continuent de fonctionner sans code.',
  'New recovery codes': 'Nouveaux codes de récupération',
  'Switch off': 'Désactiver',
  'Not enabled. Signing in needs only your password.': 'Non activée. La connexion demande seulement votre mot de passe.',
  'Set up': 'Configurer',
  'Two-factor authentication switched off': 'Authentification à deux facteurs désactivée',
  'Two-factor authentication enabled – other sessions were signed out':
    'Authentification à deux facteurs activée. Les autres sessions ont été déconnectées',
  'Set up two-factor authentication': 'Configurer l’authentification à deux facteurs',
  Enable: 'Activer',
  '1. Scan the QR code with your authenticator app – or enter the key by hand.':
    '1. Scannez le code QR avec votre application d’authentification, ou saisissez la clé à la main.',
  'QR code for the authenticator app': 'Code QR pour l’application d’authentification',
  Key: 'Clé',
  'Secret key': 'Clé secrète',
  'Key copied': 'Clé copiée',
  'Copying failed': 'Échec de la copie',
  'Copy key': 'Copier la clé',
  '2. Enter the 6-digit code the app shows and your password.':
    '2. Saisissez le code à 6 chiffres affiché par l’application et votre mot de passe.',
  'Code from the app': 'Code de l’application',
  'Current password': 'Mot de passe actuel',
  'Switch off two-factor authentication?': 'Désactiver l’authentification à deux facteurs ?',
  'Create new codes': 'Créer de nouveaux codes',
  'The old recovery codes stop working.': 'Les anciens codes de récupération cessent de fonctionner.',
  'Signing in will need only your password again.': 'La connexion ne demandera plus que votre mot de passe.',
  'Confirm with your password and a code from the app (or a recovery code).':
    'Confirmez avec votre mot de passe et un code de l’application (ou un code de récupération).',
  Code: 'Code',
  'Paperless-AI recovery codes ({date})': 'Codes de récupération Paperless-AI ({date})',
  'Each code works once.': 'Chaque code fonctionne une seule fois.',
  'Your recovery codes': 'Vos codes de récupération',
  'I have stored them': 'Je les ai mis de côté',
  'Store these codes in a safe place (password manager, printout). They are shown only now. Each code signs you in once if your phone is not at hand.':
    'Gardez ces codes en lieu sûr (gestionnaire de mots de passe, impression). Ils ne sont affichés que maintenant. Chaque code permet de se connecter une fois si vous n’avez pas votre téléphone sous la main.',
  'Recovery codes': 'Codes de récupération',
  'Recovery codes copied': 'Codes de récupération copiés',
  Download: 'Télécharger',

  // components/avatarEditor.tsx
  'The picture is larger than 2 MB': 'L’image dépasse 2 Mo',
  'Profile picture saved': 'Photo de profil enregistrée',
  'Profile picture removed': 'Photo de profil retirée',
  'Choose a profile picture': 'Choisir une photo de profil',
  'Change picture': 'Changer l’image',
  'Upload picture': 'Téléverser une image',

  // components/mailOAuthCard.tsx
  'E-mail sign-in (OAuth)': 'Connexion e-mail (OAuth)',
  'Redirect URI to register at Microsoft and Google': 'URI de redirection à enregistrer chez Microsoft et Google',
  'E-mail redirect URI': 'URI de redirection e-mail',
  'Google accepts it only with https:// (or http://localhost). Behind a reverse proxy, set the public address of Paperless-AI under Settings → Sign-in (single sign-on) first.':
    'Google ne l’accepte qu’avec https:// (ou http://localhost). Derrière un proxy inverse, indiquez d’abord l’adresse publique de Paperless-AI dans Paramètres → Connexion (authentification unique).',
  'Microsoft Entra admin center → App registrations → New registration: account types “any organizational directory and personal Microsoft accounts” (or only yours), platform “Web” with the redirect URI above. Then Certificates & secrets → New client secret, and API permissions → Add → APIs my organization uses → “Office 365 Exchange Online” → Delegated → IMAP.AccessAsUser.All (plus offline_access, openid, email from Microsoft Graph).':
    'Centre d’administration Microsoft Entra → Inscriptions d’applications → Nouvelle inscription : types de comptes « tout annuaire d’organisation et comptes Microsoft personnels » (ou seulement le vôtre), plateforme « Web » avec l’URI de redirection ci-dessus. Puis Certificats et secrets → Nouveau secret client, et API autorisées → Ajouter → API utilisées par mon organisation → « Office 365 Exchange Online » → Déléguées → IMAP.AccessAsUser.All (plus offline_access, openid, email de Microsoft Graph).',
  'Application (client) ID': 'ID d’application (client)',
  Tenant: 'Locataire (tenant)',
  '“common” for any account, “consumers” for Outlook.com only, or your directory (tenant) ID.':
    '« common » pour tous les comptes, « consumers » pour Outlook.com seulement, ou l’ID de votre annuaire (tenant).',
  'Google Cloud console → APIs & Services → OAuth consent screen (add the scope https://mail.google.com/ and, while the app is in testing, your accounts as test users) → Credentials → Create credentials → OAuth client ID, type “Web application”, with the redirect URI above.':
    'Console Google Cloud → API et services → Écran de consentement OAuth (ajoutez le scope https://mail.google.com/ et, tant que l’application est en test, vos comptes comme utilisateurs de test) → Identifiants → Créer des identifiants → ID client OAuth, type « Application Web », avec l’URI de redirection ci-dessus.',

  // components/SupportReminder.tsx
  'Enjoying Paperless-AI?': 'Paperless-AI vous plaît ?',
  'Maybe later': 'Peut-être plus tard',
  'Paperless-AI is free and open source and is developed in my spare time. If it saves you time and keeps your archive tidy, please consider supporting the project – every contribution helps to keep it going.':
    'Paperless-AI est libre et gratuit, développé sur mon temps libre. S’il vous fait gagner du temps et garde vos archives en ordre, pensez à soutenir le projet : chaque contribution aide à le faire vivre.',
  'Ways to support the project': 'Façons de soutenir le projet',
  'Support on {name}': 'Soutenir sur {name}',
  '“Maybe later” hides this for {n} days. You can find it again in the account menu.':
    '« Peut-être plus tard » masque ce message pendant {n} jours. Vous le retrouverez dans le menu du compte.',
  'Archive & data': 'Archive et données',
  'AI & processing': 'IA et traitement',
  'Access & integrations': 'Accès et intégrations',
  'System & diagnostics': 'Système et diagnostic',
  'Archive & connection': 'Archive et connexion',
  'Processing & fields': 'Traitement et champs',
  'Prompts & rules': 'Prompts et règles',
  'Settings section': 'Section des paramètres',
  'Takes documents of a Paperless-ngx into this archive, with new ids.':
    'Reprend dans cette archive les documents d’un Paperless-ngx, avec de nouveaux identifiants.',
  'Moves the documents of Paperless-ngx into the built-in archive, with their ids.':
    'Déplace les documents de Paperless-ngx dans l’archive intégrée, avec leurs identifiants.',
  'Open the assistant': 'Ouvrir l’assistant',
  'Test in playground': 'Tester dans l’atelier de prompts',
};

export default fr;
