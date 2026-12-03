# Backup and restore

← [Documentation](README.md)

Paperless-AI backs up a whole instance into one file: users, settings, documents and their files. A backup brings it back on the same server or on a new one: in the setup of a fresh installation, or on the command line.

## What a backup holds

| In the backup | Not in the backup |
| --- | --- |
| The database: documents, versions, notes, tags, correspondents, types, fields, libraries, users, groups, API keys, workflows, mail accounts, history | Environment variables (the backup lists their **names**, so you can set them again) |
| The settings as stored in *Settings* (`data/config.json`) | Models that are downloaded again when needed (embedding model, OCR models, LibreOffice) |
| **Built-in archive:** all files of the documents (originals, versions, archive PDFs) | Thumbnails and the [folder view](built-in-archive.md#folder-view): both are made again |
| Optional: the search index of *Ask your archive* (saves embedding the archive again) | Exports, watch folders and the log |

With **Paperless-ngx** the documents stay in Paperless-ngx: the backup holds the database and the settings of Paperless-AI. Back up Paperless-ngx with its own exporter.

One file per backup, named `paperless-ai-backup-<date>-<time>.tar` (or `.tar.enc` with a password). It is written next to the target as `.….part` and renamed when it is complete, so a half-written backup never looks like a good one. While a backup runs, the archive keeps every file it needs, also when someone deletes a document meanwhile.

## Making backups

*Settings → Backup* (administrators):

- **Back up now** makes a backup at once; the card shows the last one, the next one and the files in the folder.
- **Back up on a schedule:** daily or weekly at a time (server time, `TZ`).
- **Folder:** default `data/backups/archive` inside the data volume. Better a folder on another disk or a mounted share, so a backup survives the loss of the data volume:

  ```yaml
  services:
    paperless-ai:
      volumes:
        - paperless-ai_data:/app/data
        - /srv/backups/paperless-ai:/backups
  ```

  and set the folder to `/backups` (or `BACKUP_DIR=/backups`, which also lets a fresh installation find the backups there).
- **Where to:** *A folder* (above) or *WebDAV* (Nextcloud, ownCloud, a NAS …): see [Backups on WebDAV](#backups-on-webdav).
- **Backups kept:** the newest ones stay (default 7); older backup files in the folder (or the WebDAV folder) are deleted. Only files named like a backup are ever touched.
- **Password** (optional): encrypts the backup (AES-256-GCM, key from the password with scrypt). **Without the password a backup cannot be restored**: keep it outside Paperless-AI, e.g. in a password manager. Without a password, anyone who has a backup file can read your documents and the keys of this instance.
- **Include the search index** (default off): the backup gets larger; after a restore *Ask your archive* works at once instead of embedding the archive again.
- **Webhook when a backup fails** (optional): a `POST` with `{"event": "backup.failed", "at": "…", "message": "…"}`, e.g. to [ntfy](https://ntfy.sh) or Home Assistant. Administrators are also told in the app and, when an [e-mail server](configuration.md) is set up, by e-mail.

On the command line (uses the settings of the backup page):

```bash
docker compose exec paperless-ai node dist/server/cli.js backup
```

A file the database knows but the archive no longer has is noted in the backup (*… files of the archive were missing*) instead of failing it.

## Backups on WebDAV

With **Where to: WebDAV** the backups go to a WebDAV server instead of a folder, for example your Nextcloud, so that they are off this server.

- **Address of the WebDAV folder:** for Nextcloud `https://<server>/remote.php/dav/files/<user>/<folder>/` (Nextcloud shows the first part under *Files → Settings → WebDAV*). The folder is created when it is missing.
- **User name and password:** for Nextcloud use an **app password** (*Settings → Security → Devices & sessions*), not the password of the account; with two-factor sign-in it is the only one that works.
- **Test connection** lists the folder and writes and deletes a small test file.

How a backup goes there:

1. It is written into `data/backups/tmp` (so the data volume needs room for one backup for a moment).
2. It is uploaded as `.paperless-ai-backup-….uploading` and renamed when it is complete: a half upload never looks like a backup. Half uploads of crashed runs are deleted after a day.
3. The local file is deleted; the newest backups on the server stay (*Backups kept*).

When the upload fails (also after three more tries) the backup **counts as failed**: administrators are told as above, and the file is kept in the backup folder (`data/backups/archive`) so that it is not lost. Only the latest such copy is kept; it is deleted once an upload works again.

**Encrypt them:** without a password, the WebDAV server and anyone with access to it can read your documents and the keys of this instance.

**Large backups:** a backup is uploaded in one request. A proxy in front of the server may refuse that (HTTP 413): raise its limit, e.g. `client_max_body_size 0;` for nginx. Cloudflare's proxy takes at most 100 MB per request: use an address that does not go through it.

**Own certificate authority:** a server with a certificate of your own CA is trusted when the CA is given to Node:

```yaml
services:
  paperless-ai:
    environment:
      NODE_EXTRA_CA_CERTS: /certs/my-ca.pem
    volumes:
      - ./my-ca.pem:/certs/my-ca.pem:ro
```

Certificates are always checked; there is no switch to turn that off.

Switching from a folder to WebDAV leaves the backups in the folder where they are.

On the command line:

```bash
docker compose exec paperless-ai node dist/server/cli.js backups --webdav   # the backups on the server
```

## Restoring

A backup is checked completely before anything changes: format, version, the checksum of every part and of every file, and the password. A damaged or incomplete file, a wrong password or a backup of a newer Paperless-AI version is refused. A backup of an older version is fine: its database is brought up to date at the start.

### In the setup of a fresh installation

1. Start a new, empty instance (a new data volume).
2. On the first page of the setup choose **Restore from a backup instead**.
3. Choose a backup of the backup folder, or upload one (up to 1 GB; larger ones go into the backup folder: into `data/backups/archive` of the volume, or mount your backup folder and set `BACKUP_DIR`), or fetch one **from a WebDAV server**: enter the address of the folder, the user name and the password and choose *Show the backups there* (with `BACKUP_WEBDAV_URL`, `…_USERNAME` and `…_PASSWORD` set, they are shown at once; no size limit).
4. Enter the password of an encrypted backup and choose **Restore**.

Paperless-AI checks the backup, restarts by itself and is back with its users, settings and documents: sign in as before. Only an installation without users takes a backup this way.

### On the command line

Also to go back to an earlier state of an instance that is in use:

```bash
docker compose exec paperless-ai node dist/server/cli.js restore /backups/paperless-ai-backup-20261202-031500.tar.enc
docker compose restart paperless-ai
```

From the WebDAV folder of the settings (or `BACKUP_WEBDAV_*`), by the name of the backup:

```bash
docker compose exec paperless-ai node dist/server/cli.js restore paperless-ai-backup-20261202-031500.tar.enc --webdav
```

The password comes from `BACKUP_PASSWORD` or from a file (`--password-file /run/secrets/backup_password`). The command only checks and unpacks the backup (into `data/restore/pending`); the running server is not touched. The restored state is put in place at the next start.

### After a restore

- **Environment variables:** settings that came from environment variables on the old instance are not in the backup. The setup shows their names (the command line prints them as `environment`): set them again in `docker-compose.yml`.
- **The previous state** of the instance (database, settings, search index) is kept in `data/restore/replaced-<time>`. Delete that folder once everything works.
- **Files of the built-in archive** go into the storage folder of the restored settings (or `PAPERLESS_AI_STORAGE_DIR`).
- **Without the search index** in the backup, *Ask your archive* embeds the archive again in the background.

## Environment variables

| Variable | Setting |
| --- | --- |
| `BACKUP_ENABLED` | back up on a schedule (default off) |
| `BACKUP_SCHEDULE` (`daily`, `weekly`), `BACKUP_TIME` (`HH:MM`, default `03:00`), `BACKUP_WEEKDAY` (`0` = Sunday … `6` = Saturday) | when |
| `BACKUP_TARGET` (`folder`, `webdav`) | where the backups go (default `folder`) |
| `BACKUP_DIR` | folder of the backups (default `data/backups/archive`); with WebDAV: where a backup is kept when its upload fails |
| `BACKUP_WEBDAV_URL`, `BACKUP_WEBDAV_USERNAME`, `BACKUP_WEBDAV_PASSWORD` | the WebDAV folder and its login (Nextcloud: an app password) |
| `BACKUP_KEEP` | backups kept (default `7`) |
| `BACKUP_PASSWORD` | encrypts the backups; also the password for `cli.js restore` |
| `BACKUP_INCLUDE_INDEX` | include the search index of *Ask your archive* (default off) |
| `BACKUP_WEBHOOK_URL` | called when a backup fails |
