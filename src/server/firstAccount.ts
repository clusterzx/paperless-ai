/**
 * The first account without the setup wizard: PAPERLESS_AI_ADMIN_USERNAME with
 * PAPERLESS_AI_ADMIN_PASSWORD (or PAPERLESS_AI_ADMIN_PASSWORD_FILE) creates the administrator at the
 * start, so that an installation configured by environment variables comes up without a browser
 * (#1088). Only an installation without users gets the account; an existing account is never changed.
 *
 * The setup counts as completed only when the archive mode, the AI provider and – in companion mode –
 * the Paperless-ngx URL and token come from the environment as well. Otherwise only the account is
 * created, and the administrator signs in and finishes the wizard.
 */
import fs from 'node:fs';
import type { AppContext } from './context.js';
import { hashPassword, validatePassword } from './auth.js';
import { aiConfigProblem } from './ai/factory.js';
import { passwordLoginAllowed } from './oidc.js';
import { discardSetupCode } from './setupCode.js';
import { testAiConnection, testPaperlessConnection } from './routes/connectionTests.js';
import { logger } from './logger.js';

const log = logger.child({ module: 'setup' });

type Env = Record<string, string | undefined>;

export interface AdminFromEnvResult {
  /** The account was created at this start. */
  created: boolean;
  /** The setup was marked as completed at this start (everything else came from the environment too). */
  setupCompleted: boolean;
}

const NOTHING: AdminFromEnvResult = { created: false, setupCompleted: false };

/** The password from PAPERLESS_AI_ADMIN_PASSWORD or the file named by PAPERLESS_AI_ADMIN_PASSWORD_FILE. */
function adminPassword(env: Env): { password?: string; problem?: string } {
  const plain = env.PAPERLESS_AI_ADMIN_PASSWORD;
  const file = env.PAPERLESS_AI_ADMIN_PASSWORD_FILE?.trim();
  if (plain && file) return { problem: 'set PAPERLESS_AI_ADMIN_PASSWORD or PAPERLESS_AI_ADMIN_PASSWORD_FILE, not both' };
  if (file) {
    try {
      // A trailing line break comes from editors and `echo`, it is not part of the password.
      return { password: fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '') };
    } catch (err) {
      return { problem: `cannot read PAPERLESS_AI_ADMIN_PASSWORD_FILE (${(err as NodeJS.ErrnoException).code ?? String(err)})` };
    }
  }
  return { password: plain || undefined };
}

/** The settings the wizard asks for all come from environment variables. */
function setupFromEnvComplete(ctx: AppContext): boolean {
  const locked = ctx.config.lockedPaths;
  const cfg = ctx.cfg;
  if (!locked['archive.mode'] || !locked['ai.provider'] || aiConfigProblem(cfg.ai) !== null) return false;
  if (cfg.archive.mode === 'builtin') return true;
  return Boolean(locked['paperless.url'] && locked['paperless.token'] && ctx.paperlessConfigured());
}

/** The first account owns the libraries of the built-in archive that have no owner yet. */
export function claimUnownedLibraries(ctx: AppContext, userId: number): void {
  if (ctx.archiveMode() !== 'builtin') return;
  ctx.archive(); // creates the first library if there is none yet
  for (const lib of ctx.repos.libraries.list())
    if (!ctx.repos.libraries.owners(lib.id).length) ctx.repos.libraries.setMember(lib.id, 'user', userId, 'owner');
}

/** Create the first administrator from PAPERLESS_AI_ADMIN_* when the installation has no users. */
export async function createAdminFromEnv(ctx: AppContext, env: Env = process.env): Promise<AdminFromEnvResult> {
  const username = env.PAPERLESS_AI_ADMIN_USERNAME?.trim();
  const { password, problem } = adminPassword(env);
  if (!username && !password && !problem) return NOTHING;

  if (ctx.repos.users.count() > 0) {
    log.info('PAPERLESS_AI_ADMIN_USERNAME is set, but accounts exist already – the variables are ignored');
    return NOTHING;
  }
  if (problem) {
    log.error(`First account not created: ${problem}`);
    return NOTHING;
  }
  if (!username || !password) {
    log.error(
      'First account not created: PAPERLESS_AI_ADMIN_USERNAME and a password (PAPERLESS_AI_ADMIN_PASSWORD or _FILE) are both needed',
    );
    return NOTHING;
  }
  if (username.length > 100) {
    log.error('First account not created: PAPERLESS_AI_ADMIN_USERNAME is longer than 100 characters');
    return NOTHING;
  }
  if (!passwordLoginAllowed(ctx.cfg)) {
    log.error(
      'First account not created: sign-in is single sign-on only (PASSWORD_LOGIN=false) – the first account comes from single sign-on',
    );
    return NOTHING;
  }
  const invalid = validatePassword(password);
  if (invalid) {
    log.error(`First account not created: ${invalid} (PAPERLESS_AI_ADMIN_PASSWORD)`);
    return NOTHING;
  }

  const hash = await hashPassword(password);
  // Nothing else runs yet at the start, but stay on the safe side like the setup does.
  if (ctx.repos.users.count() > 0) return NOTHING;
  const id = ctx.repos.users.create(username, hash, 'admin');
  discardSetupCode(ctx);
  log.info(`Created the administrator "${username}" from PAPERLESS_AI_ADMIN_USERNAME`);

  let setupCompleted = false;
  if (!ctx.cfg.setupCompleted && setupFromEnvComplete(ctx)) {
    ctx.config.update({ setupCompleted: true });
    setupCompleted = true;
    log.info(
      `Setup completed from environment variables (${ctx.archiveMode() === 'builtin' ? 'built-in archive' : 'with Paperless-ngx'})`,
    );
    const { automatic, onlyTagged } = ctx.cfg.processing;
    if (ctx.archiveMode() !== 'builtin' && automatic && !onlyTagged) {
      // The wizard is where people decide this; the defaults process the whole archive.
      log.warn(
        'Automatic processing is on: the AI starts on all documents of Paperless-ngx now – ' +
          'set DISABLE_AUTOMATIC_PROCESSING, or PROCESS_PREDEFINED_DOCUMENTS with TAGS, to limit it',
      );
    }
  } else if (!ctx.cfg.setupCompleted) {
    log.info(`Sign in as "${username}" to finish the setup – archive and AI provider are not all set by environment variables`);
  }
  if (ctx.cfg.setupCompleted) claimUnownedLibraries(ctx, id);
  return { created: true, setupCompleted };
}

/**
 * The wizard tests the connections before it completes the setup. Without it, check them once after
 * the start and say clearly in the log when one fails (it does not stop the start).
 */
export async function warnOnFailedConnections(ctx: AppContext): Promise<string[]> {
  const warnings: string[] = [];
  if (ctx.archiveMode() !== 'builtin') {
    const pl = await testPaperlessConnection(ctx.cfg.paperless.url, ctx.cfg.paperless.token);
    if (!pl.ok)
      warnings.push(
        `Cannot reach Paperless-ngx at ${ctx.cfg.paperless.url}: ${pl.message} – check PAPERLESS_API_URL and PAPERLESS_API_TOKEN`,
      );
  }
  const ai = await testAiConnection(ctx, ctx.cfg.ai, { trusted: true });
  if (!ai.ok)
    warnings.push(`The AI provider (${ctx.cfg.ai.provider}) does not answer: ${ai.message} – check its environment variables`);
  for (const w of warnings) log.warn(w);
  return warnings;
}
