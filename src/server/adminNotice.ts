/**
 * Tell the administrators about a problem of the instance: in the app, and by e-mail when SMTP is set
 * up. Every step stands for itself - with a damaged database the notification may not be stored,
 * the e-mail still goes out (#1188). Never throws.
 */
import type { AppContext } from './context.js';
import { logger } from './logger.js';
import { describeError } from './util/http.js';
import { sendMail, smtpConfigured } from './workflows/notify.js';

const log = logger.child({ module: 'admin-notice' });

export async function tellAdmins(ctx: AppContext, title: string, message: string, link: string): Promise<void> {
  let admins: ReturnType<AppContext['repos']['users']['list']> = [];
  try {
    admins = ctx.repos.users.list().filter((u) => u.role === 'admin' && !u.disabled_at);
  } catch (err) {
    log.warn(`Could not list administrators to report "${title}": ${describeError(err)}`);
  }
  for (const a of admins) {
    try {
      ctx.repos.notifications.add(a.id, { title, body: message, link });
    } catch (err) {
      log.warn(`Could not store notification for user #${a.id}: ${describeError(err)}`);
    }
  }
  const to = admins.map((a) => a.email).filter((e): e is string => Boolean(e));
  if (!to.length || !smtpConfigured(ctx)) return;
  try {
    await sendMail(ctx, to, `Paperless-AI: ${title}`, `${title}:\n\n${message}`);
  } catch (err) {
    log.warn(`Could not e-mail administrators about "${title}": ${describeError(err)}`);
  }
}
