/** Notes of Paperless-ngx documents (migration, and data/migration/notes.json of earlier migrations). */
/** Notes as Paperless-ngx sends them ({ note, created, user: id | { username } }). */
export function ngxNotes(notes: unknown[], usernameOf: (id: number) => string | null): { text: string; created: number; username: string | null }[] {
  return notes.flatMap((raw) => {
    const n = raw as { note?: unknown; created?: unknown; user?: unknown };
    if (typeof n.note !== 'string' || !n.note.trim()) return [];
    const created = typeof n.created === 'string' && Number.isFinite(Date.parse(n.created)) ? Date.parse(n.created) : Date.now();
    const user = n.user;
    const username = typeof user === 'number' ? usernameOf(user) : user && typeof user === 'object' && typeof (user as { username?: unknown }).username === 'string' ? (user as { username: string }).username : null;
    return [{ text: n.note, created, username }];
  });
}
