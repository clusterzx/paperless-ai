# Getting documents in (built-in archive)

← [Documentation](README.md)

With Paperless-ngx as the archive, documents arrive through Paperless-ngx (its consume folder, mail rules, apps); uploads in Paperless-AI are handed to it. The channels below are those of the [built-in archive](built-in-archive.md).

Every file goes through the same intake: type check (PDF, images, text, HTML, e-mails and – with the [Office converter](built-in-archive.md#office-documents) – Office documents; see [File formats](built-in-archive.md#file-formats)), duplicate check (an identical file is stored once per library), text layer and thumbnail, then OCR when needed and the AI analysis. **Inbox → Recent intake** lists every attempt with its channel (`upload`, `api`, `webdav`, `folder`, `mail`, `share`) and status: `stored`, `duplicate`, `rejected` (type, size, rights – with the reason) or `failed` (a passing error, with **Retry**).

## Which library a file goes to

| Channel | Choice |
| --- | --- |
| Web upload | the *Library* field |
| REST | `libraryId=<id>` or `library=<name>` |
| WebDAV | the first folder: `/dav/inbox/<library>/…` |
| Watch folder of a library | that library |
| Main watch folder | its *Library* setting, or the first subfolder |
| E-mail | the account's library, or the library of the matching rule |
| Sharing from the phone, `post_document`, WebDAV root, REST without a library | the **default library** |

The default library: one of the libraries of the API key, if the key is limited to libraries; else the user's choice in *Settings → Account → Uploads*; else the oldest library they can add to.

## What the AI gets

A new document is analysed as soon as it is stored and read, without waiting for the next scan. The rules in *Settings → Processing & fields* apply to it, whatever the channel:

| Setting | A new document |
| --- | --- |
| *Process new documents automatically* off | is stored and read, but not analysed. It counts as *Not processed yet*; *Scan now* on the dashboard analyses all that wait |
| *Only process documents with specific tags* | is analysed when it has one of the tags - from the upload, the folder, the mail rule or a workflow; otherwise as soon as it gets one, with the next scan |
| *Exclude tags* | with one of these tags is never analysed by itself |

A document that is held back is still read by the built-in OCR, so the search finds it. A vision model is not used for that: it is an AI as well. Asking for a document (manual review, *Analyse* in the document list, the API) or the *Analyse with a prompt* action of a [workflow](../standalone/workflows.md) always works.

## API key

Most channels authenticate with a personal API key: *Settings → API keys → New key*, permission **Upload documents**. Optionally tick libraries – the key then only sees those, and uploads without a library go there (e.g. one key per scanner or phone). The key is shown once.

## Web upload

*Inbox*: drag files into the drop zone or choose them; on phones the camera is offered. Choose the library, tags for the uploads, or *Do not analyse with the AI*.

*Stack without separator sheets*: the file holds several documents. It is stored and read, but not analysed as a whole, and waits in the inbox under *Stacks to split*. *Split* opens the dialog with a suggestion of the AI where each document starts (it gets the first and last lines of each page; a scan the OCR has read is not read again for it); check it, move a wrong boundary with *Join with the one before* or the scissors below a page, split, and the new documents are analysed one by one. Tags chosen for the upload go to all of them. A file with one page is analysed as usual. Separator sheets and ASN labels still split first when [barcodes](#barcodes) are on; each part with more than one page is then a stack of its own.

Hundreds of files at once are fine: they are sent three at a time, the server keeps each file as soon as it has arrived and stores them in the background, in order – the analysis of the first ones starts while the others are still being sent, and a slow file (an Office document being converted) holds up none of the others. The upload goes on when you open another page (the sidebar shows it); only closing or reloading the tab before all files are sent would lose the rest, and the browser asks first. A file that was kept but not stored yet when Paperless-AI restarted shows as *failed* with **Retry**.

## REST

```bash
curl -H "x-api-key: $KEY" -F file=@scan.pdf -F library=Family -F tags=Taxes,2024 \
  https://paperless-ai.example.com/api/documents/upload
```

Fields: `file` (several allowed), `libraryId` or `library`, `title`, `created` (YYYY-MM-DD), `tags` (comma-separated), `correspondent`, `documentType`, `skipAnalysis=true`, `stack=true`, `prompt` (for the analysis, if the document gets one: see [What the AI gets](#what-the-ai-gets)). The answer lists each file with its status and document id. An `Idempotency-Key` header stores a request once (per user).

For many files add `?background=true`: the answer comes as soon as the files are kept (`queued` with an `intakeId`), they are stored in the background; `GET /api/intake?ids=<id>,<id>` gives the outcome (`stored` with `documentId`, `duplicate`, `rejected` or `failed` with the reason).

## Paperless-ngx compatible upload

Scanner apps and shortcuts that “upload to Paperless-ngx” can upload here:

```bash
curl -H "Authorization: Token $KEY" -F document=@scan.pdf -F title="Letter" \
  https://paperless-ai.example.com/api/documents/post_document/
```

The answer is the task id as in Paperless-ngx (a UUID string). The library is the default library of the key. `custom_fields` takes what Paperless-ngx takes (`{"3": "INV-42"}`, a list of ids or a single id); a value that does not fit the field is refused before anything is stored. A field of another library the key can read is added to the default library with its type, as tags are; a select field must exist there already, since its options cannot be taken over. Apps that need the whole Paperless-ngx API (tag lists, document views) connect to `https://paperless-ai.example.com/ngx`, see [Mobile apps](mobile-apps.md).

## WebDAV

Address `https://paperless-ai.example.com/dav/inbox/`, any user name, an API key with the upload permission as the password. *Settings → Archive & connection → WebDAV inbox* switches it off.

- `/dav/inbox/<library>/<tag>/<tag>/file.pdf` stores into that library with those tags; an unknown first folder is a tag as well. A library you can only read is refused (403).
- The inbox looks empty: files stay visible for ten minutes after the upload, documents are never listed or downloaded.
- **Windows:** *Map network drive* → the address → *Connect using different credentials*. Windows sends the password over HTTPS only and allows files up to 50 MB by default.
- **macOS:** Finder → *Go → Connect to Server* (⌘K) → the address.
- **iPhone:** the Files app has no WebDAV – use an app with WebDAV support or the [shortcut](#ios-shortcut).

## Watch folders

Files put into a watch folder (by a scanner, an SMB/FTP share or by hand) are stored once they stopped changing (two looks, every 10 seconds by default), then deleted or moved to `.done/<date>/`. Refused files go to `.failed/` with a `.error.txt` next to them. When the disk is full or the archive cannot be written for another passing reason, the files stay in the folder and are stored as soon as it works again. Hidden files, `*.tmp`, `*.part` and `~$…` are ignored. A file that cannot be removed (the folder is not writable) is stored once. The same file put in again is stored again when its document was deleted, and answered as a duplicate while the document is there.

- **Main folder:** *Settings → Archive & connection → Watch folder* (or `PAPERLESS_AI_CONSUME_DIR`), with its *Library* and what *Subfolders* mean: tags (`Taxes/scan.pdf` → tag “Taxes”), the library (`Family/Taxes/scan.pdf` → library “Family”, tag “Taxes”) or nothing.
- **Folders of a library:** *Libraries → library → Watch folders* (administrators add them – they are paths on the server). They store into their library only; a folder inside another watch folder belongs to the inner one.
- **Stacks:** *Stack without separator sheets* (main folder and folders of a library) treats every file with several pages as a stack that waits in the inbox to be split, see [Web upload](#web-upload). Letters of several pages scanned one by one wait there too, so give stacks a folder of their own.
- **Guard:** the data directory, the file storage, the program and system directories – and folders containing them – are refused: a watch folder imports and removes every file in it.
- **Problems** (folder missing, files that cannot be read, a folder that is not writable) are shown in red with the folder.

### Docker

The folder must be mounted into the container. The `docker-compose.yml` of the repository mounts `PAPERLESS_AI_SCANS_DIR` (default `./scans`) as `/scans`:

```yaml
    volumes:
      - paperless-ai_data:/app/data
      - /srv/scans:/scans
```

Watch folders then point at `/scans` or below (`/scans/family`). One mount can hold many folders (one per library). Paperless-AI runs without the right to override file permissions (`cap_drop: ALL`): files need to be readable and the folder writable for it – files of another user (SFTP, SMB) are fine as long as they are readable; if not, `chmod -R a+rwX /srv/scans`.

**Coolify** (and similar tools that deploy the compose file from the repository) fill in the default of `PAPERLESS_AI_SCANS_DIR` themselves: the folder is `/data/coolify/applications/<app id>/scans`. Use it, or replace it with a link to your folder and restart the container:

```bash
cd /data/coolify/applications/<app id> && rmdir scans && ln -s /srv/scans scans
```

## E-mail (IMAP)

*Libraries → library → E-mail* (administrators set accounts up): server, port, security, user name and password (stored encrypted), *Test connection*, then the folders (e.g. `INBOX`).

- **Sign-in:** a password (stored encrypted) – or **Microsoft** (Outlook.com, Hotmail, Microsoft 365) or **Google** (Gmail, Google Workspace). Outlook.com and Microsoft 365 take no passwords over IMAP any more; Gmail only app passwords. With Microsoft or Google you click *Sign in with …*, sign in at the provider and come back: the mailbox is the account you signed in with, Paperless-AI keeps no password, only an encrypted refresh token, and renews the access token itself. This needs an app registered once for the instance – see [below](#e-mail-sign-in-with-microsoft-or-google). If the sign-in ends (password changed, access revoked, an unused refresh token expired), the account shows it: *Connect again*.

- **What is stored:** attachments that are documents – PDFs, images, text files, attached e-mails and, with the [Office converter](built-in-archive.md#office-documents), Office documents (without it they are left out). Logos, icons and pictures embedded in the text are left out (decided by their size); photos sent from a phone stay.
- **The e-mail itself:** a rule can also store the message as a document (`.eml`, title = subject, date = the day it was sent): *the attachments – or the e-mail when it has none* (e.g. bank statements sent as text) or *the attachments and the e-mail itself*. With the Office converter the e-mail is kept as a PDF as well.
- **Afterwards:** *Mark as read*, *Leave untouched (keep unread)*, *Move to a folder* or *Delete*. *Leave untouched* opens the folders read-only (IMAP `EXAMINE`): messages stay unread where they are and your mail app still announces them; Paperless-AI remembers the last message it read, so none is imported twice. Only the processed message is ever changed, and only when all its attachments were stored (with a file name filter in the rule: all the attachments it takes; the others stay out, also when *Delete* removes the message, as in Paperless-ngx): an attachment that failed is tried again with the next check, up to 20 times, while the other messages go on (then the administrators are told); a refused one (too large) leaves the message untouched and the account shows why. On servers without UIDPLUS a deletion only flags the message, a move falls back to marking it read.
- **Label or keyword:** added to each processed message, besides what *Afterwards* does: a label in Gmail, an IMAP keyword on other servers, as Paperless-ngx's "tag" action. With *Leave untouched* the message stays unread and only gets the label; the folder is then opened writable (IMAP `SELECT`), which clears the *Recent* mark of its new messages, so some mail apps no longer announce them. A keyword takes letters, digits and a few signs, no spaces or umlauts, and some servers take none of their own: the account then says so and does the rest. A system flag such as `\Seen` or `\Deleted` is refused.
- **Only e-mails that arrive from now on:** the first check skips the messages already in the folders. Without it, all of them are imported – read or not – and then marked, moved or deleted. Use *Mark as read* while trying it out.
- **An account added anew** (also after its library was deleted) reads its mailbox from the start, like a new one: every account gets an id of its own, never one of a deleted account, so messages imported by the old account are not taken as stored. A library deleted while its mail check runs gets no more documents; the message stays in the mailbox.
- **Rules** (the first match applies; empty sender and subject match every message): sender / subject contains → tags, *store only* (no analysis), *ignore*, **into another library** – one mailbox for several libraries – which attachments by file name (`*.pdf`; none: all) and whether the e-mail itself is stored. One account per mailbox.
- Checked every 5 minutes (*Settings → Archive & connection*, `PAPERLESS_AI_MAIL_POLL`) or with *Check now*.

### E-mail sign-in with Microsoft or Google

Once per instance, an administrator registers Paperless-AI as an app at the provider and enters it under *Settings → Archive & connection → E-mail sign-in* (or the environment variables below). The card shows the **redirect URI** to register: `https://<your address>/api/intake/mail/oauth/callback`. Behind a reverse proxy set the public address (*Settings → Sign-in → Public address of Paperless-AI*, `PAPERLESS_AI_URL`), so it is the address your browser uses. Google accepts only `https://` addresses (or `http://localhost`); Microsoft also `http://localhost`.

**Microsoft** (Outlook.com, Microsoft 365):

1. [Microsoft Entra admin center](https://entra.microsoft.com) → *App registrations* → *New registration*. Supported account types: *Accounts in any organizational directory and personal Microsoft accounts* (or only your directory). Redirect URI: platform *Web*, the address from the card.
2. *Certificates & secrets* → *New client secret* – copy the **value**.
3. *API permissions* → *Add a permission* → *APIs my organization uses* → **Office 365 Exchange Online** → *Delegated* → `IMAP.AccessAsUser.All`. From Microsoft Graph: `offline_access`, `openid`, `email` (usually there already). In a company directory an administrator may have to *Grant admin consent*.
4. Enter the *Application (client) ID*, the secret and the tenant: `common` (any account), `consumers` (only Outlook.com / Hotmail), `organizations` or your *Directory (tenant) ID*.

In Microsoft 365, IMAP has to be allowed for the mailbox (*Exchange admin center → Mailboxes → Manage email apps → IMAP*).

**Google** (Gmail, Google Workspace):

1. [Google Cloud console](https://console.cloud.google.com) → a project → *APIs & Services* → *OAuth consent screen*: user type *External* (or *Internal* in Workspace), add the scope `https://mail.google.com/`. While the app is *in testing*, add the Gmail addresses as test users – the refresh tokens of apps in testing end after 7 days, so publish the app (*In production*; for your own use Google shows an "unverified app" notice you can accept) to keep the sign-in.
2. *Credentials* → *Create credentials* → *OAuth client ID* → *Web application*, authorized redirect URI: the address from the card.
3. Enter the client ID and secret.

| Variable | Meaning |
| --- | --- |
| `PAPERLESS_AI_MAIL_OAUTH_MICROSOFT_CLIENT_ID`, `_CLIENT_SECRET`, `_TENANT` | the app at Microsoft (tenant default `common`) |
| `PAPERLESS_AI_MAIL_OAUTH_GOOGLE_CLIENT_ID`, `_CLIENT_SECRET` | the app at Google |

## Barcodes

*Settings → Archive & connection → Barcodes* (off by default) reads barcodes on scanned PDFs and photos, whatever way they come in (upload, watch folders, e-mail, WebDAV, the apps). Code 128, 39, 93, EAN, ITF, Codabar, QR codes, Data Matrix, PDF417 and Aztec are read. It works like Paperless-ngx: the same sheets and labels keep working after moving over:

- **Separator pages:** scan a whole stack at once and put a sheet with the barcode `PATCHT` (another text can be set) between two documents – each sheet starts the next document. The sheets are removed, or kept as the first page of the next document. Print sheets with a generator for Code 128 or QR codes, or use the patch code sheets of Paperless-ngx.
- **Archive serial numbers:** a label `ASN00042` (prefix adjustable) sets the archive serial number 42. With splitting on, a page with an ASN label also starts a new document – stick a label on the first page of each document and scan the stack without separator sheets. An ASN that another document of the library has already is not used; a note on the document says so.
- **Tags:** a barcode `TAG:Invoice` adds the tag *Invoice* (prefix adjustable). Barcodes on a separator sheet belong to the document after it.
- The pages are read in the background (about 240 dpi); *Pages to read* limits it to the first pages when the codes are always there. The same scanned file again is recognised as a duplicate as a whole. Versions, split or merged documents and imports from Paperless-ngx are never split.

The answer of an upload lists every document made of a file (`documentIds`).

| Variable | Meaning |
| --- | --- |
| `PAPERLESS_AI_BARCODE_SPLIT` (or `PAPERLESS_CONSUMER_ENABLE_BARCODES`) | split at separator pages |
| `PAPERLESS_AI_BARCODE_SEPARATOR` (or `PAPERLESS_CONSUMER_BARCODE_STRING`) | text of the separator barcode (default `PATCHT`) |
| `PAPERLESS_CONSUMER_BARCODE_RETAIN_SPLIT_PAGES` | keep the separator pages |
| `PAPERLESS_AI_BARCODE_ASN` (or `PAPERLESS_CONSUMER_ENABLE_ASN_BARCODE`), `PAPERLESS_CONSUMER_ASN_BARCODE_PREFIX` | ASN barcodes and their prefix (default `ASN`) |
| `PAPERLESS_AI_BARCODE_TAGS` (or `PAPERLESS_CONSUMER_ENABLE_TAG_BARCODE`) | TAG barcodes (prefix `TAG:`) |
| `PAPERLESS_CONSUMER_BARCODE_MAX_PAGES` | pages to read (default `0`: all) |

## Phone

- **Android:** open Paperless-AI in Chrome, sign in, menu → *Install app* (needs HTTPS). Share a PDF or photo → *Paperless-AI*: it goes to your default library.
- **Any phone:** *Inbox* offers the camera; on the iPhone add the page to the home screen (Safari → Share → *Add to Home Screen*).

### iOS shortcut

1. *Shortcuts* → **+**; in the details (ⓘ) turn on *Show in Share Sheet* (input: files, PDFs, images).
2. Action **Get Contents of URL**: URL `https://paperless-ai.example.com/api/documents/upload`, method **POST**, header `x-api-key` = your key, request body **Form** with a field of type **File**, key `file`, value *Shortcut Input*. Optionally a text field `library` with the name of a library.
3. Share a PDF → your shortcut. The key is stored in the shortcut in plain text – give it the upload permission only.
