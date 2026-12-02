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
  '{n} files of the archive were missing': '{n} Dateien des Archivs fehlten',
  'Next backup': 'Nächstes Backup',
  'not scheduled': 'nicht geplant',
  'Backup files': 'Backup-Dateien',
  encrypted: 'verschlüsselt',
  'Schedule and storage': 'Zeitplan und Ablage',
  'Back up on a schedule': 'Nach Zeitplan sichern',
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
};

export default de;
