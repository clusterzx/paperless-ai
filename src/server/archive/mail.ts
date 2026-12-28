/**
 * E-mail intake of the built-in archive (docs/standalone/ingest.md): the IMAP accounts of the
 * libraries are checked every few minutes; attachments that are documents (PDF, images, text, Office
 * documents with the converter) of new messages are stored – and, when a rule says so, the e-mail
 * itself (.eml). Rules per account add tags, store without analysis or ignore messages by sender /
 * subject. Every attachment has its own intake reference (account, UIDVALIDITY, UID, part), so a
 * message is never stored twice, also when it is fetched again after a crash.
 */
import { ImapFlow } from 'imapflow';
import { simpleParser, type Attachment, type ParsedMail } from 'mailparser';
import type { LocalBackend } from './backend.js';
import { imageSize } from './files.js';
import { detectType, extensionFor, kindOf } from './formats.js';
import { SYSTEM_SCOPE } from '../access/scope.js';
import { open as openSecret, seal } from '../util/secretBox.js';
import { describeError } from '../util/http.js';
import { isTemporary } from '../util/temporary.js';
import { globMatch } from '../util/patterns.js';
import { tellAdmins } from '../adminNotice.js';
import { OAuthError, PROVIDERS, refreshTokens, type OAuthProvider, type OAuthTokens } from './mailOAuth.js';
import { logger } from '../logger.js';

const log = logger.child({ module: 'mail' });

export interface MailRule {
  /** Sender address or name contains this (case-insensitive). */
  from?: string;
  /** Subject contains this. */
  subject?: string;
  tags?: string[];
  /** Store, but do not run the AI analysis. */
  skipAnalysis?: boolean;
  /** Ignore matching messages. */
  ignore?: boolean;
  /** Store into this library instead of the account's (one mailbox for several libraries). */
  libraryId?: number;
  /** Store the e-mail itself (.eml): never (default), only without an attachment that is a document, always. */
  storeMail?: 'never' | 'no_attachments' | 'always';
  /** Only the attachments with such a file name (`*.pdf`, `scan*`); none: all. */
  attachmentNames?: string[];
}

export interface MailAccountRow {
  id: number;
  library_id: number;
  name: string;
  host: string;
  port: number;
  security: 'tls' | 'starttls' | 'none';
  username: string;
  /** Empty for accounts that sign in with OAuth. */
  password_enc: string;
  /** How the account signs in: a password, or OAuth with Microsoft or Google (XOAUTH2). */
  auth: 'password' | OAuthProvider;
  /** The OAuth tokens (sealed JSON) once the account is connected. */
  oauth_enc: string | null;
  folders: string;
  rules: string;
  after: 'seen' | 'move' | 'delete' | 'leave';
  after_folder: string | null;
  /** A label (Gmail) or IMAP keyword added to processed messages, besides `after`. */
  after_label: string | null;
  state: string;
  last_error: string | null;
  last_checked_at: number | null;
  enabled: number;
  /** 1: the first check of a folder skips the messages already there. */
  skip_existing: number;
}

/** The part of an IMAP client the watcher needs (imapflow; a fake in tests). */
export interface MailClient {
  connect(): Promise<void>;
  mailboxOpen(
    path: string,
    options?: { readOnly?: boolean },
  ): Promise<{ uidValidity: bigint | number; exists: number; uidNext?: number }>;
  search(query: { uid: string }, options: { uid: true }): Promise<number[] | false | undefined>;
  fetchOne(uid: string, query: { source: true }, options: { uid: true }): Promise<{ source?: Buffer } | false>;
  /** `useLabels`: Gmail labels (X-GM-LABELS) instead of flags. */
  messageFlagsAdd(uid: string, flags: string[], options: { uid: true; useLabels?: boolean }): Promise<boolean>;
  messageMove(uid: string, destination: string, options: { uid: true }): Promise<unknown>;
  messageDelete(uid: string, options: { uid: true }): Promise<boolean>;
  list(): Promise<{ path: string }[]>;
  logout(): Promise<void>;
  /** What the server announced after connecting (imapflow: e.g. MOVE, UIDPLUS). */
  capabilities?: Map<string, boolean | number>;
  /** imapflow: false once the connection is lost. */
  usable?: boolean;
}

/** How far a folder was read, and the messages before that which failed, with their attempts. */
interface FolderState {
  uidValidity: string;
  lastUid: number;
  failed?: Record<string, number>;
}

/** A message that fails this often (one attempt per check) is left alone. */
const MAX_ATTEMPTS = 20;

/**
 * How a processed message can be removed from its folder without touching any other message.
 * Deleting ends with EXPUNGE; only `UID EXPUNGE` (UIDPLUS) is limited to the one message – a plain
 * EXPUNGE also removes every message another mail client flagged \Deleted and has not purged yet.
 * Moving is safe with MOVE, or with UIDPLUS (copy, then remove just that message).
 */
export function safeRemoval(client: Pick<MailClient, 'capabilities'>): { move: boolean; delete: boolean } {
  const caps = client.capabilities ?? new Map();
  return { move: caps.has('MOVE') || caps.has('UIDPLUS'), delete: caps.has('UIDPLUS') };
}

/** How a client signs in: a password, or an OAuth access token (XOAUTH2). */
export interface MailLogin {
  host: string;
  port: number;
  security: MailAccountRow['security'];
  username: string;
  password?: string;
  accessToken?: string;
}

export type MailClientFactory = (account: MailLogin) => MailClient;

export const imapClient: MailClientFactory = (a) => {
  const client = new ImapFlow({
    host: a.host,
    port: a.port,
    secure: a.security === 'tls',
    doSTARTTLS: a.security === 'starttls' ? true : a.security === 'none' ? false : undefined,
    auth: a.accessToken ? { user: a.username, accessToken: a.accessToken } : { user: a.username, pass: a.password ?? '' },
    logger: false,
    connectionTimeout: 30_000,
  });
  // ImapFlow can emit errors outside the awaited commands.
  client.on('error', (err) => log.warn({ err }, 'IMAP connection error'));
  return client as unknown as MailClient;
};

const MAX_PER_RUN = 200;
/** An access token is renewed when it ends within this time. */
const RENEW_BEFORE_MS = 2 * 60_000;

/**
 * Whether an image attachment is decoration of the mail rather than a document: logos, icons,
 * avatars, signatures, banners and tracking pixels. Mail clients do not mark them reliably
 * (Outlook, for one, turns embedded pictures into "Unnamed attachment 00044.png" attachments),
 * so the size of the picture decides:
 * - smaller than a readable page (longer side < 700 px or shorter side < 250 px): decoration;
 * - part of the HTML text (multipart/related): decoration unless it is as large as a photo or scan
 *   (longer side >= 1500 px). Photos sent from phones are "inline" but not related, so they stay.
 * Without sharp the dimensions are unknown: embedded pictures below 200 KB and any below 10 KB.
 */
export async function isMailDecoration(
  att: Pick<Attachment, 'content' | 'size' | 'contentDisposition' | 'related'>,
): Promise<boolean> {
  const dims = await imageSize(att.content);
  if (!dims) return att.size < 10_000 || ((att.related || att.contentDisposition === 'inline') && att.size < 200_000);
  const long = Math.max(dims.width, dims.height);
  const short = Math.min(dims.width, dims.height);
  if (long < 700 || short < 250) return true;
  return Boolean(att.related) && long < 1500;
}

export interface MailCheckResult {
  messages: number;
  stored: number;
  duplicates: number;
  ignored: number;
  errors: string[];
}

export class MailWatcher {
  private timer: NodeJS.Timeout | null = null;
  /** The first check shortly after the start. */
  private first: NodeJS.Timeout | null = null;
  private running: Promise<unknown> | null = null;
  private lastRunAt = 0;
  /** Replaced by tests. */
  clientFactory: MailClientFactory = imapClient;
  /** Renewals of access tokens under way (one per account, also when checks overlap). */
  private renewing = new Map<number, Promise<string>>();

  constructor(private readonly backend: LocalBackend) {}

  private get ctx() {
    return this.backend.ctx;
  }

  start(): void {
    if (this.timer || process.env.PAPERLESS_AI_NO_WATCHERS === '1') return;
    // A tick every minute checks once the interval (Settings → Archive & connection) has passed, so a changed
    // interval applies right away instead of after the old one.
    this.timer = setInterval(() => {
      if (this.due()) this.checkInBackground();
    }, 60_000);
    this.timer.unref();
    this.first = setTimeout(() => {
      this.first = null;
      this.checkInBackground();
    }, 15_000);
    this.first.unref();
  }

  /** A check of the timers: a failure (e.g. the database already closed) is logged, not thrown. */
  private checkInBackground(): void {
    this.checkAll().catch((err: unknown) => log.warn(`E-mail check: ${describeError(err)}`));
  }

  /** Whether the next automatic check is due (a few seconds early, so timer drift skips no tick). */
  due(now = Date.now()): boolean {
    return now - this.lastRunAt >= this.ctx.cfg.archive.builtin.mailPollMinutes * 60_000 - 5_000;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    // Also the first check: stopped within 15 s of the start, it would run on a closed database.
    if (this.first) clearTimeout(this.first);
    this.timer = this.first = null;
  }

  password(row: Pick<MailAccountRow, 'password_enc'>): string {
    const p = openSecret(row.password_enc, this.ctx.cfg.security.jwtSecret, 'mail');
    if (p === null) throw new Error('The stored password cannot be read (the instance secret changed) – enter it again');
    return p;
  }

  sealPassword(password: string): string {
    return seal(password, this.ctx.cfg.security.jwtSecret, 'mail');
  }

  /** The OAuth tokens of an account (null: not connected, or the instance secret changed). */
  tokens(row: Pick<MailAccountRow, 'oauth_enc'>): OAuthTokens | null {
    if (!row.oauth_enc) return null;
    const json = openSecret(row.oauth_enc, this.ctx.cfg.security.jwtSecret, 'mail-oauth');
    if (json === null) return null;
    try {
      return JSON.parse(json) as OAuthTokens;
    } catch {
      return null;
    }
  }

  /** Keep the tokens of a connected account (sealed with the instance secret). */
  storeTokens(accountId: number, tokens: OAuthTokens): void {
    this.ctx.db
      .prepare('UPDATE intake_mail_accounts SET oauth_enc = ? WHERE id = ?')
      .run(seal(JSON.stringify(tokens), this.ctx.cfg.security.jwtSecret, 'mail-oauth'), accountId);
  }

  /** How an account signs in now: its password, or a valid access token (renewed when it is about to end). */
  async login(row: MailAccountRow): Promise<MailLogin> {
    const base = { host: row.host, port: row.port, security: row.security, username: row.username };
    if (row.auth !== 'microsoft' && row.auth !== 'google') return { ...base, password: this.password(row) };
    return { ...base, accessToken: await this.accessToken(row) };
  }

  private async accessToken(row: MailAccountRow): Promise<string> {
    const label = PROVIDERS[row.auth as OAuthProvider].label;
    const tokens = this.tokens(row);
    if (!tokens) throw new Error(`Not connected – sign in with ${label} (Libraries → E-mail accounts → Connect)`);
    if (tokens.expiresAt - Date.now() > RENEW_BEFORE_MS) return tokens.accessToken;
    const pending = this.renewing.get(row.id);
    if (pending) return pending;
    const renew = (async () => {
      try {
        const next = await refreshTokens(this.ctx.cfg, row.auth as OAuthProvider, tokens.refreshToken);
        this.storeTokens(row.id, { ...next, email: next.email ?? tokens.email });
        return next.accessToken;
      } catch (err) {
        if (err instanceof OAuthError && err.signInAgain)
          throw new Error(`The sign-in with ${label} has ended or was revoked – connect the account again (${err.message})`, {
            cause: err,
          });
        throw err;
      }
    })();
    this.renewing.set(row.id, renew);
    try {
      return await renew;
    } finally {
      this.renewing.delete(row.id);
    }
  }

  /** Enabled accounts of libraries that exist (not deleted). */
  accounts(): MailAccountRow[] {
    return this.ctx.db
      .prepare(
        'SELECT a.* FROM intake_mail_accounts a JOIN libraries l ON l.id = a.library_id AND l.deleted_at IS NULL WHERE a.enabled = 1 ORDER BY a.id',
      )
      .all() as MailAccountRow[];
  }

  /** Check all enabled accounts (one run at a time). */
  async checkAll(): Promise<void> {
    if (this.running) return;
    this.lastRunAt = Date.now();
    const run = (async () => {
      for (const a of this.accounts()) await this.check(a.id).catch(() => undefined);
    })();
    this.running = run;
    try {
      await run;
    } finally {
      this.running = null;
    }
  }

  /** Test the connection of (unsaved) account settings: the folders on success. */
  async test(a: MailLogin): Promise<string[]> {
    const client = this.clientFactory(a);
    await client.connect();
    try {
      return (await client.list()).map((f) => f.path);
    } finally {
      await client.logout().catch(() => undefined);
    }
  }

  async check(accountId: number): Promise<MailCheckResult> {
    const row = this.ctx.db.prepare('SELECT * FROM intake_mail_accounts WHERE id = ?').get(accountId) as
      MailAccountRow | undefined;
    const result: MailCheckResult = { messages: 0, stored: 0, duplicates: 0, ignored: 0, errors: [] };
    if (!row) return result;
    const state = JSON.parse(row.state || '{}') as Record<string, FolderState>;
    let client: MailClient | null = null;
    try {
      client = this.clientFactory(await this.login(row));
      await client.connect();
      const safe = safeRemoval(client);
      if (row.after === 'move' && !safe.move) {
        result.errors.push(
          'The mail server cannot move a single message (no MOVE or UIDPLUS) – processed messages are only marked as read',
        );
      }
      // As Paperless-ngx's "tag" action: a label in Gmail (X-GM-EXT-1), an IMAP keyword elsewhere.
      const labels = Boolean(client.capabilities?.has('X-GM-EXT-1'));
      // Never a system flag, also not from an account stored before this was checked.
      const label = row.after_label && !row.after_label.startsWith('\\') ? row.after_label : null;
      let labelRefused = false;
      const rules = JSON.parse(row.rules || '[]') as MailRule[];
      for (const folder of JSON.parse(row.folders || '["INBOX"]') as string[]) {
        // "Leave untouched": opened read-only (EXAMINE), so the server keeps \Seen and \Recent and mail
        // apps still announce the message; the remembered last UID keeps it from being read twice.
        // A label needs the folder writable (SELECT, which clears \Recent); the message is still read
        // without becoming \Seen.
        const box = await client.mailboxOpen(folder, { readOnly: row.after === 'leave' && !label });
        const validity = String(box.uidValidity);
        const prev = state[folder];
        // "Only new e-mails": the first look at a folder remembers where it ends and reads nothing.
        if (!prev && row.skip_existing) {
          const last = box.uidNext
            ? box.uidNext - 1
            : Math.max(0, ...(((await client.search({ uid: '1:*' }, { uid: true })) || []) as number[]));
          state[folder] = { uidValidity: validity, lastUid: last };
          continue;
        }
        // A new UIDVALIDITY means the folder was rebuilt: start over (the intake references prevent duplicates).
        const same = prev && prev.uidValidity === validity;
        const after = same ? prev.lastUid : 0;
        const failed: Record<string, number> = same ? { ...prev.failed } : {};
        let last = after;
        /** The message is dealt with (or noted as failed): the next check starts after it. */
        const done = (uid: number) => {
          last = Math.max(last, uid);
          state[folder] = {
            uidValidity: validity,
            lastUid: last,
            ...(Object.keys(failed).length ? { failed: { ...failed } } : {}),
          };
        };
        const fresh = ((await client.search({ uid: `${after + 1}:*` }, { uid: true })) || [])
          .filter((u) => u > after)
          .sort((x, y) => x - y)
          .slice(0, MAX_PER_RUN);
        // First the messages that failed before.
        for (const uid of [...Object.keys(failed).map(Number), ...fresh]) {
          result.messages++;
          try {
            const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
            if (!msg || !msg.source) {
              delete failed[uid]; // deleted or moved meanwhile
              done(uid);
              continue;
            }
            const outcome = await this.storeMessage(
              row,
              rules,
              msg.source,
              await simpleParser(msg.source),
              `${row.id}:${folder}:${validity}:${uid}`,
            );
            result.stored += outcome.stored;
            result.duplicates += outcome.duplicates;
            if (outcome.ignored) result.ignored++;
            // A refused attachment (too large, a type that is not accepted): the message stays as it
            // is – unread, in its folder – so nothing of it is lost; the account shows why.
            if (outcome.refused.length) {
              result.errors.push(`Message ${uid}: ${outcome.refused.join('; ')} – the message was left in the mailbox`);
            }
            // Done with the message: only when something was stored and nothing was refused (others stay as they are).
            else if (outcome.stored + outcome.duplicates > 0) {
              // The label first: a moved or deleted message is no longer in this folder.
              if (label && !(await client.messageFlagsAdd(String(uid), [label], { uid: true, useLabels: labels })))
                labelRefused = true;
              // Only this message is ever changed: without UIDPLUS a deletion is just the \Deleted
              // flag (the mail client purges it later) and a move falls back to marking it read.
              if (row.after === 'delete' && safe.delete) await client.messageDelete(String(uid), { uid: true });
              else if (row.after === 'delete') await client.messageFlagsAdd(String(uid), ['\\Seen', '\\Deleted'], { uid: true });
              else if (row.after === 'move' && row.after_folder && safe.move) {
                // The server refuses (e.g. the folder does not exist any more): the answer is false, no error.
                if (!(await client.messageMove(String(uid), row.after_folder, { uid: true })))
                  throw new Error(`stored, but it could not be moved to "${row.after_folder}" - does the folder exist?`);
              } else if (row.after !== 'leave') await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
            }
          } catch (err) {
            result.errors.push(`Message ${uid}: ${describeError(err)}`);
            log.warn(`E-mail account "${row.name}", ${folder} message ${uid}: ${describeError(err)}`);
            // Not the message's fault (a full disk, the connection is lost): from here again next time.
            if (isTemporary(err) || client.usable === false) break;
            // Else the messages after it do not wait for this one, it is tried again with every check.
            failed[uid] = (failed[uid] ?? 0) + 1;
            if (failed[uid] >= MAX_ATTEMPTS) {
              delete failed[uid];
              await tellAdmins(
                this.ctx,
                'An e-mail could not be stored',
                `Message ${uid} in the folder "${folder}" of the e-mail account "${row.name}" failed ${MAX_ATTEMPTS} times and is not tried again: ${describeError(err)}. It is still in the mailbox.`,
                '/inbox',
              );
            }
            done(uid);
            continue;
          }
          delete failed[uid];
          done(uid);
        }
      }
      // A keyword that is no IMAP atom (a space, an umlaut) or that the folder does not accept: never sent.
      if (labelRefused)
        result.errors.push(
          labels
            ? `Gmail did not add the label "${label}"`
            : `The mail server does not take "${label}" as a keyword (only letters, digits and a few signs, no spaces or umlauts; some servers take none of their own)`,
        );
      this.ctx.db
        .prepare('UPDATE intake_mail_accounts SET state = ?, last_error = ?, last_checked_at = ? WHERE id = ?')
        .run(JSON.stringify(state), result.errors[0] ?? null, Date.now(), row.id);
      if (result.stored) log.info(`E-mail account "${row.name}": ${result.stored} document(s) stored`);
    } catch (err) {
      const message = describeError(err);
      result.errors.push(message);
      this.ctx.db
        .prepare('UPDATE intake_mail_accounts SET state = ?, last_error = ?, last_checked_at = ? WHERE id = ?')
        .run(JSON.stringify(state), message, Date.now(), row.id);
      log.warn(`E-mail account "${row.name}" could not be checked: ${message}`);
    } finally {
      await client?.logout().catch(() => undefined);
    }
    return result;
  }

  /**
   * Store the attachments of a message. A passing failure of one attachment throws (the message is
   * read again next time; attachments stored already are not stored twice); refused attachments are
   * returned, so the message is left in the mailbox.
   */
  private async storeMessage(
    row: MailAccountRow,
    rules: MailRule[],
    source: Buffer,
    mail: ParsedMail,
    ref: string,
  ): Promise<{ stored: number; duplicates: number; refused: string[]; ignored: boolean }> {
    const from = mail.from?.text ?? '';
    const subject = mail.subject ?? '';
    const rule = rules.find(
      (r) =>
        (!r.from || from.toLowerCase().includes(r.from.toLowerCase())) &&
        (!r.subject || subject.toLowerCase().includes(r.subject.toLowerCase())),
    );
    if (rule?.ignore) return { stored: 0, duplicates: 0, refused: [], ignored: true };
    // The library of the rule, as long as it exists; else the account's.
    const ruleLibrary = rule?.libraryId ? this.ctx.repos.libraries.get(rule.libraryId) : undefined;
    const libraryId = ruleLibrary && !ruleLibrary.deleted_at ? ruleLibrary.id : row.library_id;
    let stored = 0;
    let duplicates = 0;
    let documents = 0;
    const refused: string[] = [];
    const store = async (data: Buffer, filename: string, channelRef: string, title?: string) => {
      const res = await this.backend.ingest(SYSTEM_SCOPE, { data, filename }, 'mail', {
        libraryId,
        tags: rule?.tags,
        skipAnalysis: rule?.skipAnalysis,
        channelRef,
        title,
        context: { mail_from: from, mail_subject: subject },
      });
      if (res.status === 'stored') stored++;
      else if (res.status === 'duplicate') duplicates++;
      else if (res.status === 'failed')
        throw Object.assign(
          new Error(`"${filename}" could not be stored (${res.reason ?? 'unknown error'}) - tried again with the next check`),
          {
            status: res.temporary ? 503 : undefined,
          },
        );
      else refused.push(`"${filename}" was refused (${res.reason ?? 'not accepted'})`);
    };
    for (const [i, att] of mail.attachments.entries()) {
      const type = this.documentType(att);
      if (!type) continue;
      const filename = att.filename || `attachment-${i + 1}.${extensionFor(type)}`;
      // The rule takes only some attachments (Paperless-ngx's attachment filter): the others are no documents of it.
      const names = rule?.attachmentNames ?? [];
      if (names.length && !names.some((p) => globMatch(p, filename))) continue;
      // Logos, icons and signatures are no documents.
      if (type.startsWith('image/') && (await isMailDecoration(att))) continue;
      documents++;
      await store(att.content, filename, `${ref}:${i}`);
    }
    const storeMail = rule?.storeMail ?? 'never';
    if (storeMail === 'always' || (storeMail === 'no_attachments' && documents === 0)) {
      const printable = [...subject].filter((c) => c.charCodeAt(0) >= 32).join('');
      const name =
        printable
          .replace(/[\\/:*?"<>|]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120) || 'E-mail';
      await store(source, `${name}.eml`, `${ref}:mail`, subject.trim() || undefined);
    }
    return { stored, duplicates, refused, ignored: false };
  }

  /**
   * Whether an attachment is a document the archive takes: PDFs, images, text files with a name,
   * attached e-mails – Office documents only with the converter (otherwise they are left out, as
   * before, rather than refused). HTML parts and unknown files are no documents.
   */
  private documentType(att: Attachment): string | null {
    const type = detectType(att.content, att.filename ?? '');
    if (typeof type !== 'string') return null;
    const kind = kindOf(type);
    const ok =
      kind === 'pdf' ||
      kind === 'image' ||
      kind === 'mail' ||
      (kind === 'text' && Boolean(att.filename)) ||
      (kind === 'office' && this.backend.office.enabled);
    return ok ? type : null;
  }
}
