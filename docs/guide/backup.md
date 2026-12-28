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

- **Back up now** makes a backup at once; the card shows the last one, the next one and the files in the folder. Each file has a download button, e.g. to keep a backup on your computer before an update, also without a mounted folder. Downloading needs a signed-in administrator (no API key) and is noted in the audit log.
- **Back up on a schedule:** daily or weekly at a time (server time, `TZ`). If Paperless-AI was off at that time, e.g. on a computer that is not always on, one backup is made 5 minutes after the next start, however many were missed; the schedule goes on as usual. A backup made by hand in between counts. It is tried once per start, and a failure is reported like any other.
- **Folder:** default `data/backups/archive` inside the data volume. Better a folder on another disk or a mounted share, so a backup survives the loss of the data volume:

  ```yaml
  services:
    paperless-ai:
      volumes:
        - paperless-ai_data:/app/data
        - /srv/backups/paperless-ai:/backups
  ```

  and set the folder to `/backups` (or `BACKUP_DIR=/backups`, which also lets a fresh installation find the backups there). On **Docker Desktop for Windows** the left side is a folder of your computer, written with forward slashes, e.g. `- C:/Users/me/Backups/paperless-ai:/backups`; with `docker run` the same is `-v /srv/backups/paperless-ai:/backups`. A NAS or Nextcloud works the same way: [On a NAS or in Nextcloud](#on-a-nas-or-in-nextcloud).

  The folder is a path **inside the container**, not one of your computer: `C:\Users\…` or a OneDrive folder only works mounted like this. The backup page warns when the folder lies on the volume of the data (lost with it) or is not mounted at all (inside the container, lost when the container is recreated, e.g. by an update), and shows the line to add. It reads the mounts of the container from `/proc/self/mountinfo`.
- **Backups kept**, per period: *Daily*, *Weekly*, *Monthly* and *Yearly* keep the newest backup of each of the last days, weeks, months and years that have a backup (default 7 / 0 / 0 / 0). A period without a backup, e.g. a week the computer was off, is skipped and does not count, so an older backup stands in for it. One file counts for several periods (the newest backup of a month is also the one of its week and day), and the newest backup always stays. With daily backups, 7 / 4 / 12 / 2 keeps about two years of history in about 20 files. The others are deleted after a successful backup; several backups of one day leave the newest of that day. The list shows why each file stays (*newest*, *daily*, *weekly* …) and the total size, and the settings an estimate of the space from the size of the last backup. Only files named like a backup are ever touched.
- **Password** (optional): encrypts the backup (AES-256-GCM, key from the password with scrypt). **Without the password a backup cannot be restored**: keep it outside Paperless-AI, e.g. in a password manager. Without a password, anyone who has a backup file can read your documents and the keys of this instance.
- **Include the search index** (default off): the backup gets larger; after a restore *Ask your archive* works at once instead of embedding the archive again.
- **Webhook when a backup fails** (optional): a `POST` with `{"event": "backup.failed", "at": "…", "message": "…"}` (or `backup.damaged`, see [Damaged files](#damaged-files)), e.g. to [ntfy](https://ntfy.sh) or Home Assistant. Administrators are also told in the app and, when an [e-mail server](configuration.md) is set up, by e-mail.

On the command line (uses the settings of the backup page):

```bash
docker compose exec paperless-ai node dist/server/cli.js backup
```

### Damaged files

A backup reads every file of the built-in archive and compares it with its checksum. A file that is damaged (e.g. by a disk error) or missing does not stop the backup, but it is reported: the backup page shows how many files and which documents, administrators are told in the app and by e-mail, and the webhook gets `backup.damaged`. The backup holds everything else, and **the last backup without damaged files is kept**, beyond the numbers above, until a new one has none.

The backup also checks the integrity of its database copy (`PRAGMA quick_check`). If the database is damaged, the backup fails, administrators are told in the app, by e-mail and via the webhook (`backup.failed`), and older intact backups stay untouched. Damage in nothing but the full text index does not stop a backup or a restore: the index is built again from the documents.

When the backup folder is full or cannot be written to, the backup ends with an error that names the folder, and administrators are told in the same ways. The next scheduled backup tries again.

To repair a document, do one of these:

- **Upload its original file again.** Paperless-AI recognises it and replaces the damaged copy; no second document is made.
- **Take the file from an older backup** without a password: the files in it are named by their checksum. *Settings → Archive & connection* says when files are damaged, the log names them:

  ```bash
  tar -xf paperless-ai-backup-20261202-031500.tar files/ab/cd/abcd…
  ```

  Upload the extracted file with its extension, e.g. `.pdf`, or copy it into `library/blobs/ab/cd/` of the storage folder.

The hourly maintenance checks 50 files per run as well, and damaged ones again until they are repaired.

### On a NAS or in Nextcloud

Paperless-AI writes the backups into a folder, and any folder mounted into the container works. Mount it as `/backups` and set the folder to `/backups` (or `BACKUP_DIR=/backups`).

**NAS share (SMB/CIFS)** as a Docker volume, without changes on the host:

```yaml
services:
  paperless-ai:
    volumes:
      - paperless-ai_data:/app/data
      - nas_backups:/backups

volumes:
  paperless-ai_data:
  nas_backups:
    driver: local
    driver_opts:
      type: cifs
      device: //nas.local/backups/paperless-ai
      o: "username=backup,password=${NAS_PASSWORD},vers=3.0"
```

**NFS:** the same volume with

```yaml
    driver_opts:
      type: nfs
      device: ":/volume1/backups/paperless-ai"
      o: "addr=nas.local,rw,nfsvers=4"
```

**Nextcloud, ownCloud or another WebDAV server:** mount it on the host with [rclone](https://rclone.org/webdav/) and bind-mount that folder (as in the example above):

```bash
# once: rclone config, a remote "nextcloud" of type webdav (vendor nextcloud),
# URL https://cloud.example.com/remote.php/dav/files/<user>/ and an app password
rclone mount nextcloud:Backups/paperless-ai /srv/backups/paperless-ai --vfs-cache-mode writes --daemon
```

Or keep the default folder and copy it after each backup, e.g. with a nightly `rclone copy /path/to/data/backups/archive nextcloud:Backups/paperless-ai`. Nextcloud keeps deleted files in its trash bin, so old backups that Paperless-AI removes still count towards the quota there until the trash is emptied.

To restore on a new server, mount the same folder there: the setup lists its backups. If the old instance goes on running, give one of the two a folder of its own: both delete old backups by their own settings, and do not know which instance a file is from.

## Restoring

A backup is checked completely before anything changes: format, version, the checksum of every part and of every file, the integrity of the database, and the password. A damaged or incomplete file, a wrong password or a backup of a newer Paperless-AI version is refused. A backup of an older version is fine: its database is brought up to date at the start.

A checked backup is put in place at the next start: first its files, then the settings and the database. If the files do not fit on the disk, the restore is given up and Paperless-AI goes on as it was, with a message to the administrators. If the start is interrupted (power failure, container stopped), the next start continues where it ended.

### In the setup of a fresh installation

1. Start a new, empty instance (a new data volume).
2. On the first page of the setup choose **Restore from a backup instead**.
3. Choose a backup of the backup folder, or upload one (up to 1 GB; larger ones go into the backup folder: into `data/backups/archive` of the volume, or mount your backup folder and set `BACKUP_DIR`).
4. Enter the password of an encrypted backup and choose **Restore**.

Paperless-AI checks the backup, restarts by itself and is back with its users, settings and documents: sign in as before. Only an installation without users takes a backup this way. An instance with `PAPERLESS_AI_ADMIN_USERNAME` has its account from the first start: restore it [on the command line](#on-the-command-line).

### On the command line

Also to go back to an earlier state of an instance that is in use:

```bash
docker compose exec paperless-ai node dist/server/cli.js restore /backups/paperless-ai-backup-20261202-031500.tar.enc
docker compose restart paperless-ai
```

The password comes from `BACKUP_PASSWORD` or from a file (`--password-file /run/secrets/backup_password`). The command only checks and unpacks the backup (into `data/restore/pending`); the running server is not touched. The restored state is put in place at the next start.

### After a restore

- **Environment variables:** settings that came from environment variables on the old instance are not in the backup. The setup shows their names (the command line prints them as `environment`): set them again in `docker-compose.yml`.
- **The previous state** of the instance (database, settings, search index) is kept in `data/restore/replaced-<time>`. Delete that folder once everything works.
- **Files of the built-in archive** go into the storage folder of the restored settings (or `PAPERLESS_AI_STORAGE_DIR`). A damaged file of this instance is replaced by the one of the backup.
- **Damaged files in the backup** do not stop the restore: all other documents come back, and the setup lists the documents whose files are missing (the command line as `affected`). The damaged copies are in `data/restore/damaged-<time>`. A damaged database does stop it.
- **Files of newer documents:** after going back to an older backup, the files of documents added since then stay in the storage folder for 30 days, in `unknown/<date>`. If it was the wrong backup, stop Paperless-AI, move `paperless-ai.db` and `config.json` (and the `-wal` and `-shm` files, if there are any) from `data/restore/replaced-<time>` back to `data/` in place of the ones there, and start it: the files are taken back by themselves.
- **Newer backups in the folder:** after going back to an older backup, the backups made after it hold documents this instance does not have. They stay for 30 days, whatever the numbers under *Backups kept* say; the list shows them as *newer than the restored one*. After that they are treated like the others, so copy one you want to keep for longer.
- **Without the search index** in the backup, *Ask your archive* embeds the archive again in the background.

## Environment variables

| Variable | Setting |
| --- | --- |
| `BACKUP_ENABLED` | back up on a schedule (default off) |
| `BACKUP_SCHEDULE` (`daily`, `weekly`), `BACKUP_TIME` (`HH:MM`, default `03:00`), `BACKUP_WEEKDAY` (`0` = Sunday … `6` = Saturday) | when |
| `BACKUP_DIR` | folder of the backups (default `data/backups/archive`) |
| `BACKUP_KEEP` (or `BACKUP_KEEP_DAILY`), `BACKUP_KEEP_WEEKLY`, `BACKUP_KEEP_MONTHLY`, `BACKUP_KEEP_YEARLY` | backups kept per day, week, month and year (default `7`, `0`, `0`, `0`) |
| `BACKUP_PASSWORD` | encrypts the backups; also the password for `cli.js restore` |
| `BACKUP_INCLUDE_INDEX` | include the search index of *Ask your archive* (default off) |
| `BACKUP_WEBHOOK_URL` | called when a backup fails |
