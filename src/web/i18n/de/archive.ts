/** German texts – see src/web/lib/i18n.tsx. Key: the English text in the code. */
const de: Record<string, string> = {
  // pages/Settings.tsx: groups of the navigation
  'AI and processing': 'KI und Verarbeitung',
  'Access and connections': 'Zugang und Verbindungen',
  Personal: 'Persönlich',
  // pages/Settings.tsx: profile
  Profile: 'Profil',
  'Profile saved': 'Profil gespeichert',
  'Shown instead of your user name ({name}) in the greeting, the menu, notes and lists.':
    'Wird statt deines Benutzernamens ({name}) angezeigt: in der Begrüßung, im Menü, bei Notizen und in Listen.',
  'Save profile': 'Profil speichern',
  // components/archiveSettings.tsx
  'Maintenance done: {purged} purged, {cleaned} file(s) cleaned up, {verified} verified':
    'Wartung abgeschlossen: {purged} endgültig gelöscht, {cleaned} Datei(en) aufgeräumt, {verified} geprüft',
  '{n} file(s) are missing or damaged': '{n} Datei(en) fehlen oder sind beschädigt',
  Storage: 'Speicher',
  'The database stays in data/; the files can live on a separate (large) disk.':
    'Die Datenbank bleibt in data/; die Dateien können auf einer eigenen (großen) Festplatte liegen.',
  'File storage': 'Dateiablage',
  'Empty: data/library. Changing it does not move existing files – copy them over first.':
    'Leer: data/library. Eine Änderung verschiebt keine vorhandenen Dateien – kopiere sie vorher hinüber.',
  'Largest file (MB)': 'Größte Datei (MB)',
  'Days in the trash': 'Tage im Papierkorb',
  'Default for new libraries; each library can have its own.':
    'Standard für neue Bibliotheken; jede Bibliothek kann einen eigenen Wert haben.',
  'Members may create libraries': 'Mitglieder dürfen Bibliotheken anlegen',
  'Otherwise only administrators can.': 'Sonst nur Administratoren.',
  'Share links': 'Freigabelinks',
  'Editors can give a document to people without an account: a secret, public link, ending after a time or valid until revoked. Off: no new links, and existing ones stop working.':
    'Bearbeiter können ein Dokument an Personen ohne Konto weitergeben: per geheimem, öffentlichem Link, der nach einer gewissen Zeit abläuft oder bis zum Widerruf gilt. Aus: keine neuen Links, und vorhandene funktionieren nicht mehr.',
  'Watch folder': 'Überwachungsordner',
  'Files dropped into this folder – by a scanner, an SMB/FTP share or by hand – are imported. Libraries can have folders of their own.':
    'Dateien, die in diesem Ordner landen – von einem Scanner, über eine SMB/FTP-Freigabe oder von Hand –, werden importiert. Bibliotheken können eigene Ordner haben.',
  Folder: 'Ordner',
  'Empty: off. A folder of its own (e.g. a mounted /consume) – not the data directory or the file storage: everything in the folder is imported and removed.':
    'Leer: aus. Ein eigener Ordner (z. B. ein eingebundenes /consume) – nicht das Datenverzeichnis oder die Dateiablage: Alles im Ordner wird importiert und entfernt.',
  'Where the files go (unless a subfolder names another library).':
    'Wohin die Dateien kommen (sofern kein Unterordner eine andere Bibliothek nennt).',
  'The oldest library ({name})': 'Die älteste Bibliothek ({name})',
  'The oldest library': 'Die älteste Bibliothek',
  Subfolders: 'Unterordner',
  'Family/Taxes/scan.pdf → library “Family”, tag “Taxes”': 'Familie/Steuern/scan.pdf → Bibliothek „Familie“, Tag „Steuern“',
  'Taxes/scan.pdf → tag “Taxes”': 'Steuern/scan.pdf → Tag „Steuern“',
  'Files in subfolders are taken, the folder names are not used':
    'Dateien in Unterordnern werden übernommen, die Ordnernamen nicht verwendet',
  'Become tags': 'Werden zu Tags',
  'First one is the library, the rest tags': 'Der erste ist die Bibliothek, der Rest Tags',
  Ignored: 'Werden ignoriert',
  'Check every (seconds)': 'Prüfen alle (Sekunden)',
  Afterwards: 'Danach',
  'Delete the file': 'Datei löschen',
  'Move it to .done/': 'Nach .done/ verschieben',
  'WebDAV inbox': 'WebDAV-Posteingang',
  'Scanners and apps can save to /dav/inbox/ (user name + an API key with the upload permission).':
    'Scanner und Apps können in /dav/inbox/ speichern (Benutzername + ein API-Schlüssel mit der Berechtigung zum Hochladen).',
  'Check e-mail accounts every (minutes)': 'E-Mail-Konten prüfen alle (Minuten)',
  'The accounts are set up per library (Libraries → E-mail). New documents are analysed as soon as they arrive.':
    'Die Konten richtest du pro Bibliothek ein (Bibliotheken → E-Mail). Neue Dokumente werden analysiert, sobald sie ankommen.',
  Health: 'Zustand',
  'Run maintenance now': 'Wartung jetzt ausführen',
  'In the trash': 'Im Papierkorb',
  Files: 'Dateien',
  'Store: {dir} · id {id}': 'Speicher: {dir} · ID {id}',
  'Database check:': 'Datenbankprüfung:',
  'not run yet': 'noch nicht gelaufen',
  ok: 'OK',
  '{n} file(s) are missing or damaged – restore them from your backup.':
    '{n} Datei(en) fehlen oder sind beschädigt – stelle sie aus deiner Sicherung wieder her.',
  'Office documents': 'Office-Dokumente',
  'Word, Excel, PowerPoint, OpenDocument and RTF files become PDFs – with LibreOffice inside Paperless-AI, no extra service. The original file is kept.':
    'Word-, Excel-, PowerPoint-, OpenDocument- und RTF-Dateien werden zu PDFs – mit LibreOffice direkt in Paperless-AI, ohne zusätzlichen Dienst. Die Originaldatei bleibt erhalten.',
  'Accept Office documents': 'Office-Dokumente annehmen',
  'Switching it on downloads LibreOffice once (~80 MB, ~250 MB on disk in data/office). While it converts it needs about 1.3 GB of memory; it is unloaded again when idle. HTML pages and e-mails are then kept as PDF as well.':
    'Beim Einschalten wird LibreOffice einmalig heruntergeladen (~80 MB, ~250 MB auf der Festplatte in data/office). Während der Umwandlung braucht es etwa 1,3 GB Arbeitsspeicher; im Leerlauf wird es wieder entladen. HTML-Seiten und E-Mails werden dann ebenfalls als PDF abgelegt.',
  'Save the settings to download and use the converter.':
    'Speichere die Einstellungen, um den Konverter herunterzuladen und zu verwenden.',
  'Save the settings to switch off the converter.': 'Speichere die Einstellungen, um den Konverter auszuschalten.',
  'Converter:': 'Konverter:',
  ready: 'bereit',
  downloading: 'wird heruntergeladen',
  installing: 'wird installiert',
  'not installed': 'nicht installiert',
  'not installed yet': 'noch nicht installiert',
  'LibreOffice (converter {version})': 'LibreOffice (Konverter {version})',
  'starting ({mb} MB so far)': 'startet ({mb} MB bisher)',
  starting: 'startet',
  'loaded, uses {mb} MB of memory': 'geladen, belegt {mb} MB Arbeitsspeicher',
  'loaded, uses some of memory': 'geladen, belegt etwas Arbeitsspeicher',
  'not loaded, uses no memory ({mb} MB while loaded)':
    'nicht geladen, belegt keinen Arbeitsspeicher ({mb} MB im geladenen Zustand)',
  'not loaded, uses no memory': 'nicht geladen, belegt keinen Arbeitsspeicher',
  'start took {seconds} s': 'Start dauerte {seconds} s',
  '{n} conversion(s), last {seconds} s': '{n} Umwandlung(en), zuletzt {seconds} s',
  '{n} conversion(s)': '{n} Umwandlung(en)',
  '{n} failed': '{n} fehlgeschlagen',
  'Download now': 'Jetzt herunterladen',
  'Keep LibreOffice loaded': 'LibreOffice geladen halten',
  'Loaded when Paperless-AI starts, so no Office document waits for it (its start took {seconds} s last time) – in exchange it keeps using about {mb} MB of memory all the time.':
    'Wird beim Start von Paperless-AI geladen, damit kein Office-Dokument darauf warten muss (der Start dauerte zuletzt {seconds} s) – dafür belegt es ständig etwa {mb} MB Arbeitsspeicher.',
  'Loaded when Paperless-AI starts, so no Office document waits for it – in exchange it keeps using about {mb} MB of memory all the time.':
    'Wird beim Start von Paperless-AI geladen, damit kein Office-Dokument darauf warten muss – dafür belegt es ständig etwa {mb} MB Arbeitsspeicher.',
  'Unload after (minutes idle)': 'Entladen nach (Minuten Leerlauf)',
  'Gives the memory back between conversions.': 'Gibt den Arbeitsspeicher zwischen Umwandlungen wieder frei.',
  'Longest conversion (seconds)': 'Längste Umwandlung (Sekunden)',
  'A conversion that takes longer is tried once more.': 'Eine Umwandlung, die länger dauert, wird noch einmal versucht.',
  'The mail server accepted the connection': 'Der Mailserver hat die Verbindung angenommen',
  'E-mail': 'E-Mail',
  'Workflows can send e-mails (action “Send an e-mail”). Recipients only hear about documents they may read.':
    'Workflows können E-Mails senden (Aktion „E-Mail senden“). Empfänger erfahren nur von Dokumenten, die sie lesen dürfen.',
  'Save first': 'Erst speichern',
  'Test connection': 'Verbindung testen',
  'Mail server (SMTP)': 'Mailserver (SMTP)',
  Port: 'Port',
  Security: 'Sicherheit',
  'none (local relay)': 'keine (lokales Relay)',
  'User name': 'Benutzername',
  Password: 'Passwort',
  Sender: 'Absender',
  'e.g. {example}': 'z. B. {example}',
  '{n} document(s) exported': '{n} Dokument(e) exportiert',
  Export: 'Export',
  'Your documents are never locked in: export them as plain folders or for Paperless-ngx (document_importer).':
    'Deine Dokumente sind nie eingesperrt: Exportiere sie als einfache Ordner oder für Paperless-ngx (document_importer).',
  Format: 'Format',
  'Folders library/correspondent/year + metadata.json/.csv': 'Ordner Bibliothek/Korrespondent/Jahr + metadata.json/.csv',
  'Directory on the server': 'Verzeichnis auf dem Server',
  'Below data/exports (a name is enough) or below PAPERLESS_AI_EXPORT_DIR. Empty: data/exports/<format>-<time>. Must be empty.':
    'Unterhalb von data/exports (ein Name genügt) oder unterhalb von PAPERLESS_AI_EXPORT_DIR. Leer: data/exports/<Format>-<Zeit>. Muss leer sein.',
  Checksums: 'Prüfsummen',
  'As the target Paperless-ngx computes them – its sanity check compares them with the files.':
    'So, wie das Ziel-Paperless-ngx sie berechnet – dessen Prüfung (sanity check) vergleicht sie mit den Dateien.',
  'SHA-256 (current Paperless-ngx)': 'SHA-256 (aktuelles Paperless-ngx)',
  'MD5 (older Paperless-ngx)': 'MD5 (älteres Paperless-ngx)',
  'Export now': 'Jetzt exportieren',
  'Migration from Paperless-ngx': 'Migration von Paperless-ngx',
  '{documents} document(s), {files} file(s), {size} in {directory}':
    '{documents} Dokument(e), {files} Datei(en), {size} in {directory}',
  Barcodes: 'Barcodes',
  'Read barcodes on scanned PDFs and photos – from every intake (upload, watch folders, e-mail, WebDAV, apps). Codes 128, 39, 93, EAN, ITF, QR codes, Data Matrix, PDF417 and Aztec.':
    'Liest Barcodes auf gescannten PDFs und Fotos – aus jedem Eingang (Hochladen, Überwachungsordner, E-Mail, WebDAV, Apps). Code 128, 39, 93, EAN, ITF, QR-Codes, Data Matrix, PDF417 und Aztec.',
  'Split at separator pages': 'An Trennblättern aufteilen',
  'Scan a whole stack at once: a sheet with this barcode between two documents starts the next one.':
    'Scanne einen ganzen Stapel auf einmal: Ein Blatt mit diesem Barcode zwischen zwei Dokumenten beginnt das nächste.',
  'Text of the separator barcode': 'Text des Trennblatt-Barcodes',
  'PATCHT is the patch code sheet of Paperless-ngx.': 'PATCHT ist das Patch-Code-Blatt von Paperless-ngx.',
  'Separator pages': 'Trennblätter',
  Removed: 'Entfernt',
  'Kept as the first page of the next document': 'Als erste Seite des nächsten Dokuments behalten',
  'Archive serial numbers (ASN)': 'Archivseriennummern (ASN)',
  'A label like “{prefix}00042” sets the archive serial number 42 – and starts a new document. An ASN that another document has is not used (a note says so).':
    'Ein Etikett wie „{prefix}00042“ setzt die Archivseriennummer 42 – und beginnt ein neues Dokument. Eine ASN, die schon ein anderes Dokument hat, wird nicht verwendet (eine Notiz weist darauf hin).',
  'A label like “{prefix}00042” sets the archive serial number 42. An ASN that another document has is not used (a note says so).':
    'Ein Etikett wie „{prefix}00042“ setzt die Archivseriennummer 42. Eine ASN, die schon ein anderes Dokument hat, wird nicht verwendet (eine Notiz weist darauf hin).',
  'ASN prefix': 'ASN-Präfix',
  'A barcode like “{prefix}Invoice” adds the tag “Invoice”.': 'Ein Barcode wie „{prefix}Rechnung“ fügt den Tag „Rechnung“ hinzu.',
  'Tag prefix': 'Tag-Präfix',
  'Pages to read': 'Zu lesende Seiten',
  '0: all. Fewer pages are faster when the codes are always at the start.':
    '0: alle. Weniger Seiten sind schneller, wenn die Codes immer am Anfang stehen.',

  // components/folderViewCard.tsx
  'The folder view is up to date': 'Die Ordneransicht ist aktuell',
  'Folder view': 'Ordneransicht',
  'The documents also as files in readable folders – e.g. Family/Stadtwerke/2024/Electricity bill.pdf – for your NAS, backups or a file manager. The archive itself is not changed.':
    'Die Dokumente zusätzlich als Dateien in lesbaren Ordnern – z. B. Familie/Stadtwerke/2024/Stromrechnung.pdf – für dein NAS, Backups oder einen Dateimanager. Das Archiv selbst bleibt unverändert.',
  'Update now': 'Jetzt aktualisieren',
  'Keep a folder view': 'Ordneransicht pflegen',
  'Files are linked, not copied (hardlinks: no extra space) and read-only. On another disk they are copied. Changes of titles, correspondents … move them.':
    'Dateien werden verlinkt, nicht kopiert (Hardlinks: kein zusätzlicher Platz), und sind schreibgeschützt. Auf einer anderen Festplatte werden sie kopiert. Änderungen an Titeln, Korrespondenten … verschieben sie.',
  'A path on the server (in Docker: inside the container). Empty: data/folders – on the same disk as the files, so they are linked.':
    'Ein Pfad auf dem Server (in Docker: im Container). Leer: data/folders – auf derselben Festplatte wie die Dateien, damit sie verlinkt werden.',
  'As shown – the archived PDF where there is one': 'Wie angezeigt – das archivierte PDF, wo es eines gibt',
  'The original files': 'Die Originaldateien',
  Template: 'Vorlage',
  'As Paperless-ngx (PAPERLESS_FILENAME_FORMAT): “/” makes folders, the extension is added. Placeholders:':
    'Wie in Paperless-ngx (PAPERLESS_FILENAME_FORMAT): „/“ erzeugt Ordner, die Dateiendung wird angehängt. Platzhalter:',
  'Example – the newest documents': 'Beispiel – die neuesten Dokumente',
  'not written': 'nicht geschrieben',
  '{n} file(s)': '{n} Datei(en)',
  '{n} copied (other disk)': '{n} kopiert (andere Festplatte)',
  'in {dir}': 'in {dir}',
  'checked {date}': 'geprüft am {date}',
  'Delete the storage path “{name}”?': 'Speicherpfad „{name}“ löschen?',
  '{n} document(s) use it – they go back to the template of the folder view.':
    '{n} Dokument(e) nutzen ihn – sie bekommen wieder die Vorlage der Ordneransicht.',
  'Storage paths': 'Speicherpfade',
  'A template of their own for some documents – e.g. “Taxes/{year}/{title}”. Set them on the document page or with a workflow.':
    'Eine eigene Vorlage für einzelne Dokumente – z. B. „Steuern/{year}/{title}“. Setze sie auf der Dokumentseite oder mit einem Workflow.',
  '{n} document(s)': '{n} Dokument(e)',
  '(the template of the folder view)': '(die Vorlage der Ordneransicht)',
  'Edit {name}': '{name} bearbeiten',
  'Delete {name}': '{name} löschen',
  'No storage paths yet.': 'Noch keine Speicherpfade.',
  'Storage path saved': 'Speicherpfad gespeichert',
  'Edit “{name}”': '„{name}“ bearbeiten',
  'New storage path': 'Neuer Speicherpfad',
  'Empty: the template of the folder view. The same placeholders, e.g. Taxes/{year}/{correspondent} – {title}.':
    'Leer: die Vorlage der Ordneransicht. Dieselben Platzhalter, z. B. Steuern/{year}/{correspondent} – {title}.',

  // pages/Settings.tsx
  Hide: 'Ausblenden',
  Show: 'Anzeigen',
  'Copied to clipboard': 'In die Zwischenablage kopiert',
  'Copying failed – select the text and copy it manually': 'Kopieren fehlgeschlagen – markiere den Text und kopiere ihn von Hand',
  'Global API key': 'Globaler API-Schlüssel',
  'The key of earlier versions: full administrator access. Prefer personal keys with limited permissions (Settings → API keys) – this one keeps the browser extension and existing webhooks working.':
    'Der Schlüssel früherer Versionen: voller Administratorzugriff. Nutze lieber persönliche Schlüssel mit eingeschränkten Berechtigungen (Einstellungen → API-Schlüssel) – dieser hier hält die Browsererweiterung und bestehende Webhooks am Laufen.',
  'Generate a new API key?': 'Neuen API-Schlüssel erzeugen?',
  'The current key stops working immediately. Update your webhooks and integrations afterwards.':
    'Der aktuelle Schlüssel funktioniert sofort nicht mehr. Passe danach deine Webhooks und Integrationen an.',
  Generate: 'Erzeugen',
  'New API key generated': 'Neuer API-Schlüssel erzeugt',
  Regenerate: 'Neu erzeugen',
  'API documentation →': 'API-Dokumentation →',
  'Process documents instantly with a Paperless workflow': 'Dokumente sofort mit einem Paperless-Workflow verarbeiten',
  'In Paperless-ngx open {workflows} → {add}, trigger {trigger}.':
    'Öffne in Paperless-ngx {workflows} → {add}, Auslöser {trigger}.',
  'Add the action {webhook} with this URL:': 'Füge die Aktion {webhook} mit dieser URL hinzu:',
  'Enable {option} and add the parameter {param} = {value} – or send JSON {json}. Older Paperless-ngx versions write the placeholder with single braces: {old}.':
    'Aktiviere {option} und füge den Parameter {param} = {value} hinzu – oder sende JSON {json}. Ältere Paperless-ngx-Versionen schreiben den Platzhalter mit einfachen Klammern: {old}.',
  'Add the header {header} with the API key above.': 'Füge den Header {header} mit dem API-Schlüssel von oben hinzu.',
  'Optional body fields: {prompt} (custom prompt for this document) and {force} (process even if already processed).':
    'Optionale Felder im Body: {prompt} (eigener Prompt für dieses Dokument) und {force} (auch verarbeiten, wenn schon verarbeitet).',
  'The new passwords do not match': 'Die neuen Passwörter stimmen nicht überein',
  'Account updated': 'Konto aktualisiert',
  'Your account': 'Dein Konto',
  Username: 'Benutzername',
  'New password': 'Neues Passwort',
  'Leave empty to keep the current password. Changing it signs out all other sessions.':
    'Leer lassen, um das aktuelle Passwort zu behalten. Eine Änderung meldet alle anderen Sitzungen ab.',
  'Confirm new password': 'Neues Passwort bestätigen',
  'Current password': 'Aktuelles Passwort',
  'Required to confirm the change.': 'Nötig, um die Änderung zu bestätigen.',
  'Update account': 'Konto aktualisieren',
  'Default library saved': 'Standardbibliothek gespeichert',
  Uploads: 'Hochladen',
  'Default library': 'Standardbibliothek',
  'Where your documents go when no library is chosen: sharing from the phone, the WebDAV inbox root, scanner apps and API uploads without a library. An API key limited to libraries uses its own.':
    'Wohin deine Dokumente kommen, wenn keine Bibliothek gewählt ist: Teilen vom Handy, die oberste Ebene des WebDAV-Posteingangs, Scanner-Apps und API-Uploads ohne Bibliothek. Ein auf Bibliotheken beschränkter API-Schlüssel nutzt seine eigene.',
  'The oldest one I can add to ({name})': 'Die älteste, in die ich Dokumente legen darf ({name})',
  'The oldest one I can add to': 'Die älteste, in die ich Dokumente legen darf',
  'Your account is now linked with single sign-on': 'Dein Konto ist jetzt mit Single Sign-on verknüpft',
  'PNG, JPEG or WebP up to 2 MB. Everyone signed in to Paperless-AI can see it.':
    'PNG, JPEG oder WebP bis 2 MB. Alle, die bei Paperless-AI angemeldet sind, können es sehen.',
  'Signed in as {name}.': 'Angemeldet als {name}.',
  'This account was created by single sign-on – it has no password; the provider takes care of it (including multi-factor authentication).':
    'Dieses Konto wurde per Single Sign-on angelegt – es hat kein Passwort; darum kümmert sich der Anbieter (einschließlich Multi-Faktor-Authentifizierung).',
  'Your account and your API keys.': 'Dein Konto und deine API-Schlüssel.',
  Account: 'Konto',
  'API keys': 'API-Schlüssel',
  'Settings saved – changes are active immediately': 'Einstellungen gespeichert – Änderungen sind sofort aktiv',
  'Paperless-ngx connection failed': 'Verbindung zu Paperless-ngx fehlgeschlagen',
  'Sign-in provider not reachable': 'Anmeldeanbieter nicht erreichbar',
  'AI connection failed': 'KI-Verbindung fehlgeschlagen',
  'Save the settings anyway?': 'Einstellungen trotzdem speichern?',
  'Save anyway': 'Trotzdem speichern',
  Archive: 'Archiv',
  'Paperless-ngx (import)': 'Paperless-ngx (Import)',
  'AI provider': 'KI-Anbieter',
  Processing: 'Verarbeitung',
  Prompt: 'Prompt',
  'Custom fields': 'Benutzerdefinierte Felder',
  'External data': 'Externe Daten',
  'Ask your archive': 'Frag dein Archiv',
  'Sign-in': 'Anmeldung',
  Notifications: 'Benachrichtigungen',
  'API & webhooks': 'API & Webhooks',
  'Users & groups': 'Benutzer & Gruppen',
  'Audit log': 'Audit-Protokoll',
  'All changes take effect immediately after saving – no restart required.':
    'Alle Änderungen wirken sofort nach dem Speichern – kein Neustart nötig.',
  'Some settings are defined by environment variables (marked with a lock) and cannot be changed here.':
    'Einige Einstellungen sind durch Umgebungsvariablen festgelegt (mit einem Schloss markiert) und lassen sich hier nicht ändern.',
  'Paperless-ngx connection': 'Verbindung zu Paperless-ngx',
  'Compatible with Paperless-ngx 2.x and 3.x (API version is detected automatically).':
    'Kompatibel mit Paperless-ngx 2.x und 3.x (die API-Version wird automatisch erkannt).',
  'Used for document analysis and both chats.': 'Wird für die Dokumentanalyse und beide Chats verwendet.',
  'Automatic processing': 'Automatische Verarbeitung',
  'What the AI may change': 'Was die KI ändern darf',
  'Values the AI should extract into Paperless custom fields.':
    'Werte, die die KI in benutzerdefinierte Felder von Paperless übernehmen soll.',
  'Ask your archive (RAG)': 'Frag dein Archiv (RAG)',
  'Semantic search and question answering over all documents.': 'Semantische Suche und Antworten auf Fragen über alle Dokumente.',
  'How you sign in to Paperless-AI: user name and password, single sign-on (OpenID Connect) or both.':
    'Wie du dich bei Paperless-AI anmeldest: Benutzername und Passwort, Single Sign-on (OpenID Connect) oder beides.',
  'You have unsaved changes': 'Du hast ungespeicherte Änderungen',
  Discard: 'Verwerfen',

  // pages/Migration.tsx
  idle: 'wartet',
  importing: 'wird importiert',
  paused: 'pausiert',
  imported: 'importiert',
  failed: 'fehlgeschlagen',
  cutover: 'umgestellt',
  owner: 'Besitzer',
  editor: 'Bearbeiter',
  viewer: 'Leser',
  Shared: 'Gemeinsam',
  'Import from Paperless-ngx': 'Aus Paperless-ngx importieren',
  'Move to the built-in archive': 'Ins integrierte Archiv umziehen',
  'Paperless-AI copies your documents from Paperless-ngx into this archive, next to the documents that are here already. Paperless-ngx is only read.':
    'Paperless-AI kopiert deine Dokumente aus Paperless-ngx in dieses Archiv, neben die Dokumente, die schon hier sind. Paperless-ngx wird nur gelesen.',
  'Paperless-AI copies your documents from Paperless-ngx into its own archive – with the same ids, so the AI history, OCR results, the calendar and “Ask your archive” stay as they are. Paperless-ngx is only read until you switch.':
    'Paperless-AI kopiert deine Dokumente aus Paperless-ngx in sein eigenes Archiv – mit denselben IDs, sodass KI-Verlauf, OCR-Ergebnisse, Kalender und „Frag dein Archiv“ erhalten bleiben. Paperless-ngx wird nur gelesen, bis du umstellst.',
  'The built-in archive has {n} document(s) of its own': 'Das integrierte Archiv enthält bereits {n} eigene Dokument(e)',
  'With Paperless-ngx connected the import keeps the document ids, so it cannot run next to them. Import from the built-in archive instead – there the documents get new ids.':
    'Solange Paperless-ngx verbunden ist, behält der Import die Dokument-IDs und kann deshalb nicht neben ihnen laufen. Importiere stattdessen aus dem integrierten Archiv – dort bekommen die Dokumente neue IDs.',
  'Import into this archive ({n} document(s) are here already)': 'Import in dieses Archiv ({n} Dokument(e) sind schon hier)',
  'The imported documents get new ids next to them and keep title, date, tags, correspondent, type, custom fields and their text from Paperless-ngx. Libraries, tags, correspondents and types with the same name are used, not created twice. An AI history of another Paperless-AI installation is not carried over. Address and token of Paperless-ngx: Settings → Paperless-ngx (import).':
    'Die importierten Dokumente bekommen daneben neue IDs und behalten Titel, Datum, Tags, Korrespondent, Typ, benutzerdefinierte Felder und ihren Text aus Paperless-ngx. Bibliotheken, Tags, Korrespondenten und Typen mit gleichem Namen werden verwendet, nicht doppelt angelegt. Ein KI-Verlauf einer anderen Paperless-AI-Installation wird nicht übernommen. Adresse und Token von Paperless-ngx: Einstellungen → Paperless-ngx (Import).',
  'The built-in archive is in use': 'Das integrierte Archiv ist in Betrieb',
  'Switched {date}. Keep Paperless-ngx (read-only) for a while before you shut it down – switching back is possible as long as it exists.':
    'Umgestellt am {date}. Behalte Paperless-ngx (schreibgeschützt) noch eine Weile, bevor du es abschaltest – zurückwechseln geht, solange es existiert.',
  '1. Analyse': '1. Analyse',
  'What is in Paperless-ngx, how much space it needs and what cannot be moved.':
    'Was in Paperless-ngx liegt, wie viel Platz es braucht und was sich nicht übernehmen lässt.',
  Analyse: 'Analysieren',
  'Nothing is changed – this only reads Paperless-ngx.': 'Nichts wird verändert – Paperless-ngx wird nur gelesen.',
  'The token is not a superuser: only the documents it can see are moved.':
    'Das Token gehört keinem Superuser: Nur die Dokumente, die es sehen kann, werden übernommen.',
  Pages: 'Seiten',
  Correspondents: 'Korrespondenten',
  'Document types': 'Dokumenttypen',
  Users: 'Benutzer',
  Groups: 'Gruppen',
  'Space needed: about {size}': 'Benötigter Platz: etwa {size}',
  '{size} free': '{size} frei',
  'not enough': 'nicht genug',
  'Not moved': 'Nicht übernommen',
  '{workflows} Paperless-ngx workflows and {rules} matching rules – rebuild them as workflows here':
    '{workflows} Paperless-ngx-Workflows und {rules} Zuweisungsregeln – baue sie hier als Workflows nach',
  '{accounts} mail accounts, {rules} mail rules – set them up under Libraries → E-mail':
    '{accounts} E-Mail-Konten, {rules} E-Mail-Regeln – richte sie unter Bibliotheken → E-Mail ein',
  '{views} saved views, {links} share links': '{views} gespeicherte Ansichten, {links} Freigabelinks',
  '{n} custom field value(s) do not fit their type – they are kept as text':
    '{n} Wert(e) benutzerdefinierter Felder passen nicht zu ihrem Typ – sie werden als Text übernommen',
  '2. Libraries and people': '2. Bibliotheken und Personen',
  'Paperless-ngx has permissions per document; libraries are coarser on purpose. Check who will see what before importing.':
    'Paperless-ngx hat Berechtigungen pro Dokument; Bibliotheken sind bewusst gröber. Prüfe vor dem Import, wer was sehen wird.',
  Strategy: 'Strategie',
  'One library': 'Eine Bibliothek',
  'A library per owner': 'Eine Bibliothek pro Besitzer',
  Rules: 'Regeln',
  'An existing library or a new one. Everyone gets access – admins as owners, the others as editors.':
    'Eine vorhandene oder eine neue Bibliothek. Alle erhalten Zugriff – Administratoren als Besitzer, die anderen als Bearbeiter.',
  'Everyone gets access – admins as owners, the others as editors.':
    'Alle erhalten Zugriff – Administratoren als Besitzer, die anderen als Bearbeiter.',
  'Library for documents without owner': 'Bibliothek für Dokumente ohne Besitzer',
  'Each owner gets their library; people with permissions on their documents become viewers or editors.':
    'Jeder Besitzer bekommt eine eigene Bibliothek; Personen mit Berechtigungen auf seine Dokumente werden Leser oder Bearbeiter.',
  Owner: 'Besitzer',
  'Owner (user name)': 'Besitzer (Benutzername)',
  Tag: 'Tag',
  'Storage path': 'Speicherpfad',
  'Remove rule': 'Regel entfernen',
  'Add rule': 'Regel hinzufügen',
  'Everything else goes to': 'Alles andere kommt in',
  'Archived PDFs too': 'Auch archivierte PDFs',
  'Paperless-ngx’s OCR’d PDF/A (more space; the text is imported anyway).':
    'Die per OCR erzeugten PDF/A von Paperless-ngx (mehr Platz; der Text wird ohnehin importiert).',
  'Create missing accounts': 'Fehlende Konten anlegen',
  'Disabled, without password – activate them or link them to single sign-on.':
    'Deaktiviert, ohne Passwort – aktiviere sie oder verknüpfe sie mit Single Sign-on.',
  'Documents at the same time': 'Dokumente gleichzeitig',
  'Analyse with the AI': 'Mit der KI analysieren',
  'Off: the documents keep the metadata from Paperless-ngx (no AI costs). On: every imported document is analysed again.':
    'Aus: Die Dokumente behalten die Metadaten aus Paperless-ngx (keine KI-Kosten). An: Jedes importierte Dokument wird erneut analysiert.',
  'Show who will see what': 'Zeigen, wer was sehen wird',
  Members: 'Mitglieder',
  'Accounts: {list}. Administrators of Paperless-AI become owners of every library.':
    'Konten: {list}. Administratoren von Paperless-AI werden Besitzer jeder Bibliothek.',
  'new (disabled)': 'neu (deaktiviert)',
  'not moved': 'nicht übernommen',
  'none readable with this token': 'keine mit diesem Token lesbar',
  'Some people would see more than in Paperless-ngx': 'Manche Personen würden mehr sehen als in Paperless-ngx',
  '{list}. Use rules to put those documents into a separate library if that is not wanted.':
    '{list}. Wenn das nicht gewollt ist, lege diese Dokumente mit Regeln in eine eigene Bibliothek.',
  '{user}: {n} more document(s) in “{library}”': '{user}: {n} Dokument(e) mehr in „{library}“',
  '3. Import': '3. Import',
  'Documents are copied one by one; you can pause and continue at any time. Errors do not stop the import.':
    'Die Dokumente werden einzeln kopiert; du kannst jederzeit pausieren und weitermachen. Fehler halten den Import nicht auf.',
  'Import progress': 'Importfortschritt',
  '{n} of {total} imported': '{n} von {total} importiert',
  '{n} deleted in Paperless-ngx': '{n} in Paperless-ngx gelöscht',
  running: 'läuft',
  'last sync {date}': 'letzter Abgleich {date}',
  'Import started': 'Import gestartet',
  'Start the import': 'Import starten',
  Pause: 'Pausieren',
  Continue: 'Weiter',
  '{added} new, {updated} changed, {deleted} deleted': '{added} neu, {updated} geändert, {deleted} gelöscht',
  'Sync changes from Paperless-ngx': 'Änderungen aus Paperless-ngx abgleichen',
  'The imported documents and their files are removed from this archive; the documents that were here before stay. Paperless-ngx is not affected.':
    'Die importierten Dokumente und ihre Dateien werden aus diesem Archiv entfernt; die Dokumente, die vorher hier waren, bleiben. Paperless-ngx ist nicht betroffen.',
  'All imported documents and files are removed from the built-in archive. Paperless-ngx is not affected.':
    'Alle importierten Dokumente und Dateien werden aus dem integrierten Archiv entfernt. Paperless-ngx ist nicht betroffen.',
  'Discard the import?': 'Import verwerfen?',
  'Import discarded': 'Import verworfen',
  '4. Switch': '4. Umstellen',
  'Processing pauses, a last sync runs, then Paperless-AI uses the built-in archive.':
    'Die Verarbeitung pausiert, ein letzter Abgleich läuft, dann nutzt Paperless-AI das integrierte Archiv.',
  'The built-in archive is in use.': 'Das integrierte Archiv ist in Betrieb.',
  'Switch back to Paperless-ngx?': 'Zurück zu Paperless-ngx wechseln?',
  'Changes made in the built-in archive since the switch are not in Paperless-ngx.':
    'Änderungen, die seit der Umstellung im integrierten Archiv gemacht wurden, sind nicht in Paperless-ngx.',
  'Switch back': 'Zurückwechseln',
  'Back on Paperless-ngx – {n} change(s) since the switch stay in the built-in archive':
    'Zurück auf Paperless-ngx – {n} Änderung(en) seit der Umstellung bleiben im integrierten Archiv',
  'Switch to the built-in archive?': 'Auf das integrierte Archiv umstellen?',
  'From now on documents are stored and changed in Paperless-AI. Paperless-ngx stays as it is.':
    'Ab jetzt werden Dokumente in Paperless-AI gespeichert und geändert. Paperless-ngx bleibt, wie es ist.',
  Switch: 'Umstellen',
  'The built-in archive is in use now': 'Das integrierte Archiv ist jetzt in Betrieb',
  'Switch to the built-in archive': 'Auf das integrierte Archiv umstellen',

  // pages/Trash.tsx
  '{n} document(s) restored': '{n} Dokument(e) wiederhergestellt',
  'Delete {n} document(s) for good?': '{n} Dokument(e) endgültig löschen?',
  'The files and everything recorded about them are removed. This cannot be undone.':
    'Die Dateien und alles, was über sie gespeichert ist, werden entfernt. Das lässt sich nicht rückgängig machen.',
  'Delete for good': 'Endgültig löschen',
  '{n} document(s) deleted for good': '{n} Dokument(e) endgültig gelöscht',
  Trash: 'Papierkorb',
  'Deleted documents stay here for a while – the library decides how long – and can be restored.':
    'Gelöschte Dokumente bleiben eine Weile hier – wie lange, entscheidet die Bibliothek – und lassen sich wiederherstellen.',
  'Restore {n}': '{n} wiederherstellen',
  'Restore all': 'Alle wiederherstellen',
  'Delete {n} for good': '{n} endgültig löschen',
  'Delete all for good': 'Alle endgültig löschen',
  'The trash is empty': 'Der Papierkorb ist leer',
  'Select {title}': '{title} auswählen',
  'deleted {when} by {user}': 'gelöscht {when} von {user}',
  'deleted {when}': 'gelöscht {when}',
  'gone for good {date}': 'wird am {date} endgültig gelöscht',
  Restore: 'Wiederherstellen',
};

export default de;
