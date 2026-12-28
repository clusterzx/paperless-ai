/** French texts – see src/web/lib/i18n.tsx. Key: the English text in the code. */
const fr: Record<string, string> = {
  // pages/Settings.tsx: groups of the navigation
  Personal: 'Personnel',
  // pages/Settings.tsx: profile
  Profile: 'Profil',
  'Profile saved': 'Profil enregistré',
  'Shown instead of your user name ({name}) in the greeting, the menu, notes and lists.':
    'Affiché à la place de votre nom d’utilisateur ({name}) dans le message d’accueil, le menu, les notes et les listes.',
  'Save profile': 'Enregistrer le profil',
  // components/archiveSettings.tsx
  'Maintenance done: {purged} purged, {cleaned} file(s) cleaned up, {verified} verified':
    'Maintenance terminée : {purged} supprimé(s) définitivement, {cleaned} fichier(s) nettoyé(s), {verified} vérifié(s)',
  '{n} file(s) are missing or damaged': '{n} fichier(s) manquant(s) ou endommagé(s)',
  Storage: 'Stockage',
  'File storage': 'Stockage des fichiers',
  'Empty: data/library. Changing it does not move existing files – copy them over first.':
    'Vide : data/library. Changer ce dossier ne déplace pas les fichiers existants. Copiez-les d’abord.',
  'Largest file (MB)': 'Taille maximale d’un fichier (Mo)',
  'Days in the trash': 'Jours dans la corbeille',
  'Default for new libraries; each library can have its own.':
    'Valeur par défaut des nouvelles bibliothèques ; chacune peut avoir la sienne.',
  'Members may create libraries': 'Les membres peuvent créer des bibliothèques',
  'Otherwise only administrators can.': 'Sinon, seuls les administrateurs le peuvent.',
  'Share links': 'Liens de partage',
  'Editors can give a document to people without an account: a secret, public link, ending after a time or valid until revoked. Off: no new links, and existing ones stop working.':
    'Les éditeurs peuvent donner accès à un document à des personnes sans compte : un lien public et secret, valable un certain temps ou jusqu’à sa révocation. Désactivé : aucun nouveau lien, et les liens existants cessent de fonctionner.',
  'Watch folder': 'Dossier surveillé',
  Folder: 'Dossier',
  'Empty: off. A folder of its own (e.g. a mounted /consume) – not the data directory or the file storage: everything in the folder is imported and removed.':
    'Vide : désactivé. Utilisez un dossier réservé à cet usage (par ex. un /consume monté), jamais le dossier de données ni celui du stockage : tout ce qui s’y trouve est importé puis retiré.',
  'Where the files go (unless a subfolder names another library).':
    'Où vont les fichiers (sauf si un sous-dossier porte le nom d’une autre bibliothèque).',
  'The oldest library ({name})': 'La bibliothèque la plus ancienne ({name})',
  'The oldest library': 'La bibliothèque la plus ancienne',
  Subfolders: 'Sous-dossiers',
  'Family/Taxes/scan.pdf → library “Family”, tag “Taxes”':
    'Famille/Impôts/scan.pdf → bibliothèque « Famille », étiquette « Impôts »',
  'Taxes/scan.pdf → tag “Taxes”': 'Impôts/scan.pdf → étiquette « Impôts »',
  'Files in subfolders are taken, the folder names are not used':
    'Les fichiers des sous-dossiers sont pris, les noms de dossiers ne sont pas utilisés',
  'Become tags': 'Deviennent des étiquettes',
  'First one is the library, the rest tags': 'Le premier est la bibliothèque, les autres des étiquettes',
  Ignored: 'Ignorés',
  'Check every (seconds)': 'Vérifier toutes les (secondes)',
  Afterwards: 'Ensuite',
  'Delete the file': 'Supprimer le fichier',
  'Move it to .done/': 'Le déplacer dans .done/',
  'WebDAV inbox': 'Boîte de réception WebDAV',
  'Scanners and apps can save to /dav/inbox/ (user name + an API key with the upload permission).':
    'Les scanners et les applications peuvent enregistrer dans /dav/inbox/ (nom d’utilisateur + une clé API avec le droit de téléverser).',
  'Check e-mail accounts every (minutes)': 'Relever les comptes e-mail toutes les (minutes)',
  'The accounts are set up per library (Libraries → E-mail). New documents are analysed as soon as they arrive.':
    'Les comptes se règlent par bibliothèque (Bibliothèques → E-mail). Les nouveaux documents sont analysés dès leur arrivée.',
  Health: 'État',
  'Run maintenance now': 'Lancer la maintenance maintenant',
  'In the trash': 'Dans la corbeille',
  Files: 'Fichiers',
  'Store: {dir} · id {id}': 'Stockage : {dir} · id {id}',
  'Database check:': 'Vérification de la base de données :',
  'not run yet': 'pas encore lancée',
  ok: 'OK',
  '{n} file(s) are missing or damaged – restore them from your backup.':
    '{n} fichier(s) manquant(s) ou endommagé(s) : restaurez-les depuis votre sauvegarde.',
  'Office documents': 'Documents bureautiques',
  'Accept Office documents': 'Accepter les documents bureautiques',
  'Switching it on downloads LibreOffice once (~80 MB, ~250 MB on disk in data/office). While it converts it needs about 1.3 GB of memory; it is unloaded again when idle. HTML pages and e-mails are then kept as PDF as well.':
    'L’activation télécharge LibreOffice une seule fois (~80 Mo, ~250 Mo sur le disque dans data/office). Pendant une conversion, il utilise environ 1,3 Go de mémoire ; il est déchargé quand il ne sert plus. Les pages HTML et les e-mails sont alors aussi conservés en PDF.',
  'Save the settings to download and use the converter.':
    'Enregistrez les paramètres pour télécharger et utiliser le convertisseur.',
  'Save the settings to switch off the converter.': 'Enregistrez les paramètres pour désactiver le convertisseur.',
  'Converter:': 'Convertisseur :',
  ready: 'prêt',
  downloading: 'téléchargement en cours',
  installing: 'installation en cours',
  'not installed': 'non installé',
  'not installed yet': 'pas encore installé',
  'LibreOffice (converter {version})': 'LibreOffice (convertisseur {version})',
  'starting ({mb} MB so far)': 'démarrage ({mb} Mo pour l’instant)',
  starting: 'démarrage',
  'loaded, uses {mb} MB of memory': 'chargé, utilise {mb} Mo de mémoire',
  'loaded, uses some of memory': 'chargé, utilise une partie de la mémoire',
  'not loaded, uses no memory ({mb} MB while loaded)': 'non chargé, n’utilise pas de mémoire ({mb} Mo une fois chargé)',
  'not loaded, uses no memory': 'non chargé, n’utilise pas de mémoire',
  'start took {seconds} s': 'démarrage en {seconds} s',
  '{n} conversion(s), last {seconds} s': '{n} conversion(s), la dernière en {seconds} s',
  '{n} conversion(s)': '{n} conversion(s)',
  '{n} failed': '{n} en échec',
  'Download now': 'Télécharger maintenant',
  'Keep LibreOffice loaded': 'Garder LibreOffice chargé',
  'Loaded when Paperless-AI starts, so no Office document waits for it (its start took {seconds} s last time) – in exchange it keeps using about {mb} MB of memory all the time.':
    'Chargé au démarrage de Paperless-AI, donc aucun document bureautique ne l’attend (son dernier démarrage a pris {seconds} s). En échange, il occupe environ {mb} Mo de mémoire en permanence.',
  'Loaded when Paperless-AI starts, so no Office document waits for it – in exchange it keeps using about {mb} MB of memory all the time.':
    'Chargé au démarrage de Paperless-AI, donc aucun document bureautique ne l’attend. En échange, il occupe environ {mb} Mo de mémoire en permanence.',
  'Unload after (minutes idle)': 'Décharger après (minutes d’inactivité)',
  'Gives the memory back between conversions.': 'Libère la mémoire entre deux conversions.',
  'Longest conversion (seconds)': 'Durée maximale d’une conversion (secondes)',
  'A conversion that takes longer is tried once more.': 'Une conversion plus longue est tentée une seconde fois.',
  'The mail server accepted the connection': 'Le serveur de messagerie a accepté la connexion',
  'E-mail': 'E-mail',
  'Save first': 'Enregistrez d’abord',
  'Test connection': 'Tester la connexion',
  'Mail server (SMTP)': 'Serveur de messagerie (SMTP)',
  Port: 'Port',
  Security: 'Sécurité',
  'none (local relay)': 'aucune (relais local)',
  'User name': 'Nom d’utilisateur',
  Password: 'Mot de passe',
  Sender: 'Expéditeur',
  'e.g. {example}': 'par ex. {example}',
  '{n} document(s) exported': '{n} document(s) exporté(s)',
  Export: 'Export',
  Format: 'Format',
  'Folders library/correspondent/year + metadata.json/.csv': 'Dossiers bibliothèque/correspondant/année + metadata.json/.csv',
  'Directory on the server': 'Dossier sur le serveur',
  'Below data/exports (a name is enough) or below PAPERLESS_AI_EXPORT_DIR. Empty: data/exports/<format>-<time>. Must be empty.':
    'Sous data/exports (un nom suffit) ou sous PAPERLESS_AI_EXPORT_DIR. Vide : data/exports/<format>-<time>. Le dossier doit être vide.',
  Checksums: 'Sommes de contrôle',
  'As the target Paperless-ngx computes them – its sanity check compares them with the files.':
    'Calculées comme le fait le Paperless-ngx de destination : sa vérification d’intégrité les compare aux fichiers.',
  'SHA-256 (current Paperless-ngx)': 'SHA-256 (Paperless-ngx actuel)',
  'MD5 (older Paperless-ngx)': 'MD5 (ancien Paperless-ngx)',
  '{n} file(s) of the archive are missing or damaged': '{n} fichier(s) de l’archive manquent ou sont endommagés',
  'A missing file cannot be exported, a damaged one was exported as it is. Take these files from a backup or upload them again.':
    'Un fichier manquant ne peut pas être exporté, un fichier endommagé a été exporté tel quel. Reprenez ces fichiers d’une sauvegarde ou envoyez-les à nouveau.',
  'file missing': 'fichier manquant',
  'file damaged': 'fichier endommagé',
  'Export now': 'Exporter maintenant',
  'Migration from Paperless-ngx': 'Migration depuis Paperless-ngx',
  '{documents} document(s), {files} file(s), {size} in {directory}':
    '{documents} document(s), {files} fichier(s), {size} dans {directory}',
  Barcodes: 'Codes-barres',
  'Split at separator pages': 'Diviser aux pages de séparation',
  'Scan a whole stack at once: a sheet with this barcode between two documents starts the next one.':
    'Numérisez toute une pile d’un coup : une feuille avec ce code-barres entre deux documents marque le début du suivant.',
  'Text of the separator barcode': 'Texte du code-barres de séparation',
  'PATCHT is the patch code sheet of Paperless-ngx.': 'PATCHT est la feuille de code « patch » de Paperless-ngx.',
  'Separator pages': 'Pages de séparation',
  Removed: 'Retirées',
  'Kept as the first page of the next document': 'Gardées comme première page du document suivant',
  'Archive serial numbers (ASN)': 'Numéros de série d’archive (ASN)',
  'A label like “{prefix}00042” sets the archive serial number 42 – and starts a new document. An ASN that another document has is not used (a note says so).':
    'Une étiquette collée comme « {prefix}00042 » attribue le numéro de série d’archive 42 et commence un nouveau document. Un ASN déjà pris par un autre document n’est pas utilisé (une note le signale).',
  'A label like “{prefix}00042” sets the archive serial number 42. An ASN that another document has is not used (a note says so).':
    'Une étiquette collée comme « {prefix}00042 » attribue le numéro de série d’archive 42. Un ASN déjà pris par un autre document n’est pas utilisé (une note le signale).',
  'ASN prefix': 'Préfixe ASN',
  'A barcode like “{prefix}Invoice” adds the tag “Invoice”.':
    'Un code-barres comme « {prefix}Invoice » ajoute l’étiquette « Invoice ».',
  'Tag prefix': 'Préfixe des étiquettes',
  'Pages to read': 'Pages à lire',
  '0: all. Fewer pages are faster when the codes are always at the start.':
    '0 : toutes. Moins de pages, c’est plus rapide quand les codes sont toujours au début.',

  // components/folderViewCard.tsx
  'The folder view is up to date': 'La vue en dossiers est à jour',
  'Folder view': 'Vue en dossiers',
  'Update now': 'Mettre à jour maintenant',
  'Keep a folder view': 'Maintenir une vue en dossiers',
  'Files are linked, not copied (hardlinks: no extra space) and read-only. On another disk they are copied. Changes of titles, correspondents … move them.':
    'Les fichiers sont liés sans être copiés (liens physiques : aucune place en plus) et en lecture seule. Sur un autre disque, ils sont copiés. Changer un titre, un correspondant, etc. les déplace.',
  'A path on the server (in Docker: inside the container). Empty: data/folders – on the same disk as the files, so they are linked.':
    'Un chemin sur le serveur (avec Docker : dans le conteneur). Vide : data/folders, sur le même disque que les fichiers, pour qu’ils soient liés.',
  'As shown – the archived PDF where there is one': 'Comme affiché : le PDF archivé quand il existe',
  'The original files': 'Les fichiers d’origine',
  Template: 'Modèle',
  'As Paperless-ngx (PAPERLESS_FILENAME_FORMAT): “/” makes folders, the extension is added. Placeholders:':
    'Comme dans Paperless-ngx (PAPERLESS_FILENAME_FORMAT) : « / » crée des dossiers, l’extension est ajoutée. Variables :',
  'Example – the newest documents': 'Exemple avec les documents les plus récents',
  'not written': 'non écrit',
  '{n} file(s)': '{n} fichier(s)',
  '{n} copied (other disk)': '{n} copié(s) (autre disque)',
  'in {dir}': 'dans {dir}',
  'checked {date}': 'vérifié le {date}',
  'Delete the storage path “{name}”?': 'Supprimer le chemin de stockage « {name} » ?',
  '{n} document(s) use it – they go back to the template of the folder view.':
    '{n} document(s) l’utilisent. Ils reprendront le modèle de la vue en dossiers.',
  'Storage paths': 'Chemins de stockage',
  'Optional: a template of their own for some documents, e.g. “Taxes/{year}/{title}”. All others follow the template above. Set them on the document page, for several documents in the document list (selection bar) or with a workflow.':
    'Facultatif : un modèle propre à certains documents, par ex. « Impôts/{year}/{title} ». Tous les autres suivent le modèle ci-dessus. À définir sur la page du document, pour plusieurs documents dans la liste (barre de sélection) ou avec un workflow.',
  '{n} document(s)': '{n} document(s)',
  '(the template of the folder view)': '(le modèle de la vue en dossiers)',
  'Edit {name}': 'Modifier {name}',
  'Delete {name}': 'Supprimer {name}',
  'No storage paths yet.': 'Aucun chemin de stockage pour l’instant.',
  'Storage path saved': 'Chemin de stockage enregistré',
  'Edit “{name}”': 'Modifier « {name} »',
  'New storage path': 'Nouveau chemin de stockage',
  'Empty: the template of the folder view. The same placeholders, e.g. Taxes/{year}/{correspondent} – {title}.':
    'Vide : le modèle de la vue en dossiers. Mêmes variables, par ex. Impôts/{year}/{correspondent} - {title}.',

  // pages/Settings.tsx
  Hide: 'Masquer',
  Show: 'Afficher',
  'Copied to clipboard': 'Copié dans le presse-papiers',
  'Copying failed – select the text and copy it manually': 'Échec de la copie. Sélectionnez le texte et copiez-le à la main',
  'Global API key': 'Clé API globale',
  'The key of earlier versions: full administrator access. Prefer personal keys with limited permissions (Settings → API keys) – this one keeps the browser extension and existing webhooks working.':
    'La clé des versions précédentes : accès administrateur complet. Préférez des clés personnelles aux droits limités (Paramètres → Clés API). Celle-ci sert à garder l’extension de navigateur et les webhooks existants en état de marche.',
  'Generate a new API key?': 'Générer une nouvelle clé API ?',
  'The current key stops working immediately. Update your webhooks and integrations afterwards.':
    'La clé actuelle cesse de fonctionner immédiatement. Mettez ensuite à jour vos webhooks et vos intégrations.',
  Generate: 'Générer',
  'New API key generated': 'Nouvelle clé API générée',
  Regenerate: 'Régénérer',
  'API documentation →': 'Documentation de l’API →',
  'Process documents instantly with a Paperless workflow': 'Traiter les documents tout de suite avec un workflow Paperless',
  'In Paperless-ngx open {workflows} → {add}, trigger {trigger}.':
    'Dans Paperless-ngx, ouvrez {workflows} → {add}, déclencheur {trigger}.',
  'Add the action {webhook} with this URL:': 'Ajoutez l’action {webhook} avec cette URL :',
  'Enable {option} and add the parameter {param} = {value} – or send JSON {json}. Older Paperless-ngx versions write the placeholder with single braces: {old}.':
    'Activez {option} et ajoutez le paramètre {param} = {value}, ou envoyez le JSON {json}. Les anciennes versions de Paperless-ngx écrivent la variable avec des accolades simples : {old}.',
  'Add the header {header} with the API key above.': 'Ajoutez l’en-tête {header} avec la clé API ci-dessus.',
  'Optional body fields: {prompt} (custom prompt for this document) and {force} (process even if already processed).':
    'Champs facultatifs du corps : {prompt} (prompt propre à ce document) et {force} (traiter même si c’est déjà fait).',
  'The new passwords do not match': 'Les nouveaux mots de passe ne correspondent pas',
  'Account updated': 'Compte mis à jour',
  'Your account': 'Votre compte',
  Username: 'Nom d’utilisateur',
  'New password': 'Nouveau mot de passe',
  'Leave empty to keep the current password. Changing it signs out all other sessions.':
    'Laissez vide pour garder le mot de passe actuel. Le changer déconnecte toutes les autres sessions.',
  'Confirm new password': 'Confirmer le nouveau mot de passe',
  'Current password': 'Mot de passe actuel',
  'Required to confirm the change.': 'Nécessaire pour confirmer la modification.',
  'Update account': 'Mettre à jour le compte',
  'Default library saved': 'Bibliothèque par défaut enregistrée',
  Uploads: 'Téléversements',
  'Default library': 'Bibliothèque par défaut',
  'Where your documents go when no library is chosen: sharing from the phone, the WebDAV inbox root, scanner apps and API uploads without a library. An API key limited to libraries uses its own.':
    'Où vont vos documents quand aucune bibliothèque n’est choisie : partage depuis le téléphone, racine de la boîte WebDAV, applications de numérisation et envois par l’API sans bibliothèque. Une clé API limitée à certaines bibliothèques utilise la sienne.',
  'The oldest one I can add to ({name})': 'La plus ancienne où je peux ajouter ({name})',
  'The oldest one I can add to': 'La plus ancienne où je peux ajouter',
  'Your account is now linked with single sign-on': 'Votre compte est maintenant lié à l’authentification unique',
  'PNG, JPEG or WebP up to 2 MB. Everyone signed in to Paperless-AI can see it.':
    'PNG, JPEG ou WebP, 2 Mo au maximum. Toutes les personnes connectées à Paperless-AI peuvent la voir.',
  'Signed in as {name}.': 'Connecté en tant que {name}.',
  'This account was created by single sign-on – it has no password; the provider takes care of it (including multi-factor authentication).':
    'Ce compte a été créé par l’authentification unique. Il n’a pas de mot de passe : le fournisseur s’en charge (y compris de l’authentification à plusieurs facteurs).',
  Account: 'Compte',
  'API keys': 'Clés API',
  'Settings saved – changes are active immediately': 'Paramètres enregistrés. Les modifications sont actives immédiatement',
  'Paperless-ngx connection failed': 'Échec de la connexion à Paperless-ngx',
  'Sign-in provider not reachable': 'Fournisseur de connexion injoignable',
  'AI connection failed': 'Échec de la connexion à l’IA',
  'Save the settings anyway?': 'Enregistrer quand même les paramètres ?',
  'Save anyway': 'Enregistrer quand même',
  Archive: 'Archive',
  'Paperless-ngx (import)': 'Paperless-ngx (import)',
  'AI provider': 'Fournisseur d’IA',
  Processing: 'Traitement',
  Prompt: 'Prompt',
  'Custom fields': 'Champs personnalisés',
  'External data': 'Données externes',
  'Ask your archive': 'Interroger vos archives',
  'Sign-in': 'Connexion',
  Notifications: 'Notifications',
  'API & webhooks': 'API et webhooks',
  'Users & groups': 'Utilisateurs et groupes',
  'Audit log': 'Journal d’audit',
  'Some settings are defined by environment variables (marked with a lock) and cannot be changed here.':
    'Certains paramètres sont fixés par des variables d’environnement (signalés par un cadenas) et ne peuvent pas être modifiés ici.',
  'Paperless-ngx connection': 'Connexion à Paperless-ngx',
  'Automatic processing': 'Traitement automatique',
  'What the AI may change': 'Ce que l’IA peut modifier',
  'Ask your archive (RAG)': 'Interroger vos archives (RAG)',
  'You have unsaved changes': 'Vous avez des modifications non enregistrées',
  Discard: 'Abandonner',

  // pages/Migration.tsx
  idle: 'en attente',
  importing: 'import en cours',
  paused: 'en pause',
  imported: 'importé',
  failed: 'en échec',
  cutover: 'basculé',
  owner: 'propriétaire',
  editor: 'éditeur',
  viewer: 'lecteur',
  Shared: 'Partagée',
  'Import from Paperless-ngx': 'Importer depuis Paperless-ngx',
  'Move to the built-in archive': 'Passer à l’archive intégrée',
  'Paperless-AI copies your documents from Paperless-ngx into this archive, next to the documents that are here already. Paperless-ngx is only read.':
    'Paperless-AI copie vos documents de Paperless-ngx dans cette archive, à côté de ceux qui s’y trouvent déjà. Paperless-ngx est seulement lu.',
  'Paperless-AI copies your documents from Paperless-ngx into its own archive – with the same ids, so the AI history, OCR results, the calendar and “Ask your archive” stay as they are. Paperless-ngx is only read until you switch.':
    'Paperless-AI copie vos documents de Paperless-ngx dans sa propre archive, avec les mêmes identifiants : l’historique de l’IA, les résultats d’OCR, le calendrier et « Interroger vos archives » restent tels quels. Paperless-ngx est seulement lu jusqu’à la bascule.',
  'The built-in archive has {n} document(s) of its own': 'L’archive intégrée contient déjà {n} document(s)',
  'With Paperless-ngx connected the import keeps the document ids, so it cannot run next to them. Import from the built-in archive instead – there the documents get new ids.':
    'Quand Paperless-ngx est connecté, l’import garde les identifiants des documents et ne peut donc pas cohabiter avec eux. Importez plutôt depuis l’archive intégrée : les documents y reçoivent de nouveaux identifiants.',
  'Import into this archive ({n} document(s) are here already)':
    'Importer dans cette archive ({n} document(s) s’y trouvent déjà)',
  'The imported documents get new ids next to them and keep title, date, tags, correspondent, type, custom fields and their text from Paperless-ngx. Libraries, tags, correspondents and types with the same name are used, not created twice. An AI history of another Paperless-AI installation is not carried over. Address and token of Paperless-ngx: Settings → Paperless-ngx (import).':
    'Les documents importés reçoivent de nouveaux identifiants et gardent le titre, la date, les étiquettes, le correspondant, le type, les champs personnalisés et le texte de Paperless-ngx. Les bibliothèques, étiquettes, correspondants et types de même nom sont réutilisés, sans doublon. L’historique de l’IA d’une autre installation de Paperless-AI n’est pas repris. Adresse et jeton de Paperless-ngx : Paramètres → Paperless-ngx (import).',
  'The built-in archive is in use': 'L’archive intégrée est utilisée',
  'Switched {date}. Keep Paperless-ngx (read-only) for a while before you shut it down – switching back is possible as long as it exists.':
    'Bascule faite le {date}. Gardez Paperless-ngx (en lecture seule) quelque temps avant de l’arrêter : le retour en arrière reste possible tant qu’il existe.',
  '1. Analyse': '1. Analyser',
  'What is in Paperless-ngx, how much space it needs and what cannot be moved.':
    'Ce que contient Paperless-ngx, la place nécessaire et ce qui ne peut pas être déplacé.',
  Analyse: 'Analyser',
  'Nothing is changed – this only reads Paperless-ngx.': 'Rien n’est modifié : Paperless-ngx est seulement lu.',
  'The token is not a superuser: only the documents it can see are moved.':
    'Le jeton n’est pas celui d’un superutilisateur : seuls les documents qu’il peut voir sont déplacés.',
  Pages: 'Pages',
  Correspondents: 'Correspondants',
  'Document types': 'Types de document',
  Users: 'Utilisateurs',
  Groups: 'Groupes',
  'Space needed: about {size}': 'Place nécessaire : environ {size}',
  '{size} free': '{size} libres',
  'not enough': 'pas assez',
  'Not moved': 'Non repris',
  '{workflows} Paperless-ngx workflows and {rules} matching rules – rebuild them as workflows here':
    '{workflows} workflows Paperless-ngx et {rules} règles de correspondance : à recréer ici sous forme de workflows',
  '{accounts} mail accounts, {rules} mail rules – set them up under Libraries → E-mail':
    '{accounts} comptes e-mail, {rules} règles e-mail : à configurer dans Bibliothèques → E-mail',
  '{views} saved views, {links} share links': '{views} vues enregistrées, {links} liens de partage',
  '{n} custom field value(s) do not fit their type – they are kept as text':
    '{n} valeur(s) de champs personnalisés ne correspondent pas à leur type et sont gardées comme texte',
  '2. Libraries and people': '2. Bibliothèques et personnes',
  'Paperless-ngx has permissions per document; libraries are coarser on purpose. Check who will see what before importing.':
    'Paperless-ngx gère les droits par document ; les bibliothèques sont volontairement moins fines. Vérifiez qui verra quoi avant d’importer.',
  Strategy: 'Stratégie',
  'One library': 'Une seule bibliothèque',
  'A library per owner': 'Une bibliothèque par propriétaire',
  Rules: 'Règles',
  'An existing library or a new one. Everyone gets access – admins as owners, the others as editors.':
    'Une bibliothèque existante ou une nouvelle. Tout le monde y a accès : les administrateurs comme propriétaires, les autres comme éditeurs.',
  'Everyone gets access – admins as owners, the others as editors.':
    'Tout le monde y a accès : les administrateurs comme propriétaires, les autres comme éditeurs.',
  'Library for documents without owner': 'Bibliothèque des documents sans propriétaire',
  'Each owner gets their library; people with permissions on their documents become viewers or editors.':
    'Chaque propriétaire reçoit sa bibliothèque ; les personnes qui ont des droits sur ses documents deviennent lecteurs ou éditeurs.',
  Owner: 'Propriétaire',
  'Owner (user name)': 'Propriétaire (nom d’utilisateur)',
  Tag: 'Étiquette',
  'Storage path': 'Chemin de stockage',
  'Remove rule': 'Retirer la règle',
  'Add rule': 'Ajouter une règle',
  'Everything else goes to': 'Tout le reste va dans',
  'Archived PDFs too': 'Aussi les PDF archivés',
  'Paperless-ngx’s OCR’d PDF/A (more space; the text is imported anyway).':
    'Le PDF/A avec OCR de Paperless-ngx (plus de place ; le texte est importé dans tous les cas).',
  'Create missing accounts': 'Créer les comptes manquants',
  'Disabled, without password – activate them or link them to single sign-on.':
    'Désactivés, sans mot de passe : activez-les ou liez-les à l’authentification unique.',
  'Documents at the same time': 'Documents traités en même temps',
  'Analyse with the AI': 'Analyser avec l’IA',
  'Off: the documents keep the metadata from Paperless-ngx (no AI costs). On: every imported document is analysed again.':
    'Désactivé : les documents gardent les métadonnées de Paperless-ngx (aucun coût d’IA). Activé : chaque document importé est analysé à nouveau.',
  'Show who will see what': 'Montrer qui verra quoi',
  Members: 'Membres',
  'Accounts: {list}. Administrators of Paperless-AI become owners of every library.':
    'Comptes : {list}. Les administrateurs de Paperless-AI deviennent propriétaires de toutes les bibliothèques.',
  'new (disabled)': 'nouveau (désactivé)',
  'not moved': 'non repris',
  'none readable with this token': 'aucun lisible avec ce jeton',
  'Some people would see more than in Paperless-ngx': 'Certaines personnes verraient plus de documents que dans Paperless-ngx',
  '{list}. Use rules to put those documents into a separate library if that is not wanted.':
    '{list}. Si ce n’est pas voulu, utilisez des règles pour placer ces documents dans une bibliothèque séparée.',
  '{user}: {n} more document(s) in “{library}”': '{user} : {n} document(s) de plus dans « {library} »',
  '3. Import': '3. Importer',
  'Documents are copied one by one; you can pause and continue at any time. Errors do not stop the import.':
    'Les documents sont copiés un par un ; vous pouvez mettre en pause et reprendre à tout moment. Les erreurs n’arrêtent pas l’import.',
  'Import progress': 'Progression de l’import',
  '{n} of {total} imported': '{n} sur {total} importés',
  '{n} deleted in Paperless-ngx': '{n} supprimé(s) dans Paperless-ngx',
  running: 'en cours',
  'last sync {date}': 'dernière synchronisation {date}',
  'Import started': 'Import démarré',
  'Start the import': 'Démarrer l’import',
  Pause: 'Mettre en pause',
  Continue: 'Continuer',
  '{added} new, {updated} changed, {deleted} deleted': '{added} nouveaux, {updated} modifiés, {deleted} supprimés',
  'Sync changes from Paperless-ngx': 'Synchroniser les modifications de Paperless-ngx',
  'The imported documents and their files are removed from this archive; the documents that were here before stay. Paperless-ngx is not affected.':
    'Les documents importés et leurs fichiers sont retirés de cette archive ; ceux qui s’y trouvaient avant restent. Paperless-ngx n’est pas touché.',
  'All imported documents and files are removed from the built-in archive. Paperless-ngx is not affected.':
    'Tous les documents et fichiers importés sont retirés de l’archive intégrée. Paperless-ngx n’est pas touché.',
  'Discard the import?': 'Abandonner l’import ?',
  'The import stopped before its end': 'L’importation s’est arrêtée avant la fin',
  '{n} documents are not in Paperless-ngx any more. That many are hardly deletions: they stay here.':
    '{n} documents ne sont plus dans Paperless-ngx. Il ne s’agit sans doute pas de suppressions : ils restent ici.',
  '{n} document(s) could not be imported and will be missing here. They stay in Paperless-ngx.':
    '{n} document(s) n’ont pas pu être importés et manqueront ici. Ils restent dans Paperless-ngx.',
  'Switch without them': 'Basculer sans eux',
  'Import discarded': 'Import abandonné',
  '4. Switch': '4. Basculer',
  'Processing pauses, a last sync runs, then Paperless-AI uses the built-in archive.':
    'Le traitement se met en pause, une dernière synchronisation est faite, puis Paperless-AI utilise l’archive intégrée.',
  'The built-in archive is in use.': 'L’archive intégrée est utilisée.',
  'Switch back to Paperless-ngx?': 'Revenir à Paperless-ngx ?',
  'Changes made in the built-in archive since the switch are not in Paperless-ngx.':
    'Les modifications faites dans l’archive intégrée depuis la bascule ne sont pas dans Paperless-ngx.',
  'Switch back': 'Revenir en arrière',
  'Back on Paperless-ngx – {n} change(s) since the switch stay in the built-in archive':
    'Retour à Paperless-ngx. {n} modification(s) faite(s) depuis la bascule restent dans l’archive intégrée',
  'Analyse documents never analysed': 'Analyser les documents jamais analysés',
  'Only documents Paperless-AI has not processed yet (e.g. automatic processing was off), also those later syncs bring in. Off: they keep the metadata from Paperless-ngx (no AI costs), even when a trigger tag is added later. On: they are analysed after the switch.':
    'Seulement les documents que Paperless-AI n’a pas encore traités (par ex. parce que le traitement automatique était désactivé), y compris ceux des synchronisations suivantes. Désactivé : ils gardent les métadonnées de Paperless-ngx (aucun coût d’IA), même si une étiquette de déclenchement est ajoutée plus tard. Activé : ils sont analysés après la bascule.',
  'Switch to the built-in archive?': 'Passer à l’archive intégrée ?',
  'From now on documents are stored and changed in Paperless-AI. Paperless-ngx stays as it is.':
    'Désormais, les documents sont enregistrés et modifiés dans Paperless-AI. Paperless-ngx reste tel quel.',
  Switch: 'Basculer',
  'The built-in archive is in use now': 'L’archive intégrée est maintenant utilisée',
  'Switch to the built-in archive': 'Passer à l’archive intégrée',

  // pages/Trash.tsx
  '{n} document(s) restored': '{n} document(s) restauré(s)',
  'Delete {n} document(s) for good?': 'Supprimer définitivement {n} document(s) ?',
  'The files and everything recorded about them are removed. This cannot be undone.':
    'Les fichiers et tout ce qui est enregistré à leur sujet sont supprimés. C’est irréversible.',
  'Delete for good': 'Supprimer définitivement',
  '{n} document(s) deleted for good': '{n} document(s) supprimé(s) définitivement',
  Trash: 'Corbeille',
  'Deleted documents stay here for a while – the library decides how long – and can be restored.':
    'Les documents supprimés restent ici un certain temps (c’est la bibliothèque qui fixe la durée) et peuvent être restaurés.',
  'Restore {n}': 'Restaurer {n}',
  'Restore all': 'Tout restaurer',
  'Showing the {shown} most recently deleted of {total} documents; "all" means all of them.':
    'Les {shown} documents supprimés le plus récemment sont affichés, sur {total} ; « tout » les désigne tous.',
  'Delete {n} for good': 'Supprimer définitivement {n}',
  'Delete all for good': 'Tout supprimer définitivement',
  'The trash is empty': 'La corbeille est vide',
  'Select {title}': 'Sélectionner {title}',
  'deleted {when} by {user}': 'supprimé {when} par {user}',
  'deleted {when}': 'supprimé {when}',
  'gone for good {date}': 'effacé définitivement le {date}',
  Restore: 'Restaurer',
};

export default fr;
