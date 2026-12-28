/**
 * Paperless-AI entry point.
 */
import { announceSetupCode } from './setupCode.js';
import './env.js';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AppContext } from './context.js';
import { buildApp } from './http/app.js';
import { ProcessingEngine } from './processing/engine.js';
import { RagService } from './rag/service.js';
import { OcrService } from './ocr/service.js';
import { logger } from './logger.js';
import { resetTwoFactorFromEnv } from './twoFactor.js';
import { createAdminFromEnv, warnOnFailedConnections } from './firstAccount.js';
import { wireDocumentEvents } from './wiring.js';
import { WorkflowEngine } from './workflows/engine.js';
import { tellAdmins } from './adminNotice.js';
import { applyPendingRestore, reportRestore, RestoreFailedError, type StagedRestore } from './backup/restore.js';
import { onRestartRequest } from './restart.js';
import { removeLeftoverUploads } from './util/leftovers.js';

const log = logger.child({ module: 'main' });

interface Running {
  stop(): Promise<void>;
}

interface Restored {
  staged: StagedRestore | null;
  /** Why a restore was given up; the instance starts as it was. */
  failed?: string;
}

/** A backup that was checked and unpacked goes in place before the database is opened (#1076). */
async function putBackupInPlace(dataDir: string): Promise<Restored> {
  try {
    return { staged: await applyPendingRestore(dataDir) };
  } catch (err) {
    if (!(err instanceof RestoreFailedError)) throw err;
    log.error(`The backup was not restored: ${err.message}`);
    return { staged: null, failed: err.message };
  }
}

/** Start the services and the web server on `dataDir`; `stop` ends them again (also for a restart). */
async function boot(dataDir: string, root: string, here: string, restored: Restored): Promise<Running> {
  const port = Number(process.env.PAPERLESS_AI_PORT ?? process.env.PORT ?? 3000);
  const host = process.env.PAPERLESS_AI_HOST ?? '0.0.0.0';

  const ctx = new AppContext({ dataDir });
  log.info(`Paperless-AI ${ctx.version} starting (data directory: ${dataDir})`);
  if (restored.staged) reportRestore(ctx, restored.staged);
  if (restored.failed)
    void tellAdmins(
      ctx,
      'The backup was not restored',
      `${restored.failed}. Nothing was changed. Make room on the disk and restore the backup again.`,
      '/settings?tab=backup',
    );
  removeLeftoverUploads(dataDir);
  resetTwoFactorFromEnv(ctx);
  const fromEnv = await createAdminFromEnv(ctx);

  const ocr = new OcrService(ctx);
  const engine = new ProcessingEngine(ctx, ocr);
  const rag = new RagService(ctx);
  // Also keeps the search index fresh once the AI has changed documents (the queue is idle).
  wireDocumentEvents(ctx, { rag, ocr, engine });
  const workflows = new WorkflowEngine(ctx, engine);
  engine.workflows = workflows;
  if (ctx.cfg.ocr.enabled && !(await ocr.canRead())) {
    log.warn('OCR is enabled, but its libraries are not installed (onnxruntime-node, sharp, @hyzyla/pdfium) - OCR is skipped');
  }

  const staticCandidates = [path.join(root, 'dist', 'public'), path.join(here, '..', 'public')];
  const staticDir = staticCandidates.find((d) => fs.existsSync(path.join(d, 'index.html')));
  const app = await buildApp({ ctx, engine, rag, ocr, workflows }, { staticDir });

  await app.listen({ port, host });
  log.info(`Web interface available on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  if (ctx.needsSetup()) log.info('Setup required - open the web interface to configure Paperless-AI');
  announceSetupCode(ctx);
  // The wizard would have tested the connections; report a failure in the log instead (in the background).
  if (fromEnv.setupCompleted) void warnOnFailedConnections(ctx).catch((err) => log.warn({ err }, 'Connection check failed'));

  workflows.start();
  engine.start();
  rag.start();

  return {
    async stop() {
      await app.close();
      await Promise.all([engine.stop(), rag.stop(), workflows.stop()]);
      await ocr.stop();
      ctx.close();
    },
  };
}

async function main(): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, '..', '..');
  const dataDir = path.resolve(process.env.PAPERLESS_AI_DATA_DIR ?? path.join(process.cwd(), 'data'));

  let running = await boot(dataDir, root, here, await putBackupInPlace(dataDir));

  let busy = false;
  onRestartRequest(async () => {
    if (busy) return;
    busy = true;
    try {
      log.info('Restarting to put the restored backup in place');
      await running.stop();
      running = await boot(dataDir, root, here, await putBackupInPlace(dataDir));
    } catch (err) {
      logger.fatal({ err }, 'Restart failed - start Paperless-AI again');
      process.exit(1);
    } finally {
      busy = false;
    }
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`Received ${signal}, shutting down…`);
    const force = setTimeout(() => process.exit(1), 20_000);
    force.unref();
    try {
      await running.stop();
    } catch (err) {
      log.error({ err }, 'Error during shutdown');
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => log.error({ err: reason }, 'Unhandled promise rejection'));
}

main().catch((err) => {
  logger.fatal({ err }, 'Failed to start Paperless-AI');
  process.exit(1);
});
