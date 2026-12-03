/**
 * Backups (#1076): status, "Back up now", the files and the test of a WebDAV folder (administrators);
 * the restore of a fresh installation from the setup (a file from the backup folder or a WebDAV
 * folder, or a small one uploaded).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Services } from '../http/app.js';
import { badRequest, HttpProblem } from '../http/helpers.js';
import { SECRET_MASK } from '../config/schema.js';
import type { ConnectionTestResult, WebDavCredentials } from '../../shared/api.js';
import { audit } from '../access/context.js';
import { BACKUP_NAME, backupDir, listBackups } from '../backup/backup.js';
import { BackupPasswordError } from '../backup/crypto.js';
import { pendingRestore, stageRestore, type StagedRestore } from '../backup/restore.js';
import { BackupRunningError, BackupService } from '../backup/service.js';
import { downloadBackup, webdavTarget } from '../backup/targets.js';
import type { WebDavTarget } from '../backup/webdav.js';
import { requestRestart } from '../restart.js';
import { describeError } from '../util/http.js';

/** Largest backup that may be uploaded in the browser; larger ones go into the backup folder. */
export const RESTORE_UPLOAD_LIMIT = 1024 * 1024 * 1024;

const webdavBody = z.object({
  url: z.string().trim().min(1).max(2000),
  username: z.string().max(500).default(''),
  password: z.string().max(1000).optional(),
});

const origin = (url: string) => {
  try {
    return new URL(url.trim()).origin.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
};

export const backupRoutes =
  ({ ctx }: Services): FastifyPluginAsync =>
  async (fastify) => {
    const app = fastify.withTypeProvider<ZodTypeProvider>();
    const service = new BackupService(ctx);
    fastify.addHook('onReady', async () => service.start());
    fastify.addHook('onClose', async () => {
      service.stop();
      // A backup that runs keeps its files and the store: let it end.
      await service.current?.catch(() => undefined);
    });

    app.get('/api/backup', { config: { auth: 'session' } }, async () => service.status());

    /**
     * A WebDAV target of the request. Without a password the stored one is used, but only for the
     * server it belongs to: otherwise whoever reaches the form could send it to a server of their choice.
     */
    const webdavOf = (c: WebDavCredentials): WebDavTarget => {
      const stored = ctx.cfg.backup.webdav;
      const entered = c.password && c.password !== SECRET_MASK ? c.password : '';
      const password = entered || (stored.password && origin(c.url) === origin(stored.url) ? stored.password : '');
      try {
        return webdavTarget({ url: c.url, username: c.username, password });
      } catch (err) {
        throw badRequest(describeError(err));
      }
    };

    app.post('/api/backup/webdav/test', { config: { auth: 'session' }, schema: { body: webdavBody } }, async (req): Promise<ConnectionTestResult> => {
      let target: WebDavTarget;
      try {
        target = webdavOf(req.body);
      } catch (err) {
        return { ok: false, message: err instanceof HttpProblem ? err.message : describeError(err) };
      }
      try {
        await target.test();
        const backups = await target.list();
        return { ok: true, message: `Connected: ${target.label} can be written (${backups.length} backup(s) there)`, details: { backups: backups.length } };
      } catch (err) {
        return { ok: false, message: describeError(err) };
      }
    });

    app.post('/api/backup/run', { config: { auth: 'session' } }, async (req, reply) => {
      const run = service.run('manual');
      run.catch(() => undefined);
      // Refused at once when one is already running; otherwise it runs on (the status shows it).
      const early = await Promise.race([run.then(() => null, (err: unknown) => err), new Promise((r) => setTimeout(() => r(null), 50))]);
      if (early instanceof BackupRunningError) throw new HttpProblem(409, early.message);
      audit(ctx, req.access, 'backup.started');
      return reply.code(202).send({ started: true });
    });

    // ---------------------------------------------------------------- restore (fresh installation)

    /** Only an installation nobody has signed in to yet takes a backup. */
    const fresh = () => {
      if (ctx.repos.users.count() > 0)
        throw new HttpProblem(409, 'A backup can only be restored into a fresh installation (one without users)');
    };

    const restored = (staged: StagedRestore) => ({
      createdAt: staged.format.createdAt,
      version: staged.format.version,
      mode: staged.format.mode,
      documents: staged.manifest.documents,
      files: staged.manifest.files,
      environment: staged.manifest.environment,
      // In place after the restart: now, or by whoever runs the server.
      restart: requestRestart() ? 'now' : 'manual',
    });

    const stage = async (file: string, password: string | undefined) => {
      try {
        return await stageRestore({ dataDir: ctx.dataDir, file, password: password || undefined, version: ctx.version });
      } catch (err) {
        if (err instanceof BackupPasswordError) throw new HttpProblem(400, err.message, { code: 'backup_password' });
        throw badRequest(describeError(err));
      }
    };

    app.get('/api/setup/backups', { config: { auth: 'setup' } }, async () => {
      const dir = backupDir(ctx);
      const w = ctx.cfg.backup.webdav;
      return {
        dir,
        backups: await listBackups(dir),
        pending: Boolean(pendingRestore(ctx.dataDir)),
        uploadLimit: RESTORE_UPLOAD_LIMIT,
        webdav: { url: w.url, username: w.username, hasPassword: Boolean(w.password) },
      };
    });

    app.post('/api/setup/webdav/backups', { config: { auth: 'setup' }, schema: { body: webdavBody } }, async (req) => {
      fresh();
      const target = webdavOf(req.body);
      try {
        return { dir: target.label, backups: await target.list() };
      } catch (err) {
        throw badRequest(describeError(err));
      }
    });

    app.post(
      '/api/setup/restore',
      {
        config: { auth: 'setup' },
        schema: {
          body: z.object({ name: z.string().regex(BACKUP_NAME), password: z.string().max(1000).optional(), webdav: webdavBody.optional() }),
        },
      },
      async (req) => {
        fresh();
        if (req.body.webdav) {
          // Downloaded into the data folder, checked and unpacked like any other, then deleted.
          const target = webdavOf(req.body.webdav);
          let file: string;
          try {
            file = await downloadBackup(target, req.body.name, ctx.dataDir);
          } catch (err) {
            throw badRequest(describeError(err));
          }
          try {
            const staged = await stage(file, req.body.password);
            audit(ctx, req.access, 'backup.restore_prepared', `webdav:${req.body.name}`);
            return restored(staged);
          } finally {
            await fsp.rm(file, { force: true });
          }
        }
        // The file as the folder lists it: only a backup that is there, never a path from the request.
        const dir = backupDir(ctx);
        const found = (await listBackups(dir)).find((b) => b.name === req.body.name);
        if (!found) throw new HttpProblem(404, 'This backup is not in the backup folder');
        const staged = await stage(path.join(dir, found.name), req.body.password);
        audit(ctx, req.access, 'backup.restore_prepared', req.body.name);
        return restored(staged);
      },
    );

    app.post('/api/setup/restore/upload', { config: { auth: 'setup' } }, async (req: FastifyRequest) => {
      fresh();
      if (!req.isMultipart()) throw badRequest('Send the backup file in the multipart field "file"');
      const upload = path.join(ctx.dataDir, 'restore', `upload-${Date.now()}`);
      await fsp.mkdir(path.dirname(upload), { recursive: true });
      let password: string | undefined;
      let received = false;
      try {
        for await (const part of req.parts({ limits: { fileSize: RESTORE_UPLOAD_LIMIT, files: 1 } })) {
          if (part.type === 'field') {
            if (part.fieldname === 'password') password = String(part.value);
            continue;
          }
          await pipeline(part.file, fs.createWriteStream(upload, { mode: 0o600 }));
          if (part.file.truncated)
            throw new HttpProblem(413, 'This backup is too large to upload here: put it into the backup folder and choose it there');
          received = true;
        }
        if (!received) throw badRequest('Send the backup file in the multipart field "file"');
        const staged = await stage(upload, password);
        audit(ctx, req.access, 'backup.restore_prepared', 'upload');
        return restored(staged);
      } catch (err) {
        if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE')
          throw new HttpProblem(413, 'This backup is too large to upload here: put it into the backup folder and choose it there');
        throw err;
      } finally {
        await fsp.rm(upload, { force: true });
      }
    });
  };
