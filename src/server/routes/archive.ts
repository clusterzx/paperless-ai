/**
 * Routes of the built-in archive: libraries and their members, intake (inbox), trash, file versions,
 * the change log undo and an upload endpoint compatible with Paperless-ngx's post_document.
 */
import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { jwtVerify, SignJWT } from 'jose';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { DocumentRow } from '../../shared/api.js';
import type { Services } from '../http/app.js';
import { badRequest, HttpProblem, notFound } from '../http/helpers.js';
import { canRead, isAdmin, roleIn, userIdOf, type AccessScope } from '../access/scope.js';
import { audit } from '../access/context.js';
import { LocalBackend } from '../archive/backend.js';
import { watchFolderProblemFor } from '../archive/folder.js';
import { postDocumentHandler } from '../ngx/postDocument.js';
import { receiveUploads } from './documentOps.js';
import { ArchiveError, notSupported, type ChangeOrigin } from '../backend/types.js';
import { toRow } from '../http/documentQuery.js';
import { diffLines } from '../archive/diff.js';

import type {
  DocumentNote,
  DocumentVersionInfo,
  FolderViewPreview,
  FolderViewStatus,
  LibraryCandidates,
  LibraryInfo,
  LibraryMember,
  MailAccountInfo,
  MailOAuthInfo,
  OfficeStatus,
  StoragePathInfo,
  TextDiffLine,
  WatchFolder,
} from '../../shared/api.js';
import type { MailAccountRow } from '../archive/mail.js';
import {
  authorizeUrl,
  exchangeCode,
  OAuthError,
  oauthConfigured,
  pkce,
  PROVIDERS as OAUTH_INFO,
  type OAuthProvider,
} from '../archive/mailOAuth.js';
import { oidcService } from '../oidc.js';
import { isSecureRequest } from '../auth.js';
import { describeError } from '../util/http.js';
import { logger } from '../logger.js';

const id = z.object({ id: z.coerce.number().int().positive() });
const log = logger.child({ module: 'mail' });
/** Where the provider sends the browser back after signing in an e-mail account (registered at the provider). */
export const MAIL_OAUTH_CALLBACK = '/api/intake/mail/oauth/callback';
const MAIL_OAUTH_COOKIE = 'pai_mail_oauth';

export const archiveRoutes =
  ({ ctx }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();

    /** The built-in archive, or 409 in companion mode. */
    const local = (what = 'This'): LocalBackend => {
      const b = ctx.archive();
      if (!(b instanceof LocalBackend)) throw notSupported(what);
      return b;
    };
    const origin = (scope: AccessScope, ref?: string): ChangeOrigin => ({
      actor: 'user',
      actorId: userIdOf(scope),
      ref: ref ?? null,
    });

    // ---------------------------------------------------------------- notes

    app.get('/api/documents/:id/notes', { schema: { params: id } }, async (req): Promise<DocumentNote[]> =>
      local('Notes').notes(req.access!, req.params.id),
    );

    app.post(
      '/api/documents/:id/notes',
      { schema: { params: id, body: z.object({ text: z.string().trim().min(1).max(20_000) }) } },
      async (req): Promise<DocumentNote[]> => {
        const b = local('Notes');
        const noteId = b.addNote(req.access!, req.params.id, req.body.text);
        const row = b.row(req.params.id)!;
        audit(ctx, req.access, 'note.added', `document:${row.id}`, { note: noteId }, row.library_id);
        ctx.events.emit({
          type: 'document.updated',
          id: row.id,
          fields: ['notes'],
          origin: origin(req.access!),
          libraryId: row.library_id,
        });
        return b.notes(req.access!, req.params.id);
      },
    );

    app.delete(
      '/api/documents/:id/notes/:noteId',
      { schema: { params: z.object({ id: z.coerce.number().int().positive(), noteId: z.coerce.number().int().positive() }) } },
      async (req) => {
        const b = local('Notes');
        b.deleteNote(req.access!, req.params.id, req.params.noteId);
        const row = b.row(req.params.id)!;
        audit(ctx, req.access, 'note.deleted', `document:${row.id}`, { note: req.params.noteId }, row.library_id);
        ctx.events.emit({
          type: 'document.updated',
          id: row.id,
          fields: ['notes'],
          origin: origin(req.access!),
          libraryId: row.library_id,
        });
        return { ok: true };
      },
    );

    // ---------------------------------------------------------------- folder view and storage paths

    app.get(
      '/api/archive/folder-view',
      { schema: { description: 'State of the folder view (the documents as files in readable folders).' } },
      async (): Promise<FolderViewStatus> => local('The folder view').folderView.status(),
    );

    app.post(
      '/api/archive/folder-view/rebuild',
      { schema: { description: 'Bring the folder view up to date now (also after files were changed by hand).' } },
      async (): Promise<FolderViewStatus> => local('The folder view').folderView.rebuild(),
    );

    app.post(
      '/api/archive/folder-view/preview',
      {
        schema: {
          description: 'The paths a template gives the newest documents (before saving it).',
          body: z.object({
            template: z.string().max(1000),
            files: z.enum(['shown', 'original']).default('shown'),
            dir: z.string().max(1000).optional(),
          }),
        },
      },
      async (req): Promise<FolderViewPreview> => {
        const fv = local('The folder view').folderView;
        const dir = req.body.dir?.trim() ? req.body.dir.trim() : path.join(ctx.dataDir, 'folders');
        return {
          problem: path.isAbsolute(dir) ? fv.problemFor(dir) : 'Give the folder as an absolute path, e.g. /archive',
          examples: fv.preview(req.body.template, req.body.files),
        };
      },
    );

    app.get('/api/storage-paths', async (req): Promise<StoragePathInfo[]> => local('Storage paths').storagePaths(req.access!));

    const storagePathBody = { name: z.string().trim().min(1).max(128), template: z.string().max(1000).default('') };
    app.post(
      '/api/storage-paths',
      { schema: { body: z.object({ libraryId: z.number().int().positive(), ...storagePathBody }) } },
      async (req): Promise<StoragePathInfo> => {
        const b = local('Storage paths');
        const newId = b.createStoragePath(req.access!, req.body.libraryId, req.body.name, req.body.template);
        audit(
          ctx,
          req.access,
          'storage_path.created',
          `storage_path:${newId}`,
          { name: req.body.name, template: req.body.template },
          req.body.libraryId,
        );
        return b.storagePaths(req.access!).find((sp) => sp.id === newId)!;
      },
    );
    app.patch(
      '/api/storage-paths/:id',
      {
        schema: {
          params: id,
          body: z.object({ name: storagePathBody.name.optional(), template: z.string().max(1000).optional() }),
        },
      },
      async (req) => {
        const b = local('Storage paths');
        b.updateStoragePath(req.access!, req.params.id, req.body);
        audit(ctx, req.access, 'storage_path.changed', `storage_path:${req.params.id}`, req.body);
        return b.storagePaths(req.access!).find((sp) => sp.id === req.params.id)!;
      },
    );
    app.delete('/api/storage-paths/:id', { schema: { params: id } }, async (req) => {
      local('Storage paths').deleteStoragePath(req.access!, req.params.id);
      audit(ctx, req.access, 'storage_path.deleted', `storage_path:${req.params.id}`);
      return { ok: true };
    });

    // ---------------------------------------------------------------- libraries

    const libraryInfo = (scope: AccessScope): LibraryInfo[] => {
      const counts = new Map(
        (
          ctx.db
            .prepare("SELECT library_id AS id, count AS c FROM lib_counters WHERE kind = 'documents' AND item_id = 0")
            .all() as { id: number; c: number }[]
        ).map((r) => [r.id, r.c]),
      );
      return ctx.repos.libraries
        .list()
        .filter((l) => canRead(scope, l.id) || isAdmin(scope))
        .map((l) => ({
          id: l.id,
          name: l.name,
          description: l.description,
          role: scope.libraries ? (scope.libraries.get(l.id) ?? null) : 'owner',
          documents: counts.get(l.id) ?? 0,
          settings: l.settings,
          createdAt: l.created_at,
        }));
    };

    app.get('/api/libraries', async (req): Promise<LibraryInfo[]> => {
      local('Libraries');
      return libraryInfo(req.access!);
    });

    const settingsSchema = z
      .object({
        trashDays: z.number().int().min(1).max(3650).optional(),
        maxVersions: z.number().int().min(0).max(1000).optional(),
        maxVersionAgeDays: z.number().int().min(0).max(36500).optional(),
        reanalyzeOnNewVersion: z.boolean().optional(),
        allowDuplicates: z.boolean().optional(),
      })
      .optional();

    app.post(
      '/api/libraries',
      {
        schema: {
          body: z.object({
            name: z.string().trim().min(1).max(100),
            description: z.string().max(500).default(''),
            settings: settingsSchema,
          }),
        },
      },
      async (req): Promise<LibraryInfo> => {
        local('Libraries');
        const scope = req.access!;
        const userId = userIdOf(scope);
        if (!isAdmin(scope) && !ctx.cfg.archive.builtin.membersCreateLibraries)
          throw new HttpProblem(403, 'Only administrators can create libraries');
        if (ctx.repos.libraries.byName(req.body.name))
          throw new HttpProblem(409, `A library named “${req.body.name}” exists already`);
        const libId = ctx.repos.libraries.create(
          req.body.name,
          userId,
          { trashDays: ctx.cfg.archive.builtin.trashDays, ...(req.body.settings ?? {}) },
          req.body.description,
        );
        audit(ctx, scope, 'library.created', `library:${libId}`, { name: req.body.name }, libId);
        // The creator's own scope learns about the new library with the next request.
        return {
          id: libId,
          name: req.body.name,
          description: req.body.description,
          role: userId ? 'owner' : null,
          documents: 0,
          settings: req.body.settings ?? {},
          createdAt: Date.now(),
        };
      },
    );

    const ownerOrAdmin = (scope: AccessScope, libId: number) => {
      if (!ctx.repos.libraries.get(libId) || ctx.repos.libraries.get(libId)!.deleted_at) throw notFound('Library not found');
      if (!(roleIn(scope, libId) === 'owner' || isAdmin(scope)))
        throw new HttpProblem(403, 'Only owners of the library can do this');
    };

    app.patch(
      '/api/libraries/:id',
      {
        schema: {
          params: id,
          body: z.object({
            name: z.string().trim().min(1).max(100).optional(),
            description: z.string().max(500).optional(),
            settings: settingsSchema,
          }),
        },
      },
      async (req) => {
        local('Libraries');
        ownerOrAdmin(req.access!, req.params.id);
        if (req.body.name && ctx.repos.libraries.byName(req.body.name, req.params.id))
          throw new HttpProblem(409, `A library named “${req.body.name}” exists already`);
        ctx.repos.libraries.update(req.params.id, req.body);
        audit(
          ctx,
          req.access,
          'library.changed',
          `library:${req.params.id}`,
          { name: req.body.name, settings: req.body.settings },
          req.params.id,
        );
        // The name of the library is a folder of the folder view.
        if (req.body.name) local().folderView.scheduleRebuild();
        return { ok: true };
      },
    );

    app.delete('/api/libraries/:id', { schema: { params: id } }, async (req) => {
      local('Libraries');
      ownerOrAdmin(req.access!, req.params.id);
      const docs = (
        ctx.db.prepare('SELECT COUNT(*) AS c FROM lib_documents WHERE library_id = ?').get(req.params.id) as { c: number }
      ).c;
      if (docs) throw badRequest(`The library still has ${docs} document(s) (including the trash) – move or delete them first`);
      if (ctx.repos.libraries.count() <= 1) throw badRequest('The last library cannot be deleted');
      // The library is only marked as deleted (its id stays reserved): what feeds or uses it stops here,
      // instead of failing on every watch folder poll, mail check or workflow run.
      ctx.db.transaction(() => {
        ctx.repos.libraries.markDeleted(req.params.id);
        ctx.db.prepare('DELETE FROM intake_folders WHERE library_id = ?').run(req.params.id);
        ctx.db.prepare('DELETE FROM intake_mail_accounts WHERE library_id = ?').run(req.params.id);
        ctx.db
          .prepare("UPDATE workflows SET enabled = 0, suspended_reason = 'The library was deleted' WHERE library_id = ?")
          .run(req.params.id);
        ctx.db.prepare('UPDATE users SET default_library_id = NULL WHERE default_library_id = ?').run(req.params.id);
      })();
      audit(ctx, req.access, 'library.deleted', `library:${req.params.id}`, {}, req.params.id);
      return { ok: true };
    });

    app.get('/api/libraries/:id/members', { schema: { params: id } }, async (req): Promise<LibraryMember[]> => {
      local('Libraries');
      if (!canRead(req.access!, req.params.id) && !isAdmin(req.access!)) throw notFound('Library not found');
      return ctx.repos.libraries
        .members(req.params.id)
        .map((m) => ({ type: m.principal_type, id: m.principal_id, name: m.name ?? `#${m.principal_id}`, role: m.role }));
    });

    // Who an owner can add: active users and groups (names only). Owners need it to manage members
    // without being administrators (the user and group administration stays admin-only).
    app.get('/api/libraries/:id/candidates', { schema: { params: id } }, async (req): Promise<LibraryCandidates> => {
      local('Libraries');
      ownerOrAdmin(req.access!, req.params.id);
      return {
        users: ctx.repos.users
          .list()
          .filter((u) => !u.disabled_at)
          .map((u) => ({ id: u.id, name: u.display_name ? `${u.display_name} (${u.username})` : u.username })),
        groups: ctx.repos.groups.list().map((g) => ({ id: g.id, name: g.name })),
      };
    });

    app.put(
      '/api/libraries/:id/members',
      {
        schema: {
          params: id,
          body: z.object({
            members: z
              .array(
                z.object({
                  type: z.enum(['user', 'group']),
                  id: z.number().int().positive(),
                  role: z.enum(['owner', 'editor', 'viewer']),
                }),
              )
              .max(1000),
          }),
        },
      },
      async (req) => {
        local('Libraries');
        ownerOrAdmin(req.access!, req.params.id);
        const members = req.body.members.filter((m) =>
          m.type === 'user' ? ctx.repos.users.byId(m.id) : ctx.repos.groups.get(m.id),
        );
        // An owner who can sign in: an active user, or a group with active members (an empty group owns nothing).
        if (!ctx.repos.libraries.activeOwnerIds(members).length)
          throw badRequest('A library needs at least one owner who can sign in – an active user, or a group with active members');
        ctx.repos.libraries.setMembers(req.params.id, members);
        audit(
          ctx,
          req.access,
          'library.members_changed',
          `library:${req.params.id}`,
          { members: members.map((m) => `${m.type}:${m.id}=${m.role}`) },
          req.params.id,
        );
        return { ok: true };
      },
    );

    // ---------------------------------------------------------------- watch folders of a library

    const folderBody = z.object({
      path: z.string().trim().min(1).max(1000),
      // A library's folder stores into that library ("library" subfolders are for the main watch folder).
      subfolders: z.enum(['ignore', 'tags']).default('tags'),
      after: z.enum(['delete', 'move']).default('delete'),
      tags: z.array(z.string().max(128)).max(50).default([]),
      skipAnalysis: z.boolean().default(false),
      /** Each file with several pages is a stack that waits to be split. */
      stack: z.boolean().default(false),
      enabled: z.boolean().default(true),
    });
    const folderDto = (r: {
      id: number;
      library_id: number;
      path: string;
      hints: string;
      subfolders: WatchFolder['subfolders'];
      after: WatchFolder['after'];
      enabled: number;
    }): WatchFolder => {
      const hints = JSON.parse(r.hints || '{}') as { tags?: string[]; skipAnalysis?: boolean; stack?: boolean };
      return {
        id: r.id,
        libraryId: r.library_id,
        path: r.path,
        subfolders: r.subfolders,
        after: r.after,
        tags: hints.tags ?? [],
        skipAnalysis: Boolean(hints.skipAnalysis),
        stack: Boolean(hints.stack),
        enabled: Boolean(r.enabled),
        problem: local('Watch folders').folders.problemOf(r.path),
      };
    };

    app.get('/api/libraries/:id/intake/folders', { schema: { params: id } }, async (req) => {
      local('Watch folders');
      ownerOrAdmin(req.access!, req.params.id);
      return (
        ctx.db.prepare('SELECT * FROM intake_folders WHERE library_id = ? ORDER BY path').all(req.params.id) as Parameters<
          typeof folderDto
        >[0][]
      ).map(folderDto);
    });

    app.post('/api/libraries/:id/intake/folders', { schema: { params: id, body: folderBody } }, async (req) => {
      const b = local('Watch folders');
      // Folders are paths on the server: only administrators may point the archive at one.
      if (!isAdmin(req.access!)) throw new HttpProblem(403, 'Only administrators can add watch folders');
      ownerOrAdmin(req.access!, req.params.id);
      const problem = watchFolderProblemFor(req.body.path, ctx.dataDir, ctx.cfg);
      if (problem) throw badRequest(problem);
      // One spelling per folder ("/scans/x/" and "/scans/x" are the same).
      const folderPath = path.resolve(req.body.path);
      const hints = JSON.stringify({
        ...(req.body.tags.length ? { tags: req.body.tags } : {}),
        ...(req.body.skipAnalysis ? { skipAnalysis: true } : {}),
        ...(req.body.stack ? { stack: true } : {}),
      });
      try {
        ctx.db
          .prepare(
            'INSERT INTO intake_folders (library_id, path, hints, subfolders, after, act_as, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            req.params.id,
            folderPath,
            hints,
            req.body.subfolders,
            req.body.after,
            userIdOf(req.access!),
            req.body.enabled ? 1 : 0,
          );
      } catch (err) {
        if (err instanceof Error && /UNIQUE/.test(err.message)) throw badRequest('This folder is watched already');
        throw err;
      }
      b.startIntake();
      // A first look right away, so a missing mount or unreadable files show without waiting.
      await b.folders.poll().catch(() => 0);
      audit(ctx, req.access, 'library.changed', `library:${req.params.id}`, { watchFolder: req.body.path }, req.params.id);
      return { ok: true };
    });

    app.delete('/api/intake/folders/:id', { schema: { params: id } }, async (req) => {
      local('Watch folders');
      const row = ctx.db.prepare('SELECT library_id FROM intake_folders WHERE id = ?').get(req.params.id) as
        { library_id: number } | undefined;
      if (!row) throw notFound('Folder not found');
      ownerOrAdmin(req.access!, row.library_id);
      ctx.db.prepare('DELETE FROM intake_folders WHERE id = ?').run(req.params.id);
      return { ok: true };
    });

    // ---------------------------------------------------------------- e-mail accounts of a library

    const mailRule = z.object({
      from: z.string().max(300).optional(),
      subject: z.string().max(300).optional(),
      tags: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
      skipAnalysis: z.boolean().optional(),
      ignore: z.boolean().optional(),
      libraryId: z.number().int().positive().optional(),
      storeMail: z.enum(['never', 'no_attachments', 'always']).optional(),
      attachmentNames: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    });
    const mailBody = z.object({
      name: z.string().trim().min(1).max(100),
      host: z.string().trim().min(1).max(300),
      port: z.number().int().min(1).max(65535).default(993),
      security: z.enum(['tls', 'starttls', 'none']).default('tls'),
      /** A password, or OAuth with Microsoft / Google (the mailbox is then the account that signs in). */
      auth: z.enum(['password', 'microsoft', 'google']).default('password'),
      /** OAuth: may stay empty – it becomes the address of the account that signs in. */
      username: z.string().trim().max(300).default(''),
      /** Empty on an update: keep the stored password. */
      password: z.string().max(500).default(''),
      folders: z.array(z.string().trim().min(1).max(300)).min(1).max(20).default(['INBOX']),
      rules: z.array(mailRule).max(50).default([]),
      after: z.enum(['seen', 'move', 'delete', 'leave']).default('seen'),
      afterFolder: z.string().trim().max(300).nullable().default(null),
      /**
       * A label (Gmail) or IMAP keyword added to processed messages, besides `after`. No system flag
       * (\Seen, \Deleted, Gmail's \Trash): those would mark, delete or bin the message.
       */
      afterLabel: z
        .string()
        .trim()
        .max(300)
        .refine((v) => !v.startsWith('\\'), 'A label or keyword cannot start with a backslash (system flags such as \\Seen or \\Deleted)')
        .nullable()
        .default(null),
      enabled: z.boolean().default(true),
      skipExisting: z.boolean().default(false),
    });
    const mailDto = (r: MailAccountRow): MailAccountInfo => ({
      id: r.id,
      libraryId: r.library_id,
      name: r.name,
      host: r.host,
      port: r.port,
      security: r.security,
      auth: r.auth ?? 'password',
      connected: r.auth !== 'password' && Boolean(r.oauth_enc),
      username: r.username,
      folders: JSON.parse(r.folders || '[]') as string[],
      rules: JSON.parse(r.rules || '[]') as MailAccountInfo['rules'],
      after: r.after,
      afterFolder: r.after_folder,
      afterLabel: r.after_label,
      enabled: Boolean(r.enabled),
      skipExisting: Boolean(r.skip_existing),
      lastError: r.last_error,
      lastCheckedAt: r.last_checked_at,
    });
    const mailRow = (accountId: number) => {
      const row = ctx.db.prepare('SELECT * FROM intake_mail_accounts WHERE id = ?').get(accountId) as MailAccountRow | undefined;
      if (!row) throw notFound('E-mail account not found');
      return row;
    };
    /**
     * A stored password or sign-in goes only to the server it was saved for: the same host and port,
     * and not without encryption when it had some. Otherwise it would reach any server named in a
     * request (a test, or an account saved with another host and checked).
     */
    const sameMailServer = (row: MailAccountRow, next: { host: string; port: number; security: string }) =>
      row.host.trim().toLowerCase() === next.host.trim().toLowerCase() &&
      row.port === next.port &&
      !(next.security === 'none' && row.security !== 'none');
    // Mail servers are hosts on the network: only administrators connect the archive to one.
    const adminOnly = (scope: AccessScope) => {
      if (!isAdmin(scope)) throw new HttpProblem(403, 'Only administrators can set up e-mail accounts');
    };
    /**
     * One account per mailbox: two accounts on the same mailbox would take each other's messages away
     * (moving or deleting them). Rules send messages to other libraries instead.
     */
    const checkMailAccount = (m: z.infer<typeof mailBody>, accountId: number | null) => {
      if (m.auth === 'password' && !m.username) throw badRequest('The user name is missing');
      const same = mailboxTaken(m.host, m.username, accountId);
      if (same) throw badRequest(same);
      for (const r of m.rules) {
        if (r.libraryId === undefined) continue;
        const lib = ctx.repos.libraries.get(r.libraryId);
        if (!lib || lib.deleted_at) throw badRequest(`A rule names a library that does not exist (${r.libraryId})`);
      }
    };

    /** Whether another account reads this mailbox already: the message saying so, else null. */
    const mailboxTaken = (host: string, username: string, accountId: number | null): string | null => {
      if (!username) return null;
      const same = (
        ctx.db.prepare('SELECT * FROM intake_mail_accounts WHERE id IS NOT ?').all(accountId) as MailAccountRow[]
      ).find(
        (a) =>
          a.host.toLowerCase() === host.toLowerCase() &&
          a.username.toLowerCase() === username.toLowerCase() &&
          !ctx.repos.libraries.get(a.library_id)?.deleted_at,
      );
      if (!same) return null;
      const lib = ctx.repos.libraries.get(same.library_id);
      return `This mailbox is connected already (account “${same.name}” of the library “${lib?.name ?? same.library_id}”) – a rule of that account can send messages to another library`;
    };

    app.get('/api/libraries/:id/intake/mail', { schema: { params: id } }, async (req): Promise<MailAccountInfo[]> => {
      local('E-mail intake');
      ownerOrAdmin(req.access!, req.params.id);
      return (
        ctx.db
          .prepare('SELECT * FROM intake_mail_accounts WHERE library_id = ? ORDER BY name')
          .all(req.params.id) as MailAccountRow[]
      ).map(mailDto);
    });

    app.post(
      '/api/libraries/:id/intake/mail',
      { schema: { params: id, body: mailBody } },
      async (req): Promise<MailAccountInfo> => {
        const b = local('E-mail intake');
        adminOnly(req.access!);
        ownerOrAdmin(req.access!, req.params.id);
        const m = req.body;
        if (m.auth === 'password' && !m.password) throw badRequest('The password is missing');
        checkMailAccount(m, null);
        const accountId = Number(
          ctx.db
            .prepare(
              `INSERT INTO intake_mail_accounts (library_id, name, host, port, security, auth, username, password_enc, folders, rules, after, after_folder, after_label, enabled, skip_existing)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
              req.params.id,
              m.name,
              m.host,
              m.port,
              m.security,
              m.auth,
              m.username,
              m.auth === 'password' ? b.mail.sealPassword(m.password) : '',
              JSON.stringify(m.folders),
              JSON.stringify(m.rules),
              m.after,
              m.afterFolder,
              m.afterLabel,
              m.enabled ? 1 : 0,
              m.skipExisting ? 1 : 0,
            ).lastInsertRowid,
        );
        audit(
          ctx,
          req.access,
          'library.changed',
          `library:${req.params.id}`,
          { mailAccount: `${m.username || m.auth}@${m.host}` },
          req.params.id,
        );
        b.mail.start();
        return mailDto(mailRow(accountId));
      },
    );

    app.put('/api/intake/mail/:id', { schema: { params: id, body: mailBody } }, async (req): Promise<MailAccountInfo> => {
      const b = local('E-mail intake');
      adminOnly(req.access!);
      const row = mailRow(req.params.id);
      const m = req.body;
      // OAuth: the mailbox is the account that signed in – it stays as long as the provider does.
      const sameProvider = m.auth !== 'password' && m.auth === row.auth;
      if (sameProvider && row.oauth_enc) m.username = row.username;
      if (m.auth === 'password' && !m.password && (row.auth !== 'password' || !row.password_enc))
        throw badRequest('The password is missing');
      if (m.auth === 'password' && !m.password && !sameMailServer(row, m))
        throw badRequest('Enter the password again for another server: the stored password is only used for the server it was saved for');
      if (sameProvider && row.oauth_enc && !sameMailServer(row, m))
        throw badRequest('Connect the account again for another server: its sign-in is only used for the server it was saved for');
      checkMailAccount(m, row.id);
      ctx.db
        .prepare(
          `UPDATE intake_mail_accounts SET name = ?, host = ?, port = ?, security = ?, auth = ?, oauth_enc = ?, username = ?, password_enc = ?, folders = ?, rules = ?, after = ?, after_folder = ?, after_label = ?, enabled = ?, skip_existing = ?,
             state = CASE WHEN host = ? AND username = ? THEN state ELSE '{}' END WHERE id = ?`,
        )
        .run(
          m.name,
          m.host,
          m.port,
          m.security,
          m.auth,
          // Another way to sign in: the tokens of the old provider go.
          sameProvider ? row.oauth_enc : null,
          m.username,
          m.auth !== 'password' ? '' : m.password ? b.mail.sealPassword(m.password) : row.password_enc,
          JSON.stringify(m.folders),
          JSON.stringify(m.rules),
          m.after,
          m.afterFolder,
          m.afterLabel,
          m.enabled ? 1 : 0,
          m.skipExisting ? 1 : 0,
          m.host,
          m.username,
          row.id,
        );
      if (m.enabled) b.mail.start();
      return mailDto(mailRow(row.id));
    });

    app.delete('/api/intake/mail/:id', { schema: { params: id } }, async (req) => {
      local('E-mail intake');
      const row = mailRow(req.params.id);
      ownerOrAdmin(req.access!, row.library_id);
      ctx.db.prepare('DELETE FROM intake_mail_accounts WHERE id = ?').run(row.id);
      return { ok: true };
    });

    app.post(
      '/api/intake/mail/test',
      {
        // From the app only, like the other connection tests: it can use stored credentials.
        config: { auth: 'session' },
        schema: {
          description: 'Connect with these settings (or the stored password or sign-in of `accountId`) and list the folders.',
          body: mailBody.partial({ name: true }).extend({ accountId: z.number().int().positive().optional() }),
        },
      },
      async (req) => {
        const b = local('E-mail intake');
        adminOnly(req.access!);
        const stored = req.body.accountId ? mailRow(req.body.accountId) : null;
        const usesStored = req.body.auth !== 'password' || (!req.body.password && stored?.auth === 'password');
        if (usesStored && stored && !sameMailServer(stored, req.body)) {
          throw badRequest(
            req.body.auth === 'password'
              ? 'Enter the password to test another server: the stored password is only used for the server it was saved for'
              : 'Save the account with this server first: its sign-in is only used for the server it was saved for',
          );
        }
        try {
          // OAuth: only with the sign-in of a connected account (on its own server).
          if (req.body.auth !== 'password') {
            if (!stored || stored.auth !== req.body.auth) throw new Error('Save the account and connect it first');
            return {
              folders: await b.mail.test({
                ...(await b.mail.login(stored)),
                host: req.body.host,
                port: req.body.port,
                security: req.body.security,
              }),
            };
          }
          const password = req.body.password || (stored && stored.auth === 'password' ? b.mail.password(stored) : '');
          return {
            folders: await b.mail.test({
              host: req.body.host,
              port: req.body.port,
              security: req.body.security,
              username: req.body.username,
              password,
            }),
          };
        } catch (err) {
          throw new HttpProblem(400, `Connection failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      },
    );

    app.post('/api/intake/mail/:id/check', { schema: { params: id } }, async (req) => {
      const b = local('E-mail intake');
      const row = mailRow(req.params.id);
      ownerOrAdmin(req.access!, row.library_id);
      return b.mail.check(row.id);
    });

    // ---------------------------------------------------------------- e-mail accounts: OAuth sign-in

    const redirectUri = (req: FastifyRequest) => new URL(MAIL_OAUTH_CALLBACK, `${oidcService(ctx).baseUrl(req)}/`).href;
    const flowKey = () => createHmac('sha256', ctx.cfg.security.jwtSecret).update('paperless-ai mail oauth flow').digest();
    interface MailFlow {
      accountId: number;
      provider: OAuthProvider;
      verifier: string;
      state: string;
      userId: number;
      redirectUri: string;
    }

    app.get(
      '/api/intake/mail/oauth',
      { schema: { description: 'Which OAuth sign-ins are set up, and the redirect URI to register.' } },
      async (req): Promise<MailOAuthInfo> => {
        local('E-mail intake');
        adminOnly(req.access!);
        return {
          redirectUri: redirectUri(req),
          microsoft: oauthConfigured(ctx.cfg, 'microsoft'),
          google: oauthConfigured(ctx.cfg, 'google'),
        };
      },
    );

    app.post(
      '/api/intake/mail/:id/oauth/start',
      {
        config: { auth: 'session' },
        schema: {
          params: id,
          description: 'Start the sign-in of an OAuth account: the address of the provider to open in the browser.',
        },
      },
      async (req, reply) => {
        local('E-mail intake');
        adminOnly(req.access!);
        const row = mailRow(req.params.id);
        if (row.auth === 'password') throw badRequest('This account signs in with a password');
        if (!oauthConfigured(ctx.cfg, row.auth))
          throw badRequest(`Sign-in with ${OAUTH_INFO[row.auth].label} is not set up yet (Settings → Archive & connection → E-mail sign-in)`);
        const { verifier, challenge } = pkce();
        const flow: MailFlow = {
          accountId: row.id,
          provider: row.auth,
          verifier,
          state: randomBytes(16).toString('base64url'),
          userId: userIdOf(req.access!)!,
          redirectUri: redirectUri(req),
        };
        const token = await new SignJWT({ flow })
          .setProtectedHeader({ alg: 'HS256' })
          .setIssuedAt()
          .setExpirationTime('10m')
          .sign(flowKey());
        reply.setCookie(MAIL_OAUTH_COOKIE, token, {
          httpOnly: true,
          sameSite: 'lax',
          secure: isSecureRequest(req),
          path: '/api/intake/mail',
          maxAge: 600,
        });
        return {
          url: authorizeUrl(ctx.cfg, row.auth, {
            redirectUri: flow.redirectUri,
            state: flow.state,
            challenge,
            loginHint: row.username.includes('@') ? row.username : undefined,
          }),
        };
      },
    );

    // The provider sends the browser back here (a top-level GET – the Lax cookies come along).
    app.get(
      MAIL_OAUTH_CALLBACK,
      {
        config: { auth: 'public', rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: { hide: true, querystring: z.record(z.string(), z.string().max(4000)) },
      },
      async (req, reply) => {
        const cookie = req.cookies?.[MAIL_OAUTH_COOKIE];
        reply.clearCookie(MAIL_OAUTH_COOKIE, { path: '/api/intake/mail' });
        let flow: MailFlow | null = null;
        // Back to the e-mail accounts of the library (the page shows the outcome).
        const back = (params: Record<string, string>) => {
          const lib = flow
            ? (
                ctx.db.prepare('SELECT library_id FROM intake_mail_accounts WHERE id = ?').get(flow.accountId) as
                  { library_id: number } | undefined
              )?.library_id
            : undefined;
          return reply.redirect(
            `/libraries?${new URLSearchParams({ ...(lib ? { library: String(lib), tab: 'mail' } : {}), ...params }).toString()}`,
          );
        };
        try {
          if (!cookie)
            throw new HttpProblem(400, 'The sign-in took too long or was started in another browser – please try again');
          try {
            flow = (await jwtVerify(cookie, flowKey(), { algorithms: ['HS256'] })).payload.flow as MailFlow;
          } catch {
            throw new HttpProblem(400, 'The sign-in took too long – please try again');
          }
          // The administrator who started it, in the same browser.
          const p = req.principal;
          if (p?.kind !== 'user' || p.via !== 'session' || p.userId !== flow.userId || !req.access || !isAdmin(req.access)) {
            throw new HttpProblem(403, 'Sign in to Paperless-AI in this browser first, then connect the account again');
          }
          const q = req.query;
          if (q.error)
            throw new HttpProblem(
              400,
              q.error === 'access_denied'
                ? 'The sign-in was cancelled or denied'
                : `${OAUTH_INFO[flow.provider].label}: ${q.error_description || q.error}`,
            );
          if (
            !q.code ||
            !q.state ||
            q.state.length !== flow.state.length ||
            !timingSafeEqual(Buffer.from(q.state), Buffer.from(flow.state))
          ) {
            throw new HttpProblem(400, 'The answer of the provider does not belong to this sign-in – please try again');
          }
          const b = local('E-mail intake');
          const row = mailRow(flow.accountId);
          if (row.auth !== flow.provider) throw new HttpProblem(400, 'The account was changed meanwhile – please try again');
          const tokens = await exchangeCode(ctx.cfg, flow.provider, {
            code: q.code,
            verifier: flow.verifier,
            redirectUri: flow.redirectUri,
          });
          const mailbox = tokens.email ?? row.username;
          if (!mailbox)
            throw new HttpProblem(
              400,
              `${OAUTH_INFO[flow.provider].label} did not tell the e-mail address – enter it as user name and connect again`,
            );
          const taken = mailboxTaken(row.host, mailbox, row.id);
          if (taken) throw new HttpProblem(400, taken);
          ctx.db
            .prepare(
              `UPDATE intake_mail_accounts SET username = ?, last_error = NULL, state = CASE WHEN lower(username) = lower(?) THEN state ELSE '{}' END WHERE id = ?`,
            )
            .run(mailbox, mailbox, row.id);
          b.mail.storeTokens(row.id, tokens);
          audit(
            ctx,
            req.access,
            'library.changed',
            `library:${row.library_id}`,
            { mailAccount: `${mailbox}@${row.host}`, connected: flow.provider },
            row.library_id,
          );
          b.mail.start();
          return back({ mailConnected: '1' });
        } catch (err) {
          const message =
            err instanceof HttpProblem || err instanceof OAuthError
              ? err.message
              : 'The sign-in failed – see the logs of Paperless-AI';
          if (!(err instanceof HttpProblem)) log.warn(`E-mail sign-in failed: ${describeError(err)}`);
          return back({ mailError: message });
        }
      },
    );

    // ---------------------------------------------------------------- intake

    app.get(
      '/api/intake',
      {
        schema: {
          querystring: z.object({
            limit: z.coerce.number().int().min(1).max(500).default(50),
            status: z.string().max(20).optional(),
            /** Only these attempts (comma-separated ids) – e.g. the uploads of a page that waits for them. */
            ids: z
              .string()
              .max(5000)
              .regex(/^\d+(,\d+)*$/)
              .optional(),
          }),
        },
      },
      async (req) => {
        local('The inbox');
        const scope = req.access!;
        const libs = scope.libraries ? [...scope.libraries.keys()] : null;
        // Attempts of the caller's libraries, their own (also refused ones without a library) and –
        // for administrators – those without a library (watch folders, mail) or of deleted libraries.
        const rows = ctx.db
          .prepare(
            `SELECT * FROM lib_intake
             WHERE (? IS NULL OR library_id IN (SELECT value FROM json_each(?)) OR created_by = ?
                    OR (? = 1 AND (library_id IS NULL OR library_id IN (SELECT id FROM libraries WHERE deleted_at IS NOT NULL))))
               AND (? IS NULL OR status = ?) AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY id DESC LIMIT ?`,
          )
          .all(
            libs ? 1 : null,
            JSON.stringify(libs ?? []),
            userIdOf(scope),
            isAdmin(scope) ? 1 : 0,
            req.query.status ?? null,
            req.query.status ?? null,
            req.query.ids ? 1 : null,
            JSON.stringify((req.query.ids ?? '').split(',').filter(Boolean).map(Number)),
            req.query.limit,
          ) as {
          id: number;
          channel: string;
          filename: string | null;
          status: string;
          document_id: number | null;
          library_id: number | null;
          error: string | null;
          created_at: number;
        }[];
        return rows.map((r) => ({
          id: r.id,
          channel: r.channel,
          filename: r.filename,
          status: r.status,
          documentId: r.document_id,
          libraryId: r.library_id,
          error: r.error,
          createdAt: r.created_at,
        }));
      },
    );

    app.post('/api/intake/:id/retry', { schema: { params: id } }, async (req) =>
      local('The inbox').ingestService.retry(req.access!, req.params.id),
    );

    // Paperless-ngx compatible upload: scanner apps and shortcuts made for Paperless-ngx can upload here.
    const postDocument = postDocumentHandler(ctx);
    app.post('/api/documents/post_document/', { schema: { hide: true, consumes: ['multipart/form-data'] } }, postDocument);

    // ---------------------------------------------------------------- trash

    app.get(
      '/api/trash',
      { schema: { querystring: z.object({ limit: z.coerce.number().int().min(1).max(250).default(100) }) } },
      async (req): Promise<(DocumentRow & { deletedAt: number; deletedBy: string | null; purgeAt: number | null })[]> => {
        const b = local('The trash');
        const scope = req.access!;
        const libs = scope.libraries ? [...scope.libraries.keys()] : null;
        const rows = ctx.db
          .prepare(
            `SELECT d.*, (SELECT username FROM users WHERE id = d.deleted_by) AS deleted_by_name FROM lib_documents d
             WHERE d.deleted_at IS NOT NULL AND (? IS NULL OR d.library_id IN (SELECT value FROM json_each(?))) ORDER BY d.deleted_at DESC LIMIT ?`,
          )
          .all(libs ? 1 : null, JSON.stringify(libs ?? []), req.query.limit) as (Parameters<LocalBackend['purgeRow']>[0] & {
          deleted_by_name: string | null;
        })[];
        const docs = b.toDocuments(rows, scope, false);
        const defaultDays = ctx.cfg.archive.builtin.trashDays;
        return docs.map((d, i) => {
          const days = ctx.repos.libraries.get(rows[i].library_id)?.settings.trashDays ?? defaultDays;
          return {
            ...toRow(d, ctx.repos.documents),
            deletedAt: rows[i].deleted_at!,
            deletedBy: rows[i].deleted_by_name,
            purgeAt: rows[i].deleted_at! + days * 86_400_000,
          };
        });
      },
    );

    // All documents in the trash the caller can see, without the 100 of the list: "Restore all" and
    // "Delete all for good" take them all (#1098).
    app.get('/api/trash/ids', async (req): Promise<{ ids: number[] }> => {
      local('The trash');
      const scope = req.access!;
      const libs = scope.libraries ? [...scope.libraries.keys()] : null;
      const rows = ctx.db
        .prepare(
          `SELECT d.id FROM lib_documents d
           WHERE d.deleted_at IS NOT NULL AND (? IS NULL OR d.library_id IN (SELECT value FROM json_each(?))) ORDER BY d.deleted_at DESC`,
        )
        .all(libs ? 1 : null, JSON.stringify(libs ?? [])) as { id: number }[];
      return { ids: rows.map((r) => r.id) };
    });

    app.post(
      '/api/trash/purge',
      { schema: { body: z.object({ ids: z.array(z.number().int().positive()).min(1).max(10_000) }) } },
      async (req) => {
        const b = local('The trash');
        let purged = 0;
        const failed: { id: number; error: string }[] = [];
        for (const docId of req.body.ids) {
          try {
            b.purge(req.access!, docId, origin(req.access!, 'trash'));
            ctx.events.emit({ type: 'document.purged', id: docId });
            purged++;
          } catch (err) {
            failed.push({ id: docId, error: err instanceof Error ? err.message : String(err) });
          }
        }
        return { purged, failed };
      },
    );

    // ---------------------------------------------------------------- versions

    app.get('/api/documents/:id/versions', { schema: { params: id } }, async (req): Promise<DocumentVersionInfo[]> => {
      const b = local('File versions');
      const row = b.readableRow(req.access!, req.params.id);
      return b.versions(req.access!, req.params.id).map((v) => ({
        version: v.version,
        kind: v.kind,
        sha256: v.blob_sha256,
        filename: v.original_filename,
        mimeType: v.mime_type,
        size: v.size,
        pages: v.page_count,
        comment: v.comment,
        createdAt: v.created_at,
        createdBy: v.created_by_name,
        textLength: v.text_length,
        textSource: v.text_source,
        current: v.version === row.current_version,
      }));
    });

    app.post(
      '/api/documents/:id/versions',
      {
        schema: {
          params: id,
          description: 'Upload a new version (multipart field `file`, optional `comment`).',
          consumes: ['multipart/form-data'],
        },
      },
      async (req) => {
        local('File versions');
        const results = await receiveUploads(ctx, req, 'upload', { replaces: req.params.id });
        return { results };
      },
    );

    app.post(
      '/api/documents/:id/versions/:version/activate',
      { schema: { params: z.object({ id: z.coerce.number().int().positive(), version: z.coerce.number().int().positive() }) } },
      async (req) => {
        const b = local('File versions');
        b.activateVersion(req.access!, req.params.id, req.params.version, origin(req.access!));
        const row = b.row(req.params.id)!;
        ctx.events.emit({
          type: 'document.updated',
          id: row.id,
          fields: ['version'],
          origin: origin(req.access!),
          libraryId: row.library_id,
        });
        return { ok: true };
      },
    );

    app.delete(
      '/api/documents/:id/versions/:version',
      { schema: { params: z.object({ id: z.coerce.number().int().positive(), version: z.coerce.number().int().positive() }) } },
      async (req) => {
        const b = local('File versions');
        const row = b.readableRow(req.access!, req.params.id);
        if (roleIn(req.access!, row.library_id) !== 'owner')
          throw new HttpProblem(403, 'Only owners of the library can delete versions');
        b.removeVersion(row, req.params.version, origin(req.access!));
        return { ok: true };
      },
    );

    app.get(
      '/api/documents/:id/text/diff',
      {
        schema: {
          params: id,
          querystring: z.object({ from: z.coerce.number().int().positive(), to: z.coerce.number().int().positive() }),
        },
      },
      async (req) => {
        const b = local('File versions');
        const lines: TextDiffLine[] = diffLines(
          b.versionText(req.access!, req.params.id, req.query.from),
          b.versionText(req.access!, req.params.id, req.query.to),
        );
        return { lines };
      },
    );

    // ---------------------------------------------------------------- change log undo

    app.post(
      '/api/documents/:id/events/:eventId/undo',
      {
        schema: {
          params: z.object({ id: z.coerce.number().int().positive(), eventId: z.coerce.number().int().positive() }),
          body: z.object({ force: z.boolean().optional() }).nullish(),
        },
      },
      async (req) => {
        const b = local('The change log');
        const o = origin(req.access!, `undo:${req.params.eventId}`);
        const res = await b.undoEvent(req.access!, req.params.id, req.params.eventId, o, Boolean(req.body?.force));
        if (res.effect === 'deleted')
          ctx.events.emit({ type: 'document.deleted', id: req.params.id, origin: o, libraryId: res.libraryId });
        else if (res.effect === 'restored')
          ctx.events.emit({ type: 'document.restored', id: req.params.id, libraryId: res.libraryId });
        else
          ctx.events.emit({
            type: 'document.updated',
            id: req.params.id,
            fields: res.fields,
            origin: o,
            libraryId: res.libraryId,
          });
        return { ok: true, fields: res.fields, effect: res.effect };
      },
    );

    // ---------------------------------------------------------------- status

    app.get('/api/archive/status', async () => {
      const b = local('Archive status');
      const kv = ctx.repos.kv;
      return {
        storageDir: b.blobs.root,
        storeId: b.blobs.storeId(),
        documents: (ctx.db.prepare('SELECT COUNT(*) AS c FROM lib_documents WHERE deleted_at IS NULL').get() as { c: number }).c,
        trash: (ctx.db.prepare('SELECT COUNT(*) AS c FROM lib_documents WHERE deleted_at IS NOT NULL').get() as { c: number }).c,
        files: ctx.db.prepare('SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS bytes FROM blobs').get() as {
          c: number;
          bytes: number;
        },
        libraries: ctx.repos.libraries.count(),
        quickCheck: kv.get<string>('archive.quick_check') ?? null,
        quickCheckAt: kv.get<number>('archive.quick_check_at') ?? null,
        corruptFiles: kv.get<string[]>('archive.corrupt_blobs') ?? [],
        /** What keeps the watch folder of the settings from working (from the last poll). */
        watchFolderProblem: ctx.cfg.archive.builtin.consumeDir.trim()
          ? b.folders.problemOf(ctx.cfg.archive.builtin.consumeDir.trim())
          : null,
      };
    });

    app.post('/api/archive/maintenance', async () => local('Archive maintenance').maintenance.run());

    // ---------------------------------------------------------------- Office converter

    app.get(
      '/api/archive/office',
      { schema: { description: 'State of the Office converter (LibreOffice, WebAssembly): installed, downloading, loaded.' } },
      async (): Promise<OfficeStatus> => local('The Office converter').office.status(),
    );

    app.post(
      '/api/archive/office/install',
      { schema: { description: 'Download and install the Office converter now (it is also installed when switched on).' } },
      async (): Promise<OfficeStatus> => {
        const office = local('The Office converter').office;
        if (!office.enabled) throw new ArchiveError('Switch the Office converter on first (and save)', 409, 'office_off');
        void office.install({ force: true }).catch(() => undefined);
        return office.status();
      },
    );
  };
