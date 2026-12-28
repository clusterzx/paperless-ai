/** German texts of the backups (Settings → Backup) and of restoring one in the setup. */
const de: Record<string, string> = {
  Backup: 'Backup',
  Backups: 'Backups',
  'Back up now': 'Jetzt sichern',
  'Backup started': 'Backup gestartet',
  'The last backup failed ({date})': 'Das letzte Backup ist fehlgeschlagen ({date})',
  'Backup running: {done} of {total} files': 'Backup läuft: {done} von {total} Dateien',
  'Backup running…': 'Backup läuft …',
  'Last backup': 'Letztes Backup',
  '{date}: {documents} documents, {size}': '{date}: {documents} Dokumente, {size}',
  'none yet': 'noch keins',
  '{n} file(s) of the archive are damaged or missing': '{n} Datei(en) des Archivs sind beschädigt oder fehlen',
  'The last backup holds everything else. Upload the original files again, or take them from an older backup. The last backup without damaged files is kept until then.':
    'Das letzte Backup enthält alles andere. Lade die Originaldateien erneut hoch oder hole sie aus einem älteren Backup. Bis dahin bleibt das letzte Backup ohne beschädigte Dateien erhalten.',
  '{n} file(s) are damaged or missing in this backup': '{n} Datei(en) sind in diesem Backup beschädigt oder fehlen',
  'Everything else is restored. Upload the original files of these documents again, or take them from another backup:':
    'Alles andere wird wiederhergestellt. Lade die Originaldateien dieser Dokumente erneut hoch oder hole sie aus einem anderen Backup:',
  'Done.': 'Fertig.',
  'On to the sign-in': 'Weiter zur Anmeldung',
  'Next backup': 'Nächstes Backup',
  'not scheduled': 'nicht geplant',
  'Backup files': 'Backup-Dateien',
  encrypted: 'verschlüsselt',
  'Schedule and storage': 'Zeitplan und Ablage',
  'Back up on a schedule': 'Nach Zeitplan sichern',
  'A backup missed while Paperless-AI was off is made after the start.':
    'Eine verpasste Sicherung, weil Paperless-AI aus war, wird nach dem Start nachgeholt.',
  'How often': 'Wie oft',
  Daily: 'Täglich',
  Weekly: 'Wöchentlich',
  Day: 'Tag',
  Time: 'Uhrzeit',
  'Server time.': 'Uhrzeit des Servers.',
  Sunday: 'Sonntag',
  Monday: 'Montag',
  Tuesday: 'Dienstag',
  Wednesday: 'Mittwoch',
  Thursday: 'Donnerstag',
  Friday: 'Freitag',
  Saturday: 'Samstag',
  'Best a folder mounted outside the data folder, e.g. /backups.':
    'Am besten ein Ordner, der außerhalb des Datenordners eingebunden ist, z. B. /backups.',
  'Backups kept': 'Aufbewahrte Backups',
  'Encrypts the backups. Without it, a backup cannot be restored.':
    'Verschlüsselt die Backups. Ohne das Passwort lässt sich ein Backup nicht wiederherstellen.',
  'Without a password, anyone who has a backup file can read your documents and the keys of this instance.':
    'Ohne Passwort kann jeder, der eine Backup-Datei hat, deine Dokumente und die Schlüssel dieser Instanz lesen.',
  'Include the search index': 'Suchindex mitsichern',
  'Saves embedding the archive again after a restore.': 'Erspart das erneute Einbetten des Archivs nach einer Wiederherstellung.',
  'Webhook when a backup fails (optional)': 'Webhook bei fehlgeschlagenem Backup (optional)',
  'Called with a JSON POST. Administrators are also notified in the app and by e-mail.':
    'Wird mit einem JSON-POST aufgerufen. Administratoren werden außerdem in der App und per E-Mail benachrichtigt.',
  'Restoring: in the setup of a fresh installation, from this folder.':
    'Wiederherstellen: in der Einrichtung einer frischen Installation, aus diesem Ordner.',

  // Restoring in the setup
  'Restore from a backup instead': 'Stattdessen aus einem Backup wiederherstellen',
  'Restore from a backup': 'Aus einem Backup wiederherstellen',
  'Brings back a whole instance: users, settings, documents and files.':
    'Holt eine ganze Instanz zurück: Benutzer, Einstellungen, Dokumente und Dateien.',
  'Backups in the backup folder': 'Backups im Backup-Ordner',
  'Backups in {folder}': 'Backups in {folder}',
  'No backups in this folder.': 'Keine Backups in diesem Ordner.',
  'Or upload a backup file': 'Oder eine Backup-Datei hochladen',
  'Up to {size}; larger ones go into the backup folder.': 'Bis {size}; größere gehören in den Backup-Ordner.',
  'Password of the backup': 'Passwort des Backups',
  'Set up anew instead': 'Stattdessen neu einrichten',
  'Backup checked': 'Backup geprüft',
  'Backup of {date}': 'Backup vom {date}',
  '{documents} documents and {files} files, Paperless-AI {version}.': '{documents} Dokumente und {files} Dateien, Paperless-AI {version}.',
  'Set these environment variables again': 'Diese Umgebungsvariablen wieder setzen',
  'On the old instance these settings came from environment variables; they are not in the backup:':
    'Auf der alten Instanz kamen diese Einstellungen aus Umgebungsvariablen; im Backup sind sie nicht enthalten:',
  'Paperless-AI restarts and puts the backup in place…': 'Paperless-AI startet neu und spielt das Backup ein …',
  'Done. On to the sign-in…': 'Fertig. Weiter zur Anmeldung …',
  'Restart Paperless-AI (e.g. docker restart paperless-ai) to put the backup in place.':
    'Starte Paperless-AI neu (z. B. docker restart paperless-ai), um das Backup einzuspielen.',
  'Download {name}': '{name} herunterladen',
  newest: 'neuestes',
  'last without damaged files': 'letztes ohne beschädigte Dateien',
  'newer than the restored one': 'neuer als das eingespielte',
  daily: 'täglich',
  weekly: 'wöchentlich',
  monthly: 'monatlich',
  yearly: 'jährlich',
  'deleted after the next backup': 'wird beim nächsten Backup gelöscht',
  '{n} backup, together {size}': '{n} Backup, zusammen {size}',
  '{n} backups, together {size}': '{n} Backups, zusammen {size}',
  Monthly: 'Monatlich',
  Yearly: 'Jährlich',
  'The newest backup of each of the last days, weeks, months and years that have one; 0: none. One file counts for several periods, the newest backup always stays.':
    'Das neueste Backup aus jedem der letzten Tage, Wochen, Monate und Jahre, in denen es eins gibt; 0: keins. Eine Datei zählt für mehrere Zeiträume, das neueste Backup bleibt immer.',
  'At most {n} files, about {size} with the size of the last backup.': 'Höchstens {n} Dateien, etwa {size} bei der Größe des letzten Backups.',
  'This is a path on your computer: the server only sees the folders mounted into its container, e.g. /backups.':
    'Das ist ein Pfad auf deinem Computer: Der Server sieht nur die Ordner, die in seinen Container eingebunden sind, z. B. /backups.',
  'The backup folder is not mounted': 'Der Backup-Ordner ist nicht eingebunden',
  'The backups are on the volume of the data': 'Die Backups liegen auf dem Volume der Daten',
  'It lies inside the container: the backups are lost when the container is recreated, e.g. by an update.':
    'Er liegt im Container: Die Backups gehen verloren, wenn der Container neu erstellt wird, z. B. bei einem Update.',
  'When that volume or disk is lost, the backups are lost with it.':
    'Geht dieses Volume oder diese Festplatte verloren, sind auch die Backups weg.',
  'Mount a folder of the host as /backups and set the folder below to /backups, or download the backups now and then.':
    'Binde einen Ordner des Hosts als /backups ein und stelle unten den Ordner auf /backups, oder lade die Backups ab und zu herunter.',
  'In docker-compose.yml, under volumes of paperless-ai:': 'In der docker-compose.yml unter volumes von paperless-ai:',
  'With docker run: -v /srv/backups/paperless-ai:/backups': 'Mit docker run: -v /srv/backups/paperless-ai:/backups',
};

export default de;
