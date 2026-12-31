# Built-in archive

← [Documentation](README.md)

Paperless-AI can be the archive itself – no Paperless-ngx, Redis or Postgres needed. Choose *Built-in archive* in the setup (or set `PAPERLESS_AI_ARCHIVE=builtin`). Installations that use Paperless-ngx keep running as they are; they can [move over](#moving-from-paperless-ngx) at any time.

What it brings: upload, watch folders, e-mail (IMAP), a WebDAV inbox and sharing from the phone ([Getting documents in](intake.md)); PDFs, images, text files, e-mails and – optionally – Office documents ([File formats](#file-formats)); full-text search built for 200,000+ documents; file versions with text comparison; a change log with undo for every change; a trash; libraries with members and roles for families and teams; exports in the Paperless-ngx format or as plain folders.

## Storage

Files are stored content-addressed in `data/library`, or on another disk with `PAPERLESS_AI_STORAGE_DIR`; the database stays in `data/` (keep it on a local disk). *Settings → Archive & connection* shows the storage, runs the maintenance (integrity check, cleanup) and sets the defaults (largest file, days in the trash).

Files the database does not know, e.g. after going back to an older [backup](backup.md#after-a-restore), are not deleted at once: the maintenance puts them into `unknown/<date>` of the storage folder and deletes them 30 days later. If more than half of the files are unknown, they all stay where they are and the log says so. **Give every instance a storage folder of its own**: with one shared by two instances, e.g. a test instance started with the same `PAPERLESS_AI_STORAGE_DIR`, each one regards the files of the other as unknown.

## Notes

*Notes* on the document page: short remarks with author and time (“paid on 2 April”, “cancellation period 3 months”). Editors of the library add them; the author, owners of the library and administrators delete them. Notes are found by the search, shown in the apps for Paperless-ngx (`/ngx/api/documents/:id/notes/`) and taken over when moving from Paperless-ngx.

## Share links

*Share* on the document page (editors of the library) gives a document to someone without an account: a secret address `https://<your address>/share/<random>` that opens the file: the PDF as shown, or the original file. The link ends after 1, 7, 30 days or a year, or stays valid until it is revoked. The dialog lists the links of the document with how often each was opened; *Revoke* stops one at once. *Share links* in the menu (under *Inbox*, for those who can change a library) lists the links of all documents in the libraries you can change (active, ended or all), to copy or revoke them without opening each document.

- A link works only while the document exists (not in the trash) and *Settings → Archive & connection → Share links* is on; switching it off stops every link (`PAPERLESS_AI_SHARE_LINKS=false`).
- Whoever has the address can open the document: send it only to the person it is meant for. The address cannot be guessed (32 random bytes); requests are limited to 60 per minute and address. Creating and revoking are recorded in the audit log.
- Behind a reverse proxy, set the public address (*Settings → Sign-in*, `PAPERLESS_AI_URL`) so the links carry it; and `/share/` must be reachable from where the people you share with are.
- API: `GET/POST /api/documents/:id/share-links`, `DELETE /api/share-links/:id`; `GET /api/share-links` lists the links of all documents you may change (newest first, `?expired=true|false`, `?libraryId=`, paging with `limit` and `cursor`, available where `archive.shareLinkList` in `GET /api/session` is true); the apps for Paperless-ngx use `/ngx/api/share_links/` (their links point to `/ngx/share/<slug>`, which works too).

## Editing PDFs

On the document page (editors of the library):

- **Edit pages:** turn pages, remove them, put them in another order. The result is a **new version** – the one before stays under *Versions* and can be made current again. The text stays: turned pages keep the text the OCR read; after removing or reordering, a scan without a text layer is read again.
- **Split:** e.g. `1-2, 3, 4-6` - each comma starts a new document with the title (numbered), correspondent, type, tags and fields of this one; optionally the original goes to the trash. Scans without a text layer are read again.
- **Merge:** tick documents in the list → *Merge*: one new document with the pages in the order of the list, the metadata of the first and the tags of all (same library). It keeps the texts of the documents.

*Read again* means with OCR, also when the automatic OCR is off, for example for scans that came with their text from Paperless-ngx. The first use downloads the OCR models. A vision model only does it while OCR is switched on.

PDFs are edited as they are (text layer, fonts and images untouched); Office documents and e-mails by their archived PDF. Encrypted PDFs cannot be edited. API: `POST /api/documents/:id/pages`, `/split`, `POST /api/documents/merge`.

## Folder view

The archive keeps each file once, named by its checksum: safe and free of duplicates, but not readable without Paperless-AI. The **folder view** (*Settings → Archive & connection → Folder view*) adds readable folders next to it, like the storage paths of Paperless-ngx:

```
data/folders/Family/Stadtwerke/2024/Electricity bill March.pdf
data/folders/Family/none/2024/Termination gym.pdf
data/folders/Taxes/2024/Tax office – Assessment 2023.pdf
```

- **Template:** as `PAPERLESS_FILENAME_FORMAT` of Paperless-ngx – `{{ library }}/{{ correspondent }}/{{ created_year }}/{{ title }}` by default. "/" makes folders, the extension is added; missing values are `none` (a document without a date has the day it was added). Placeholders: `title`, `correspondent`, `document_type`, `library`, `storage_path`, `tag_list`, `owner_username`, `original_name`, `asn`, `doc_pk`, `created`, `created_year`, `created_year_short`, `created_month`, `created_month_name`, `created_month_name_short`, `created_day` (the same with `added_`), and `{{ custom_fields | get_cf_value('Name', 'default') }}`. The old `{title}` works too. The settings show the paths of the newest documents while you type.
- **Storage paths** give some documents a template of their own (e.g. `Taxes/{{ created_year }}/{{ correspondent }} - {{ title }}`): owners of a library add them in the same section; set them on the document page, for several documents at once in the list (bar at the bottom: *Storage path*), with a workflow (*Set storage path*) or from the apps.
- **Files:** *as shown* (the archived PDF of Office documents and e-mails) or the originals.
- **No extra space:** the files are hardlinks to the stored ones – on the same disk. In another folder on another disk (e.g. a NAS share) they are copied. They are read-only: the stored file must never change.
- **Kept up to date:** a new title, correspondent, version, the trash … move or remove the file at once; renamed correspondents, libraries or a new template update the whole view (*Update now* does it right away). Two documents with the same name get `(2)`, `(3)` …
- **Your files stay yours:** only files the view put there itself are ever removed. Switched off, the view takes its files away again; the archive is not touched.
- **Docker:** the default folder is `data/folders` – with `data` as a host folder (e.g. `/opt/paperless-ai/data`) you see it on the host right away. Another folder must be mounted into the container; it cannot be a watch folder or lie inside one.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `PAPERLESS_AI_ARCHIVE` | `builtin` or `paperless` |
| `PAPERLESS_AI_STORAGE_DIR` | where the files go (default `data/library`) |
| `PAPERLESS_AI_CONSUME_DIR` | main watch folder (see [watch folders](intake.md#watch-folders)); not inside the data directory or the file storage |
| `PAPERLESS_AI_FOLDER_VIEW`, `PAPERLESS_AI_FOLDER_VIEW_DIR` | [folder view](#folder-view) on/off and its folder (default `data/folders`) |
| `PAPERLESS_AI_FOLDER_VIEW_TEMPLATE` (or `PAPERLESS_FILENAME_FORMAT`) | template of the folder view |
| `PAPERLESS_AI_CONSUME_POLL` | seconds between two looks at the watch folders (default `10`) |
| `PAPERLESS_AI_BARCODE_SPLIT`, `_SEPARATOR`, `_ASN`, `_TAGS` (or the `PAPERLESS_CONSUMER_*` barcode variables of Paperless-ngx) | [barcodes](intake.md#barcodes): separator pages, archive serial numbers, tags |
| `PAPERLESS_AI_SHARE_LINKS` | `false`: no [share links](#share-links) (default `true`) |
| `PAPERLESS_AI_MAIL_POLL` | minutes between two checks of the e-mail accounts (default `5`) |
| `PAPERLESS_AI_MAIL_OAUTH_MICROSOFT_CLIENT_ID`, `_CLIENT_SECRET`, `_TENANT` / `PAPERLESS_AI_MAIL_OAUTH_GOOGLE_CLIENT_ID`, `_CLIENT_SECRET` | apps for the [e-mail sign-in with Microsoft or Google](intake.md#e-mail-sign-in-with-microsoft-or-google) |
| `PAPERLESS_AI_MAX_UPLOAD_MB` | largest file (default `200`) |
| `PAPERLESS_AI_OFFICE` | `true`: accept Office documents (downloads the [converter](#office-documents) on first start) |
| `PAPERLESS_AI_OFFICE_IDLE_MINUTES` | minutes without a conversion before LibreOffice is unloaded (default `5`); `0` keeps it loaded |
| `PAPERLESS_AI_OFFICE_TIMEOUT` | longest conversion in seconds, tried once more in a fresh process (default `120`) |
| `PAPERLESS_AI_OFFICE_URL` | another address of the converter package (a mirror); its SHA-512 is checked all the same |
| `PAPERLESS_AI_SCANS_DIR` | `docker-compose.yml` of the repository: host folder that appears as `/scans` in the container (default `./scans`) |
| `PAPERLESS_AI_EXPORT_DIR` | another directory exports may be written to (e.g. a mounted volume); default: only below `data/exports` |
| `PAPERLESS_AI_SMTP_HOST`, `_PORT`, `_SECURITY`, `_USER`, `_PASSWORD`, `_FROM` | e-mail for workflow notifications |
| `PAPERLESS_AI_WORKFLOW_HTTP_ACCESS`, `_ALLOWED_HOSTS` | where HTTP requests of workflows may connect (`public`, `private`, `all`, `off`) and, optionally, only which hosts |
| `PAPERLESS_AI_URL` | public address, used in links of e-mails and webhooks |

## File formats

The type of a file is read from its content – the name and the declared type are only hints.

| Format | What the archive does |
| --- | --- |
| PDF | stored as it is; text from its text layer, or OCR when it has none |
| Images (JPEG, PNG, TIFF, WebP, GIF, BMP) | stored as they are; text by OCR (with [searchable PDFs](ocr.md#searchable-pdf) on, the OCR also makes a PDF of them) |
| Text (`.txt`, `.md`, `.csv`, `.tsv`) | the text is read directly – UTF-8, UTF-16 or Windows-1252 (Excel exports) |
| HTML (`.html`) | its text; shown without scripts or anything loaded from elsewhere |
| E-mails (`.eml`) | sender, recipients, date, subject, message and the names of the attachments; the subject becomes the title, the day it was sent the date |
| Office documents (Word, Excel, PowerPoint, OpenDocument, RTF) | only with the [Office converter](#office-documents): kept as a PDF next to the original |

Other files are refused with the reason (also password-protected Office documents and Outlook `.msg` files – save the e-mail as `.eml`).

### Office documents

*Settings → Archive & connection → Office documents* (or `PAPERLESS_AI_OFFICE=true`) turns `.docx`, `.doc`, `.xlsx`, `.xls`, `.pptx`, `.ppt`, `.odt`, `.ods`, `.odp` and `.rtf` into PDFs, with LibreOffice compiled to WebAssembly, running inside Paperless-AI. No Gotenberg, no Tika, nothing to add to the compose file.

- **Download on first use:** switching it on downloads the converter once (~80 MB from the npm registry, ~250 MB in `data/office`), checked against a fixed SHA-512. Without internet access, put `libreoffice-converter-2.7.2.tgz` (from `https://registry.npmjs.org/@matbee/libreoffice-converter/-/libreoffice-converter-2.7.2.tgz`) into `data/office/` – it is installed from there.
- **What you get:** the PDF is what you see, search and download; the original stays and is offered under *Download → original*. Apps using the [Paperless-ngx API](mobile-apps.md) get the PDF as the archived version. OCR is not needed.
- **The text:** for Word and other text documents (`.docx`, `.doc`, `.odt`, `.rtf`) LibreOffice also exports the text itself: the main text with list numbers and table rows, plus headers, footers, text boxes (often the address of a letter) and footnotes. It is not read from the PDF, because a PDF can hold letters in another order than they are read: Vietnamese tone marks that LibreOffice takes from a fallback font (for example when the document uses Cambria or a theme font) end up after the line, and "nghệ" would be stored as "ngh … ệ" ([#1111](https://github.com/clusterzx/paperless-ai/issues/1111)). Should the text export fail, the text of the PDF is used. Spreadsheets and presentations get the text of their PDF. Documents already in the archive keep the text they were stored with; to read one again, upload it as a new version.
- **HTML pages and e-mails** are kept as PDF too while the converter is on (layout, tables and embedded pictures as sent; pictures from the internet are never loaded). Their text is read from the file itself either way, so they are stored at once and the PDF follows in the background, with its thumbnail: the mail check and uploads never wait for LibreOffice. PDFs still to be made are kept across a restart and made after the start. If the conversion fails, the document keeps its text without a PDF.
- **Memory:** LibreOffice runs in a process of its own and needs about **1 to 1.3 GB of memory while it is loaded** (*Settings → Archive & connection* shows how much). After 5 idle minutes (`PAPERLESS_AI_OFFICE_IDLE_MINUTES`) it is unloaded and the memory is free again; the next Office document waits for it to start. Leave it off on machines with less than 2 GB of free memory.
- **Keep LibreOffice loaded** (or `PAPERLESS_AI_OFFICE_IDLE_MINUTES=0`): it is loaded when Paperless-AI starts and stays loaded – no Office document ever waits for it; in exchange its memory stays in use (and a few percent of one CPU core).
- **Start time:** a few seconds. The WebAssembly build of LibreOffice could hang for up to ~80 s while starting (its main thread did not hand out new threads while it waited for one); Paperless-AI adjusts the converter once after the download – and existing installations before their next start – so this no longer happens. A start slower than 15 s is logged with its steps, the CPU time it used and the machine (`[office] LibreOffice started slowly …`) – please add those lines to a bug report.
- **Hangs:** a conversion that takes longer than 120 s (`PAPERLESS_AI_OFFICE_TIMEOUT`) is tried once more in a fresh process; if that fails as well, the intake is marked *failed* and can be retried in the inbox. A file LibreOffice cannot read is refused with its error. Other files are stored meanwhile: an Office document never holds up the PDFs behind it, and e-mails are stored before their PDF is made.
- **Fonts:** the common Latin, Greek, Cyrillic, Arabic and Hebrew fonts are included. For Chinese, Japanese or Korean documents put the font files (`.ttf`, `.otf`, `.ttc`, e.g. Noto Sans CJK) into `data/office/fonts/`; they are used from the next load on.
- **Known limits:** numbers in spreadsheets are formatted the English way (`84.15 €`); macros never run.
- The converter is [@matbee/libreoffice-converter](https://www.npmjs.com/package/@matbee/libreoffice-converter) (MPL-2.0), a build of LibreOffice (MPL-2.0).

## Libraries, users and roles

- **Libraries** keep documents apart (e.g. *Family*, *Club*, one per person). Tags, correspondents, document types and custom fields belong to a library. Library names are unique.
- **Roles** per library: *owner* (members and settings of the library; sees its watch folders and mail accounts), *editor* (add and change documents), *viewer* (read). Groups can be members; with single sign-on the groups of your identity provider can be used.
- **Users and groups** are managed by administrators in *Settings → Users & groups*; members are added to a library in *Libraries → library → Members*. Administrators are not automatically members of every library – a private library stays private.
- A library always keeps an owner who can sign in: a user or group that is its only owner cannot be deleted until it has another one.
- **Where uploads go** without a chosen library: the user's *default library* (*Settings → Account → Uploads*), else the oldest library they can add to. An API key can be limited to libraries (*Settings → API keys*) – uploads with it go there.

## Versions, change log, trash

- **Versions:** upload a new file to a document (document page → tab *Versions*); the texts of two versions can be compared, an older one made current again. Per library: keep at most n versions, delete old ones, analyse again on a new version.
- **Change log with undo:** every change (by you, the AI, a workflow) is logged on the document and in *History*, and can be undone.
- **Trash:** deleted documents stay in *Trash* for 30 days by default (per library) and can be restored.

## Moving from Paperless-ngx

Administrators of an installation that uses Paperless-ngx find *Move to built-in archive* in *Settings → Archive & connection* (or with Ctrl+K):

1. **Analyse** – what is in Paperless-ngx, how much space it needs, what cannot be taken over.
2. **Plan** – how permissions become libraries and people; a preview shows who will see what.
3. **Import** (can be paused; after a restart of the server it goes on by itself, and it stops with the reason when the disk is full or Paperless-ngx does not answer) - documents keep their Paperless-ngx ids, so the AI history, OCR results, calendar and *Ask your archive* stay valid (no new analysis, no new costs). Paperless-ngx is only read. The API token should see all documents (a superuser).
4. **Sync** - changes in Paperless-ngx can be taken over as often as needed. Documents deleted there go to the trash here - unless more than half of all documents are gone at once: then something else is wrong (another or an empty Paperless-ngx, a token that sees less), and they stay.
5. **Switch to the built-in archive** - without a restart, and only when every document is imported. If some could not be imported (e.g. their file is damaged in Paperless-ngx), you are told how many and can switch without them. Switching back is possible as long as Paperless-ngx exists. Documents Paperless-AI never processed (e.g. automatic processing was off) are analysed after the switch, unless *Analyse documents never analysed* is turned off: then they keep the metadata from Paperless-ngx, as do the documents later syncs bring in (*Analyse* in the document list analyses them when wanted).

Links to document pages of Paperless-ngx (`/documents/12/details`, `…/notes` and its other tabs) open the same document in Paperless-AI once it answers at their address. That holds after this move, which keeps the ids; after *Import from Paperless-ngx* (new ids, below) the same number is a different document.

An installation that already uses the built-in archive gets *Import from Paperless-ngx* instead: documents are imported with new ids and are not analysed again unless chosen. On the command line: `paperless-ai migrate analyse | plan | start | sync | status | cutover [--no-analyze] [--leave-failed] | discard`.

## Export

*Settings → Archive & connection → Export* writes everything in the format of the Paperless-ngx exporter (to import into Paperless-ngx) or as plain folders, below `data/exports` or `PAPERLESS_AI_EXPORT_DIR`. Both contain the notes. Files that are missing in the archive or damaged are listed at the end; the other documents are exported all the same. A folder with a file `EXPORT-INCOMPLETE.txt` is from an export that did not get to its end (e.g. a full disk): delete it and export again. On the command line:

```bash
docker compose exec paperless-ai node dist/server/cli.js export --format plain --out /app/data/exports/all
```

Design documents of the built-in archive: [docs/standalone](../standalone/README.md).
