# API

← [Documentation](README.md)

The REST API is documented at `/api-docs` (OpenAPI) of your instance.

**Authentication:** a personal API key (*Settings → API keys*, with the permissions it needs) in the header `x-api-key`, as `Authorization: Bearer …`, or – for apps made for Paperless-ngx – as `Authorization: Token …`. WebDAV clients send it as the password of HTTP Basic authentication; Paperless-ngx sends the key of its remote OCR engine to the [OCR API server](ocr.md#ocr-api-server) as `Ocp-Apim-Subscription-Key`. The global key of earlier versions (*Settings → API & webhooks*) keeps working with administrator rights.

**Sign-in for apps:** native apps don't need a key copied by hand. `POST /api/auth/token` with `{ "username", "password", "deviceName": "Pixel 9" }` returns `{ "token": "pai_…", "keyId", "scopes", "user" }` – a personal API key named *App: Pixel 9*, shown only this once. The app keeps it (Keychain / Keystore) and sends it as `Authorization: Bearer …`; the user sees and revokes it under *Settings → API keys*.

- **Two-factor authentication:** send `code` along (code of the authenticator app or a recovery code), or take the answer `{ "twoFactor": true, "ticket": "…" }` and send `{ "ticket", "code", "deviceName" }`.
- **Permissions:** read, write, delete, metadata, upload and chat by default; `"scopes": [...]` asks for fewer. Never administration, MCP, webhooks or the OCR API – an app key of an administrator does not administer either.
- **Sign-out:** `DELETE /api/auth/token` with the key revokes it (any key may do this, whatever its permissions).
- **Display name and role:** `GET /api/session` with the key.
- **Single sign-on:** the app opens `/api/auth/oidc/login?app=1&redirect_uri=…&code_challenge=…&code_challenge_method=S256&state=…&device_name=…` in the system browser and gets a one-time code back at its address, after the user confirmed in the browser; `POST /api/auth/token` with `{ "code", "codeVerifier", "deviceName" }` returns the key as above. Only for addresses an administrator allowed, see [Single sign-on](single-sign-on.md#apps); `login.appSso` of `GET /api/session` says whether the instance offers it.
- The password sign-in is refused when signing in with a password is switched off (`403`, `password_login_disabled`): then use single sign-on, or create a key under *Settings → API keys*.

**Permissions of a key:** read, change, delete documents, manage labels, upload, ask & chat, MCP, webhook, OCR API, administration – plus libraries, expiry and requests per minute (`429` with `Retry-After` above it). The table is in [AI agents (MCP)](mcp.md#permissions-of-api-keys).

**MCP server:** `/mcp` for AI agents – see [AI agents (MCP)](mcp.md).

**Kept from 3.x:** the endpoints used by the Paperless-AI browser extension and by scripts written for 3.x (`/chat/init/:id`, `/chat/message`, `/api/scan/now`, `/api/webhook/document`, `/api/rag/ask`, …).

**Uploads:** `POST /api/documents/upload` and the Paperless-ngx compatible `POST /api/documents/post_document/` – see [Getting documents in](intake.md).

**Paperless-ngx compatible API:** `/ngx/api/…` (built-in archive) – for the apps and scripts made for Paperless-ngx, see [Mobile apps](mobile-apps.md).

**Several documents at once:** `POST /api/documents/bulk` with `ids` (or `filter`, the filters of the list) and `action`: `edit`, `delete`, `analyze`, `ocr` or `restore`. `edit` takes `addTags`, `removeTags`, `correspondent`, `documentType`, `customField`, `libraryId` and, in the built-in archive, `storagePath`: the id of a storage path of the documents' library (`GET /api/storage-paths`), `null` for none. In companion mode `storagePath` is refused, because storage paths are set in Paperless-ngx. The answer is `{ "ok": 2, "failed": [{ "id": 7, "error": "…" }], "ref": "bulk:…" }`: a document that cannot be changed (for example with a storage path of another library) is listed in `failed`, the others are changed. In the built-in archive every change is in the change log of its document with that `ref` and can be undone there (`GET /api/documents/:id/activity`, `POST /api/documents/:id/events/:eventId/undo`).

**Starting a workflow from outside:** a workflow with the trigger *An incoming webhook* has its own address, `POST` (or `GET`) `/api/hooks/workflows/<token>` - no API key, the token in the address is the secret. Name documents with `documentId` or `documentIds` in a JSON body or the query; the body is available to the workflow as `{{trigger.body…}}`. The answer is `202 { "queued": 1, "runs": [17], "skipped": [] }`. Details: [docs/standalone/workflows.md](../standalone/workflows.md) §7.7.

## Sync clients

For clients that mirror the archive (one-way sync, backups) or check before an upload whether a file is already there:

- **Checksums:** `GET /api/documents` and `GET /api/documents/:id` include `original_sha256`, `archive_sha256` (archived PDF of Office documents and e-mails) and `sha256` – the file `GET /api/documents/:id/file` sends. `GET /api/documents/:id/versions` has the `sha256` of every version (built-in archive).
  - With Paperless-ngx 3.0 or newer, `original_sha256` comes from Paperless-ngx's own checksum (of the newest version). The list has only that one, plus `sha256` for documents without an archived PDF and without newer versions. `GET /api/documents/:id` also has `archive_sha256` and `sha256`, from the metadata of the newest version. Paperless-ngx 2.x uses MD5, so all three fields are `null` there.
- **Already in the archive?** `POST /api/documents/lookup` with `{ "sha256": ["<hex>", …] }` (at most 1,000) returns `{ "<sha256>": <document id> | null }`, with the keys in lowercase. It matches the original file of a document the key can read. `GET /api/documents?sha256=<hex>` filters the list in the same way. In companion mode both are passed on to Paperless-ngx's `checksum` filter, which needs Paperless-ngx 3.0 or newer: older versions answer `409`. That filter sends one request per checksum to Paperless-ngx. It matches the file a document was first uploaded with, not the file of a newer version, and it sees every document the Paperless-ngx API token can read. Paperless-ngx 3.x does not reject duplicates by default (only with `PAPERLESS_CONSUMER_DELETE_DUPLICATES=true`), so check before uploading.
- **File:** `GET /api/documents/:id/file` sends `ETag: "<sha256>"` and `Repr-Digest`. With `If-None-Match` an unchanged file is answered with `304 Not Modified` (built-in archive: without reading the file).
- **Changes:** `GET /api/documents?modifiedFrom=2026-11-27T10:00:00Z` – documents whose metadata, text or file changed since then (also a date: `2026-11-27`). `modified` changes with every edit; compare `sha256` to see whether the file changed.
- **Deletions:** `GET /api/documents/ids` returns the ids of all documents the key can read (`{ "ids": [1, 2, …] }`, ascending, with the same filters as the list). A document the client has that is missing there was deleted, or the key can no longer read it.

- **Several files at once:** `GET /api/documents/download?ids=1,2,3` – or with the filters of the list instead of `ids` – streams one ZIP file (at most 1,000 documents; `original=true` for the uploaded files). Documents that cannot be read are named in `_errors.txt`.

A sync run: fetch the ids, then the documents changed since the last run (`modifiedFrom`, paged with `cursor`), download those whose `sha256` differs, remove local documents that are no longer in the ids.

## Profile

*Settings → Account → Profile*: every user sets their own picture, display name and e-mail address there (administrators also in *Settings → Users & groups*). The display name is shown instead of the user name in the greeting, the account menu, notes and lists.

- `PATCH /api/account/profile` with `displayName` and/or `email` (an empty value or `null` removes it) - only in the signed-in browser, not with an API key.

### Profile pictures

- `GET /api/users/:id/avatar` – the picture of an account (256×256 WebP; `404` without one), for everyone signed in and keys with `read`. `GET /api/account/avatar` – the own one. Both answer `If-None-Match` with `304`.
- `PUT /api/account/avatar` – set the own picture: PNG, JPEG or WebP up to 2 MB, as the multipart field `file` or as the body with its content type (keys need `write`). `DELETE /api/account/avatar` removes it.
- Administrators set and remove the picture of any account in the signed-in browser: `PUT` / `DELETE /api/users/:id/avatar`.
- `avatarUrl` in `GET /api/session`, `GET /api/account` and `GET /api/users` (null without a picture) – the address carries the version of the picture.
- Every picture is decoded and saved again as a 256×256 WebP: EXIF data (GPS position, camera) and anything else in the file are not kept; SVG is not taken. Pictures from other sites (Gravatar, the picture of the single sign-on provider) are never loaded.
