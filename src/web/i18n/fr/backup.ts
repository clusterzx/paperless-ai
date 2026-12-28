/** French texts of the backups (Settings → Backup) and of restoring one in the setup. */
const fr: Record<string, string> = {
  Backup: 'Sauvegarde',
  Backups: 'Sauvegardes',
  'Back up now': 'Sauvegarder maintenant',
  'Backup started': 'Sauvegarde démarrée',
  'The last backup failed ({date})': 'La dernière sauvegarde a échoué ({date})',
  'Backup running: {done} of {total} files': 'Sauvegarde en cours : {done} fichiers sur {total}',
  'Backup running…': 'Sauvegarde en cours…',
  'Last backup': 'Dernière sauvegarde',
  '{date}: {documents} documents, {size}': '{date} : {documents} documents, {size}',
  'none yet': 'aucune pour l’instant',
  '{n} file(s) of the archive are damaged or missing': '{n} fichier(s) de l’archive endommagé(s) ou manquant(s)',
  'The last backup holds everything else. Upload the original files again, or take them from an older backup. The last backup without damaged files is kept until then.':
    'La dernière sauvegarde contient tout le reste. Envoyez à nouveau les fichiers d’origine ou reprenez-les dans une sauvegarde plus ancienne. D’ici là, la dernière sauvegarde sans fichier endommagé est gardée.',
  '{n} file(s) are damaged or missing in this backup': '{n} fichier(s) endommagé(s) ou manquant(s) dans cette sauvegarde',
  'Everything else is restored. Upload the original files of these documents again, or take them from another backup:':
    'Tout le reste est restauré. Envoyez à nouveau les fichiers d’origine de ces documents ou reprenez-les dans une autre sauvegarde :',
  'Done.': 'Terminé.',
  'On to the sign-in': 'Aller à la connexion',
  'Next backup': 'Prochaine sauvegarde',
  'not scheduled': 'non planifiée',
  'Backup files': 'Fichiers de sauvegarde',
  encrypted: 'chiffrée',
  'Schedule and storage': 'Planification et emplacement',
  'Back up on a schedule': 'Sauvegarder à intervalles réguliers',
  'A backup missed while Paperless-AI was off is made after the start.':
    'Une sauvegarde manquée parce que Paperless-AI était arrêté est faite après le démarrage.',
  'How often': 'Fréquence',
  Daily: 'Quotidienne',
  Weekly: 'Hebdomadaire',
  Day: 'Jour',
  Time: 'Heure',
  'Server time.': 'Heure du serveur.',
  Sunday: 'Dimanche',
  Monday: 'Lundi',
  Tuesday: 'Mardi',
  Wednesday: 'Mercredi',
  Thursday: 'Jeudi',
  Friday: 'Vendredi',
  Saturday: 'Samedi',
  'Best a folder mounted outside the data folder, e.g. /backups.':
    'De préférence un dossier monté en dehors du dossier de données, par ex. /backups.',
  'Backups kept': 'Sauvegardes gardées',
  'Encrypts the backups. Without it, a backup cannot be restored.':
    'Chiffre les sauvegardes. Sans lui, une sauvegarde ne peut pas être restaurée.',
  'Without a password, anyone who has a backup file can read your documents and the keys of this instance.':
    'Sans mot de passe, toute personne qui a un fichier de sauvegarde peut lire vos documents et les clés de cette instance.',
  'Include the search index': 'Inclure l’index de recherche',
  'Saves embedding the archive again after a restore.': 'Évite de refaire l’embedding de l’archive après une restauration.',
  'Webhook when a backup fails (optional)': 'Webhook en cas d’échec d’une sauvegarde (facultatif)',
  'Called with a JSON POST. Administrators are also notified in the app and by e-mail.':
    'Appelé par un POST JSON. Les administrateurs sont aussi notifiés dans l’application et par e-mail.',
  'Restoring: in the setup of a fresh installation, from this folder.':
    'Restauration : pendant l’installation d’une nouvelle instance, depuis ce dossier.',

  // Restoring in the setup
  'Restore from a backup instead': 'Restaurer plutôt une sauvegarde',
  'Restore from a backup': 'Restaurer une sauvegarde',
  'Brings back a whole instance: users, settings, documents and files.':
    'Rétablit une instance complète : utilisateurs, paramètres, documents et fichiers.',
  'Backups in the backup folder': 'Sauvegardes du dossier de sauvegarde',
  'Backups in {folder}': 'Sauvegardes dans {folder}',
  'No backups in this folder.': 'Aucune sauvegarde dans ce dossier.',
  'Or upload a backup file': 'Ou téléverser un fichier de sauvegarde',
  'Up to {size}; larger ones go into the backup folder.':
    'Jusqu’à {size} ; les plus gros se déposent dans le dossier de sauvegarde.',
  'Password of the backup': 'Mot de passe de la sauvegarde',
  'Set up anew instead': 'Faire plutôt une nouvelle installation',
  'Backup checked': 'Sauvegarde vérifiée',
  'Backup of {date}': 'Sauvegarde du {date}',
  '{documents} documents and {files} files, Paperless-AI {version}.':
    '{documents} documents et {files} fichiers, Paperless-AI {version}.',
  'Set these environment variables again': 'Définissez à nouveau ces variables d’environnement',
  'On the old instance these settings came from environment variables; they are not in the backup:':
    'Sur l’ancienne instance, ces paramètres venaient de variables d’environnement ; ils ne sont pas dans la sauvegarde :',
  'Paperless-AI restarts and puts the backup in place…': 'Paperless-AI redémarre et met la sauvegarde en place…',
  'Done. On to the sign-in…': 'Terminé. Passons à la connexion…',
  'Restart Paperless-AI (e.g. docker restart paperless-ai) to put the backup in place.':
    'Redémarrez Paperless-AI (par ex. docker restart paperless-ai) pour mettre la sauvegarde en place.',
  'Download {name}': 'Télécharger {name}',
  newest: 'la plus récente',
  'last without damaged files': 'la dernière sans fichier endommagé',
  'newer than the restored one': 'plus récente que celle restaurée',
  daily: 'quotidienne',
  weekly: 'hebdomadaire',
  monthly: 'mensuelle',
  yearly: 'annuelle',
  'deleted after the next backup': 'supprimée après la prochaine sauvegarde',
  '{n} backup, together {size}': '{n} sauvegarde, {size} au total',
  '{n} backups, together {size}': '{n} sauvegardes, {size} au total',
  Monthly: 'Mensuelle',
  Yearly: 'Annuelle',
  'The newest backup of each of the last days, weeks, months and years that have one; 0: none. One file counts for several periods, the newest backup always stays.':
    'La sauvegarde la plus récente de chacun des derniers jours, semaines, mois et années qui en ont une ; 0 : aucune. Un même fichier compte pour plusieurs périodes, la sauvegarde la plus récente reste toujours.',
  'At most {n} files, about {size} with the size of the last backup.':
    '{n} fichiers au maximum, environ {size} avec la taille de la dernière sauvegarde.',
  'This is a path on your computer: the server only sees the folders mounted into its container, e.g. /backups.':
    'C’est un chemin de votre ordinateur : le serveur ne voit que les dossiers montés dans son conteneur, par ex. /backups.',
  'The backup folder is not mounted': 'Le dossier de sauvegarde n’est pas monté',
  'The backups are on the volume of the data': 'Les sauvegardes sont sur le volume des données',
  'It lies inside the container: the backups are lost when the container is recreated, e.g. by an update.':
    'Il se trouve dans le conteneur : les sauvegardes sont perdues quand le conteneur est recréé, par ex. lors d’une mise à jour.',
  'When that volume or disk is lost, the backups are lost with it.':
    'Si ce volume ou ce disque est perdu, les sauvegardes le sont aussi.',
  'Mount a folder of the host as /backups and set the folder below to /backups, or download the backups now and then.':
    'Montez un dossier de l’hôte sur /backups et indiquez /backups comme dossier ci-dessous, ou téléchargez les sauvegardes de temps en temps.',
  'In docker-compose.yml, under volumes of paperless-ai:': 'Dans docker-compose.yml, sous volumes de paperless-ai :',
  'With docker run: -v /srv/backups/paperless-ai:/backups': 'Avec docker run : -v /srv/backups/paperless-ai:/backups',
};

export default fr;
