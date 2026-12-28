/**
 * E-mail intake with a fake IMAP server: attachments are stored once (also when a message is
 * fetched again), rules add tags / skip the analysis / ignore senders, messages are marked or
 * moved afterwards, and the password is stored encrypted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ImapFlow } from 'imapflow';
import { createHarness, type Harness } from '../helpers/appHarness.js';
import { makePdf } from '../helpers/pdf.js';
import { FakeOfficeEngine, makeDocx } from '../helpers/office.js';
import type { LocalBackend } from '../../src/server/archive/backend.js';
import sharp from 'sharp';
import { imapClient, isMailDecoration, type MailClient } from '../../src/server/archive/mail.js';
import type { MailAccountInfo } from '../../src/shared/api.js';

interface FakeMessage {
  source: Buffer;
  flags: Set<string>;
  /** Gmail labels (X-GM-LABELS). */
  labels: Set<string>;
}

class FakeImap {
  folders = new Map<string, { uidValidity: number; messages: Map<number, FakeMessage> }>([
    ['INBOX', { uidValidity: 7, messages: new Map() }],
    ['Archived', { uidValidity: 9, messages: new Map() }],
  ]);
  logins: string[] = [];
  /** What the server announces; MOVE and UIDPLUS as most servers do. */
  caps = new Map<string, boolean | number>([
    ['MOVE', true],
    ['UIDPLUS', true],
  ]);
  /** The server refuses to move messages (the folder does not exist any more). */
  refuseMoves = false;
  private nextUid = 1;

  add(source: string, folder = 'INBOX', flags: string[] = []): number {
    const uid = this.nextUid++;
    this.folders.get(folder)!.messages.set(uid, { source: Buffer.from(source), flags: new Set(flags), labels: new Set() });
    return uid;
  }

  /** How each folder was opened last (true: EXAMINE, read-only). */
  readOnly = new Map<string, boolean>();

  /** Access tokens the server takes (XOAUTH2). */
  tokens = new Set<string>();

  client(login: { password?: string; accessToken?: string }): MailClient {
    let open = 'INBOX';
    let examined = false;
    const box = () => this.folders.get(open)!;
    // As a real server: in a folder opened with EXAMINE nothing can be changed.
    const writable = () => {
      if (examined) throw new Error('Mailbox is read-only (EXAMINE)');
    };
    return {
      connect: async () => {
        if (login.accessToken !== undefined) {
          if (!this.tokens.has(login.accessToken)) throw new Error('AUTHENTICATE failed');
          this.logins.push(`token:${login.accessToken}`);
          return;
        }
        if (login.password !== 'imap-secret') throw new Error('Authentication failed');
        this.logins.push(login.password);
      },
      mailboxOpen: async (path, options) => {
        open = path;
        examined = Boolean(options?.readOnly);
        this.readOnly.set(path, examined);
        return { uidValidity: BigInt(box().uidValidity), exists: box().messages.size };
      },
      search: async (q) => {
        const from = Number(q.uid.split(':')[0]);
        return [...box().messages.keys()].filter((u) => u >= from);
      },
      fetchOne: async (uid) => {
        const m = box().messages.get(Number(uid));
        return m ? { source: m.source } : false;
      },
      messageFlagsAdd: async (uid, flags, options) => {
        writable();
        const m = box().messages.get(Number(uid));
        // As imapflow: nothing is sent for a keyword that is no IMAP atom (a space).
        if (!m || (!options.useLabels && flags.some((f) => /\s/.test(f)))) return false;
        for (const f of flags) (options.useLabels ? m.labels : m.flags).add(f);
        return true;
      },
      messageMove: async (uid, dest) => {
        writable();
        // As imapflow: a refusal of the server is no error, only the answer false.
        if (this.refuseMoves) return false;
        const m = box().messages.get(Number(uid))!;
        box().messages.delete(Number(uid));
        this.folders.get(dest)!.messages.set(Number(uid), m);
        return true;
      },
      // As imapflow: without UIDPLUS the deletion ends with a plain EXPUNGE, which also removes
      // every other message flagged \Deleted.
      messageDelete: async (uid) => {
        writable();
        if (!this.caps.has('UIDPLUS'))
          for (const [u, m] of box().messages) if (m.flags.has('\\Deleted')) box().messages.delete(u);
        return box().messages.delete(Number(uid));
      },
      list: async () => [...this.folders.keys()].map((path) => ({ path })),
      logout: async () => undefined,
      capabilities: this.caps,
    };
  }
}

const image = (width: number, height: number, format: 'png' | 'jpeg' | 'gif' = 'png') =>
  sharp({ create: { width, height, channels: 3, background: '#f4f4f4' } })
    .toFormat(format)
    .toBuffer();

function message(opts: {
  from: string;
  subject: string;
  attachments: { name: string; data: Buffer; type: string; inline?: boolean }[];
}): string {
  const b = 'BOUNDARY42';
  const parts = [
    `From: ${opts.from}`,
    'To: archive@example.com',
    `Subject: ${opts.subject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Siehe Anhang.',
  ];
  for (const a of opts.attachments) {
    parts.push(
      `--${b}`,
      `Content-Type: ${a.type}; name="${a.name}"`,
      `Content-Disposition: ${a.inline ? 'inline' : 'attachment'}; filename="${a.name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      a.data.toString('base64').replace(/.{76}/g, '$&\r\n'),
    );
  }
  parts.push(`--${b}--`, '');
  return parts.join('\r\n');
}

it('installs an IMAP error listener before connecting', () => {
  const client = imapClient({ host: 'example.test', port: 993, security: 'tls', username: 'test' });
  expect(client).toBeInstanceOf(ImapFlow);
  if (client instanceof ImapFlow) expect(client.listenerCount('error')).toBeGreaterThan(0);
});

let h: Harness;
let imap: FakeImap;
let cookie: string;
beforeEach(async () => {
  h = await createHarness({ archive: 'builtin' });
  cookie = await h.login();
  imap = new FakeImap();
  (h.ctx.archive() as LocalBackend).mail.clientFactory = (a) => imap.client(a);
});
afterEach(() => h.close());

const local = () => h.ctx.archive() as LocalBackend;

describe('e-mail intake', () => {
  it('stores the e-mail itself when a rule says so – always, or only without an attachment that is a document', async () => {
    const lib = local().ensureDefaultLibrary();
    imap.add(message({ from: 'bank@example.com', subject: 'Kontoauszug März', attachments: [] }));
    imap.add(
      message({
        from: 'bank@example.com',
        subject: 'Rechnung',
        attachments: [{ name: 'r.pdf', data: makePdf([['Rechnung der Bank']]), type: 'application/pdf' }],
      }),
    );
    imap.add(
      message({
        from: 'verein@example.com',
        subject: 'Protokoll: Sitzung 3/2025',
        attachments: [{ name: 'p.pdf', data: makePdf([['Protokoll der Sitzung']]), type: 'application/pdf' }],
      }),
    );
    // An Office document without the converter is left out (not refused) – the e-mail is kept instead.
    imap.add(
      message({
        from: 'chef@example.com',
        subject: 'Vertrag',
        attachments: [
          {
            name: 'vertrag.docx',
            data: makeDocx(['Vertrag']),
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          },
        ],
      }),
    );
    const account = (
      await h.inject({
        method: 'POST',
        url: `/api/libraries/${lib}/intake/mail`,
        headers: { cookie },
        payload: {
          name: 'Post',
          host: 'h',
          username: 'u',
          password: 'imap-secret',
          rules: [
            { from: 'bank@', tags: ['Bank'], storeMail: 'no_attachments', skipAnalysis: true },
            { from: 'verein@', storeMail: 'always', skipAnalysis: true },
            { storeMail: 'no_attachments', skipAnalysis: true },
          ],
        },
      })
    ).json() as MailAccountInfo;
    expect(account.rules[0].storeMail).toBe('no_attachments');
    const check = await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } });
    expect(check.json()).toMatchObject({ messages: 4, stored: 5, errors: [] });
    const docs = h.ctx.db
      .prepare("SELECT id, title, original_filename, mime_type FROM lib_documents WHERE source = 'mail' ORDER BY id")
      .all() as { id: number; title: string; original_filename: string; mime_type: string }[];
    expect(docs.map((d) => [d.original_filename, d.title, d.mime_type])).toEqual([
      ['Kontoauszug März.eml', 'Kontoauszug März', 'message/rfc822'],
      ['r.pdf', 'r', 'application/pdf'],
      ['p.pdf', 'p', 'application/pdf'],
      ['Protokoll Sitzung 3 2025.eml', 'Protokoll: Sitzung 3/2025', 'message/rfc822'],
      ['Vertrag.eml', 'Vertrag', 'message/rfc822'],
    ]);
    const mail = await h.ctx.backend().getDocument(docs[0].id);
    expect(mail.content).toContain('From: bank@example.com');
    expect(mail.content).toContain('Siehe Anhang.');
    const meta = h.ctx.metadata(lib);
    await meta.snapshot(true);
    expect(mail.tags.map((t) => meta.tagName(t))).toEqual(['Bank']);
    // Read again (a rebuilt folder): nothing is stored twice.
    imap.folders.get('INBOX')!.uidValidity = 99;
    await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } });
    expect((h.ctx.db.prepare("SELECT COUNT(*) AS c FROM lib_documents WHERE source = 'mail'").get() as { c: number }).c).toBe(5);
  });

  it('does not wait for the PDF of an e-mail: the next messages and accounts go on, the PDF follows (#1161)', async () => {
    const lib = local().ensureDefaultLibrary();
    // LibreOffice hangs on the page of the e-mail until released.
    const fake = new FakeOfficeEngine();
    let release!: () => void;
    const hanging = new Promise<void>((resolve) => (release = resolve));
    const normal = fake.behave;
    fake.behave = async (call, ext, format) => {
      if (ext === 'html') await hanging;
      return normal(call, ext, format);
    };
    local().office.engineFactory = () => fake;
    h.ctx.config.update({ archive: { builtin: { office: { enabled: true } } } });
    imap.add(message({ from: 'stadtwerke@example.com', subject: 'Abschlag Januar', attachments: [] }));
    imap.add(
      message({
        from: 'bank@example.com',
        subject: 'Rechnung',
        attachments: [{ name: 'r.pdf', data: makePdf([['Rechnung der Bank']]), type: 'application/pdf' }],
      }),
    );
    const account = (
      await h.inject({
        method: 'POST',
        url: `/api/libraries/${lib}/intake/mail`,
        headers: { cookie },
        payload: { name: 'Post', host: 'h', username: 'u', password: 'imap-secret', rules: [{ storeMail: 'no_attachments', skipAnalysis: true }] },
      })
    ).json() as MailAccountInfo;
    const check = await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } });
    expect(check.json()).toMatchObject({ messages: 2, stored: 2, errors: [] });
    const [mail, pdf] = h.ctx.db
      .prepare("SELECT id, page_count FROM lib_documents WHERE source = 'mail' ORDER BY id")
      .all() as { id: number; page_count: number | null }[];
    // The e-mail is there with its text, the PDF is still being made.
    expect((await h.ctx.backend().getDocument(mail.id)).content).toContain('Siehe Anhang.');
    expect(mail.page_count).toBeNull();
    expect(local().fileRow(mail.id, 1, 'archive')).toBeUndefined();
    expect(pdf.page_count).toBe(1);
    expect(h.ctx.db.prepare('SELECT document_id, version FROM lib_pending_pdfs').all()).toEqual([{ document_id: mail.id, version: 1 }]);

    release();
    await local().pagePdfs.idle();
    expect(local().fileRow(mail.id, 1, 'archive')).toMatchObject({ mime_type: 'application/pdf', original_filename: 'Abschlag Januar.pdf', page_count: 1 });
    expect((h.ctx.db.prepare('SELECT page_count FROM lib_documents WHERE id = ?').get(mail.id) as { page_count: number }).page_count).toBe(1);
    expect(h.ctx.db.prepare('SELECT * FROM lib_pending_pdfs').all()).toEqual([]);
    expect(fake.calls.filter((c) => c.ext === 'html')).toHaveLength(1);
  });

  it('stores attachments once, applies rules and marks or moves the messages', async () => {
    const lib = local().ensureDefaultLibrary();
    const invoice = makePdf([['Rechnung 2024-11 der Stadtwerke']]);
    const u1 = imap.add(
      message({
        from: 'Stadtwerke <rechnung@stadtwerke.example>',
        subject: 'Ihre Rechnung',
        attachments: [{ name: 'rechnung.pdf', data: invoice, type: 'application/pdf' }],
      }),
    );
    const u2 = imap.add(
      message({
        from: 'newsletter@shop.example',
        subject: 'Angebote',
        attachments: [{ name: 'flyer.pdf', data: makePdf([['Angebote der Woche']]), type: 'application/pdf' }],
      }),
    );
    const u3 = imap.add(
      message({
        from: 'Oma <oma@example.com>',
        subject: 'Fotos',
        attachments: [{ name: 'logo.png', data: Buffer.from('89504e470d0a1a0a0000', 'hex'), type: 'image/png', inline: true }],
      }),
    );

    const created = await h.inject({
      method: 'POST',
      url: `/api/libraries/${lib}/intake/mail`,
      headers: { cookie },
      payload: {
        name: 'Familie',
        host: 'imap.example.com',
        username: 'archive@example.com',
        password: 'imap-secret',
        after: 'move',
        afterFolder: 'Archived',
        rules: [
          { from: 'newsletter@', ignore: true },
          { from: 'stadtwerke', tags: ['Strom'], skipAnalysis: true },
        ],
      },
    });
    expect(created.statusCode, created.body).toBe(200);
    const account = created.json() as MailAccountInfo;
    // The password is stored encrypted and never sent back.
    expect(created.body).not.toContain('imap-secret');
    const stored = h.ctx.db.prepare('SELECT password_enc FROM intake_mail_accounts WHERE id = ?').get(account.id) as {
      password_enc: string;
    };
    expect(stored.password_enc.startsWith('v1:')).toBe(true);
    expect(stored.password_enc).not.toContain('imap-secret');

    const check = await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } });
    expect(check.json()).toMatchObject({ messages: 3, stored: 1, ignored: 1, errors: [] });
    await h.engine.drain();
    await h.workflows.drain();

    const docs = h.ctx.db.prepare("SELECT id, original_filename, source FROM lib_documents WHERE source = 'mail'").all() as {
      id: number;
      original_filename: string;
    }[];
    expect(docs.map((d) => d.original_filename)).toEqual(['rechnung.pdf']);
    const meta = h.ctx.metadata(lib);
    await meta.snapshot(true);
    const doc = await h.ctx.backend().getDocument(docs[0].id);
    expect(doc.tags.map((t) => meta.tagName(t))).toEqual(['Strom']);
    expect(h.ctx.repos.documents.get(doc.id)?.status).toBe('skipped'); // stored without analysis
    // The stored message moved, the ignored and the one without a document stayed.
    expect([...imap.folders.get('Archived')!.messages.keys()]).toEqual([u1]);
    expect([...imap.folders.get('INBOX')!.messages.keys()].sort()).toEqual([u2, u3]);

    // Nothing is fetched twice: the next check starts after the last UID.
    const again = await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } });
    expect(again.json()).toMatchObject({ messages: 0, stored: 0 });

    // A rebuilt folder (new UIDVALIDITY) is read again – the intake references prevent duplicates.
    imap.folders.get('Archived')!.messages.delete(u1);
    imap.folders
      .get('INBOX')!
      .messages.set(u1, {
        source: Buffer.from(
          message({
            from: 'Stadtwerke <rechnung@stadtwerke.example>',
            subject: 'Ihre Rechnung',
            attachments: [{ name: 'rechnung.pdf', data: invoice, type: 'application/pdf' }],
          }),
        ),
        flags: new Set(),
        labels: new Set(),
      });
    imap.folders.get('INBOX')!.uidValidity = 8;
    await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } });
    expect((h.ctx.db.prepare("SELECT COUNT(*) AS c FROM lib_documents WHERE source = 'mail'").get() as { c: number }).c).toBe(1);
  });

  it('never touches other messages: without UIDPLUS a deletion only flags the message, a move only marks it read', async () => {
    const lib = local().ensureDefaultLibrary();
    imap.caps.clear(); // an old server: neither MOVE nor UIDPLUS
    // Flagged \Deleted by another mail client and not purged yet – a plain EXPUNGE would remove it.
    const other = imap.add(message({ from: 'a@example.com', subject: 'Alt', attachments: [] }), 'INBOX', ['\\Deleted']);
    const u1 = imap.add(
      message({
        from: 'b@example.com',
        subject: 'Rechnung',
        attachments: [{ name: 'a.pdf', data: makePdf([['Rechnung Nummer eins']]), type: 'application/pdf' }],
      }),
    );
    const account = (
      await h.inject({
        method: 'POST',
        url: `/api/libraries/${lib}/intake/mail`,
        headers: { cookie },
        payload: { name: 'Alt', host: 'h', username: 'u', password: 'imap-secret', after: 'delete' },
      })
    ).json() as MailAccountInfo;
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } })).json(),
    ).toMatchObject({ stored: 1, errors: [] });
    const inbox = imap.folders.get('INBOX')!.messages;
    expect([...inbox.keys()].sort()).toEqual([other, u1]);
    expect([...inbox.get(u1)!.flags].sort()).toEqual(['\\Deleted', '\\Seen']);
    expect([...inbox.get(other)!.flags]).toEqual(['\\Deleted']);

    // Moving falls back to marking as read, and the account says why.
    await h.inject({
      method: 'PUT',
      url: `/api/intake/mail/${account.id}`,
      headers: { cookie },
      payload: { name: 'Alt', host: 'h', username: 'u', password: '', after: 'move', afterFolder: 'Archived' },
    });
    const u2 = imap.add(
      message({
        from: 'c@example.com',
        subject: 'Brief',
        attachments: [{ name: 'b.pdf', data: makePdf([['Ein zweiter Brief']]), type: 'application/pdf' }],
      }),
    );
    const moved = (await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } })).json();
    expect(moved.stored).toBe(1);
    expect(moved.errors[0]).toContain('cannot move');
    expect([...inbox.keys()].sort()).toEqual([other, u1, u2]);
    expect([...inbox.get(u2)!.flags]).toEqual(['\\Seen']);
    expect(imap.folders.get('Archived')!.messages.size).toBe(0);

    // With UIDPLUS the message is deleted – and only that one.
    imap.caps.set('UIDPLUS', true);
    await h.inject({
      method: 'PUT',
      url: `/api/intake/mail/${account.id}`,
      headers: { cookie },
      payload: { name: 'Alt', host: 'h', username: 'u', password: '', after: 'delete' },
    });
    const u3 = imap.add(
      message({
        from: 'd@example.com',
        subject: 'Drei',
        attachments: [{ name: 'c.pdf', data: makePdf([['Das dritte Schreiben']]), type: 'application/pdf' }],
      }),
    );
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } })).json(),
    ).toMatchObject({ stored: 1, errors: [] });
    expect(inbox.has(u3)).toBe(false);
    expect([...inbox.keys()].sort()).toEqual([other, u1, u2]);
  });

  it('tells logos, icons and embedded pictures from documents by their size', async () => {
    const att = async (data: Buffer, opts: { related?: boolean; inline?: boolean } = {}) =>
      isMailDecoration({
        content: data,
        size: data.length,
        related: opts.related ?? false,
        contentDisposition: opts.inline ? 'inline' : 'attachment',
      });
    // Decoration: icons, avatars, tracking pixels, banners – also when sent as real attachments (Outlook).
    expect(await att(await image(96, 96))).toBe(true);
    expect(await att(await image(1, 1, 'gif'))).toBe(true);
    expect(await att(await image(600, 200))).toBe(true);
    expect(await att(await image(1200, 180))).toBe(true);
    // Pictures in the HTML text (multipart/related) unless they are as large as a photo or scan.
    expect(await att(await image(1200, 600), { related: true })).toBe(true);
    expect(await att(await image(1240, 1754, 'jpeg'), { related: true })).toBe(false);
    // Documents: attached scans and photos, also phone photos sent "inline".
    expect(await att(await image(1000, 800, 'jpeg'))).toBe(false);
    expect(await att(await image(1280, 960, 'jpeg'), { inline: true })).toBe(false);
    // Unreadable data (no dimensions): small embedded pictures are decoration.
    expect(await att(Buffer.from('89504e470d0a1a0a0000', 'hex'), { inline: true })).toBe(true);
  });

  it('stores the photo of a receipt but not the icons of the mail', async () => {
    const lib = local().ensureDefaultLibrary();
    imap.add(
      message({
        from: 'kim@example.com',
        subject: 'Beleg',
        attachments: [
          { name: 'Unbenannte Anlage 00044.png', data: await image(96, 96), type: 'image/png' },
          { name: 'Unbenannte Anlage 00038.png', data: await image(64, 64), type: 'image/png', inline: true },
          { name: 'IMG_1234.jpg', data: await image(1280, 960, 'jpeg'), type: 'image/jpeg', inline: true },
        ],
      }),
    );
    const account = (
      await h.inject({
        method: 'POST',
        url: `/api/libraries/${lib}/intake/mail`,
        headers: { cookie },
        payload: { name: 'K', host: 'h', username: 'u', password: 'imap-secret' },
      })
    ).json() as MailAccountInfo;
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } })).json(),
    ).toMatchObject({ stored: 1, errors: [] });
    const docs = h.ctx.db.prepare("SELECT original_filename FROM lib_documents WHERE source = 'mail'").all() as {
      original_filename: string;
    }[];
    expect(docs.map((d) => d.original_filename)).toEqual(['IMG_1234.jpg']);
  });

  it('checks on the interval from the settings, and a changed interval applies at once', async () => {
    h.ctx.config.update({ archive: { builtin: { mailPollMinutes: 60 } } });
    const mail = local().mail;
    await mail.checkAll();
    const start = Date.now();
    expect(mail.due(start + 30 * 60_000)).toBe(false);
    expect(mail.due(start + 60 * 60_000)).toBe(true);
    h.ctx.config.update({ archive: { builtin: { mailPollMinutes: 5 } } });
    expect(mail.due(start + 4 * 60_000)).toBe(false);
    expect(mail.due(start + 5 * 60_000)).toBe(true);
  });

  it('runs no check once stopped, also not the first one after the start', async () => {
    const mail = local().mail;
    let checks = 0;
    mail.checkAll = async () => {
      checks++;
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      // Closed within 15 s of the start (an account added, then the server stops): the first check
      // would run on a closed database.
      mail.start();
      mail.stop();
      vi.advanceTimersByTime(5 * 60_000);
      expect(checks).toBe(0);
      mail.start();
      vi.advanceTimersByTime(15_000);
      expect(checks).toBe(1);
      mail.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('tests the connection, keeps the password on updates and reports errors on the account', async () => {
    const lib = local().ensureDefaultLibrary();
    const bad = await h.inject({
      method: 'POST',
      url: '/api/intake/mail/test',
      headers: { cookie },
      payload: { host: 'imap.example.com', username: 'x', password: 'wrong' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('Authentication failed');
    const ok = await h.inject({
      method: 'POST',
      url: '/api/intake/mail/test',
      headers: { cookie },
      payload: { host: 'imap.example.com', username: 'x', password: 'imap-secret' },
    });
    expect(ok.json()).toEqual({ folders: ['INBOX', 'Archived'] });

    const account = (
      await h.inject({
        method: 'POST',
        url: `/api/libraries/${lib}/intake/mail`,
        headers: { cookie },
        payload: { name: 'A', host: 'h', username: 'u', password: 'imap-secret' },
      })
    ).json() as MailAccountInfo;
    const upd = await h.inject({
      method: 'PUT',
      url: `/api/intake/mail/${account.id}`,
      headers: { cookie },
      payload: { name: 'B', host: 'h', username: 'u', password: '' },
    });
    expect(upd.json().name).toBe('B');
    expect(
      (await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } })).json().errors,
    ).toEqual([]);

    // A wrong password is shown on the account.
    await h.inject({
      method: 'PUT',
      url: `/api/intake/mail/${account.id}`,
      headers: { cookie },
      payload: { name: 'B', host: 'h', username: 'u', password: 'nope' },
    });
    await h.inject({ method: 'POST', url: `/api/intake/mail/${account.id}/check`, headers: { cookie } });
    const list = (
      await h.inject({ method: 'GET', url: `/api/libraries/${lib}/intake/mail`, headers: { cookie } })
    ).json() as MailAccountInfo[];
    expect(list[0].lastError).toContain('Authentication failed');
  });
});

describe('e-mail intake: failures, only new mails, several libraries', () => {
  const createAccount = async (lib: number, extra: Record<string, unknown> = {}) => {
    const res = await h.inject({
      method: 'POST',
      url: `/api/libraries/${lib}/intake/mail`,
      headers: { cookie },
      payload: { name: 'M', host: 'h', username: 'u', password: 'imap-secret', after: 'delete', ...extra },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as MailAccountInfo;
  };
  const check = async (id: number) =>
    (await h.inject({ method: 'POST', url: `/api/intake/mail/${id}/check`, headers: { cookie } })).json() as {
      messages: number;
      stored: number;
      errors: string[];
    };
  const two = (a: Buffer, b: Buffer) =>
    message({
      from: 'x@example.com',
      subject: 'Zwei Anhänge',
      attachments: [
        { name: 'one.pdf', data: a, type: 'application/pdf' },
        { name: 'two.pdf', data: b, type: 'application/pdf' },
      ],
    });

  const pdf = (name: string) =>
    message({ from: 'a@example.com', subject: name, attachments: [{ name, data: makePdf([[name]]), type: 'application/pdf' }] });

  it('keeps a message whose attachment failed and reads it again next time', async () => {
    const lib = local().ensureDefaultLibrary();
    const uid = imap.add(two(makePdf([['Erster Anhang']]), makePdf([['Zweiter Anhang']])));
    const account = await createAccount(lib);
    // The second attachment fails for a passing reason (e.g. the disk was full).
    const refresh = local().refreshFts.bind(local());
    let failed = false;
    local().refreshFts = (id: number) => {
      if (!failed && local().row(id)?.original_filename === 'two.pdf') {
        failed = true;
        throw new Error('disk full');
      }
      refresh(id);
    };
    const first = await check(account.id);
    local().refreshFts = refresh;
    expect(first.errors[0]).toMatch(/two\.pdf.*could not be stored/);
    expect(h.ctx.db.prepare("SELECT COUNT(*) AS c FROM lib_documents WHERE source = 'mail'").get()).toEqual({ c: 1 });
    expect(imap.folders.get('INBOX')!.messages.has(uid)).toBe(true); // not deleted
    // Next check: the message is read again, the first attachment is not stored twice.
    const second = await check(account.id);
    expect(second.errors).toEqual([]);
    expect(imap.folders.get('INBOX')!.messages.has(uid)).toBe(false);
    const files = (
      h.ctx.db.prepare("SELECT original_filename FROM lib_documents WHERE source = 'mail' ORDER BY original_filename").all() as {
        original_filename: string;
      }[]
    ).map((d) => d.original_filename);
    expect(files).toEqual(['one.pdf', 'two.pdf']);
  });

  describe('a message that cannot be stored', () => {
    const one = (name: string) =>
      message({ from: 'a@example.com', subject: name, attachments: [{ name: `${name}.pdf`, data: makePdf([[name]]), type: 'application/pdf' }] });
    const stored = () =>
      (h.ctx.db.prepare("SELECT original_filename AS n FROM lib_documents WHERE source = 'mail' ORDER BY n").all() as { n: string }[]).map((r) => r.n);
    const fails = (name: string, error: () => Error) => {
      const real = local().refreshFts.bind(local());
      return vi.spyOn(local(), 'refreshFts').mockImplementation((id: number) => {
        if (local().row(id)?.original_filename === `${name}.pdf`) throw error();
        real(id);
      });
    };

    it('does not keep the messages after it waiting, and is tried again', async () => {
      const lib = local().ensureDefaultLibrary();
      for (const n of ['alpha', 'beta', 'gamma']) imap.add(one(n));
      const account = await createAccount(lib);
      const spy = fails('beta', () => new Error('cannot be read'));
      const first = await check(account.id);
      expect(first.errors).toEqual([expect.stringMatching(/beta\.pdf/)]);
      expect(stored()).toEqual(['alpha.pdf', 'gamma.pdf']);
      expect(imap.folders.get('INBOX')!.messages.size).toBe(1);
      // Later messages are read, and the failed one with them, as long as it takes.
      imap.add(one('delta'));
      expect((await check(account.id)).errors).toHaveLength(1);
      expect(stored()).toEqual(['alpha.pdf', 'delta.pdf', 'gamma.pdf']);
      spy.mockRestore();
      expect((await check(account.id)).errors).toEqual([]);
      expect(stored()).toEqual(['alpha.pdf', 'beta.pdf', 'delta.pdf', 'gamma.pdf']);
      expect(imap.folders.get('INBOX')!.messages.size).toBe(0);
    });

    it('is left alone after many attempts, and the administrators are told once', async () => {
      const lib = local().ensureDefaultLibrary();
      imap.add(one('beta'));
      const account = await createAccount(lib);
      fails('beta', () => new Error('cannot be read'));
      for (let i = 0; i < 25; i++) await check(account.id);
      expect((await check(account.id)).messages).toBe(0);
      expect(imap.folders.get('INBOX')!.messages.size).toBe(1);
      const admin = h.ctx.repos.users.list().find((u) => u.role === 'admin')!;
      expect(h.ctx.repos.notifications.list(admin.id).map((n) => n.title)).toEqual(['An e-mail could not be stored']);
    });

    it('stops the check on a full disk: the messages are read again when there is room', async () => {
      const lib = local().ensureDefaultLibrary();
      for (const n of ['alpha', 'beta', 'gamma']) imap.add(one(n));
      const account = await createAccount(lib);
      const spy = fails('alpha', () => Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
      for (let i = 0; i < 25; i++) expect((await check(account.id)).messages).toBe(1);
      expect(stored()).toEqual([]);
      spy.mockRestore();
      await check(account.id);
      expect(stored()).toEqual(['alpha.pdf', 'beta.pdf', 'gamma.pdf']);
    });

    it('says when a message could not be moved, and goes on with the others', async () => {
      const lib = local().ensureDefaultLibrary();
      for (const n of ['alpha', 'beta']) imap.add(one(n));
      const account = await createAccount(lib, { after: 'move', afterFolder: 'Archived' });
      imap.refuseMoves = true; // e.g. the folder was renamed at the provider
      const first = await check(account.id);
      expect(stored()).toEqual(['alpha.pdf', 'beta.pdf']);
      expect(first.errors[0]).toMatch(/could not be moved to "Archived"/);
      imap.refuseMoves = false;
      expect((await check(account.id)).errors).toEqual([]);
      expect(imap.folders.get('INBOX')!.messages.size).toBe(0);
      expect(imap.folders.get('Archived')!.messages.size).toBe(2);
      expect(stored()).toEqual(['alpha.pdf', 'beta.pdf']);
    });
  });

  it('leaves a message with a refused attachment in the mailbox', async () => {
    const lib = local().ensureDefaultLibrary();
    h.ctx.config.update({ archive: { builtin: { maxUploadMb: 1 } } });
    const tooLarge = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1_200_000, 32)]);
    const uid = imap.add(two(makePdf([['Kleiner Anhang']]), tooLarge));
    const account = await createAccount(lib);
    const res = await check(account.id);
    expect(res.stored).toBe(1);
    expect(res.errors[0]).toMatch(/two\.pdf.*refused.*left in the mailbox/);
    const msg = imap.folders.get('INBOX')!.messages.get(uid)!;
    expect(msg).toBeDefined();
    expect([...msg.flags]).toEqual([]); // untouched: still unread
    expect(
      (h.ctx.db.prepare('SELECT last_error FROM intake_mail_accounts WHERE id = ?').get(account.id) as { last_error: string })
        .last_error,
    ).toMatch(/left in the mailbox/);
  });

  it('reads only messages that arrive later with "only new e-mails"', async () => {
    const lib = local().ensureDefaultLibrary();
    const old = imap.add(
      message({
        from: 'a@example.com',
        subject: 'Alt',
        attachments: [{ name: 'old.pdf', data: makePdf([['Alte Rechnung']]), type: 'application/pdf' }],
      }),
    );
    const account = await createAccount(lib, { skipExisting: true });
    expect(account.skipExisting).toBe(true);
    expect(await check(account.id)).toMatchObject({ messages: 0, stored: 0 });
    expect(imap.folders.get('INBOX')!.messages.has(old)).toBe(true);
    imap.add(
      message({
        from: 'a@example.com',
        subject: 'Neu',
        attachments: [{ name: 'new.pdf', data: makePdf([['Neue Rechnung']]), type: 'application/pdf' }],
      }),
    );
    expect(await check(account.id)).toMatchObject({ messages: 1, stored: 1 });
    const files = (
      h.ctx.db.prepare("SELECT original_filename FROM lib_documents WHERE source = 'mail'").all() as {
        original_filename: string;
      }[]
    ).map((d) => d.original_filename);
    expect(files).toEqual(['new.pdf']);
  });

  it('stores only the attachments a rule names, and leaves a message without one as it is', async () => {
    const lib = local().ensureDefaultLibrary();
    const photo = await image(1280, 960, 'jpeg');
    const both = imap.add(
      message({
        from: 'kim@example.com',
        subject: 'Rechnung und Fotos',
        attachments: [
          { name: 'Rechnung.PDF', data: makePdf([['Rechnung 42']]), type: 'application/pdf' },
          { name: 'IMG_1234.jpg', data: photo, type: 'image/jpeg' },
          { name: 'scan-01.jpg', data: photo, type: 'image/jpeg' },
        ],
      }),
    );
    const photoOnly = imap.add(
      message({
        from: 'kim@example.com',
        subject: 'Nur ein Foto',
        attachments: [{ name: 'IMG_1235.jpg', data: photo, type: 'image/jpeg' }],
      }),
    );
    const account = await createAccount(lib, { after: 'seen', rules: [{ attachmentNames: ['*.pdf', 'scan*'] }] });
    expect(await check(account.id)).toMatchObject({ messages: 2, stored: 2, errors: [] });
    const files = (
      h.ctx.db.prepare("SELECT original_filename FROM lib_documents WHERE source = 'mail' ORDER BY 1").all() as {
        original_filename: string;
      }[]
    ).map((d) => d.original_filename);
    expect(files).toEqual(['Rechnung.PDF', 'scan-01.jpg']);
    // Done with the first message; the second had nothing to store, so it stays unread.
    const inbox = imap.folders.get('INBOX')!.messages;
    expect(inbox.get(both)!.flags.has('\\Seen')).toBe(true);
    expect(inbox.get(photoOnly)!.flags.has('\\Seen')).toBe(false);
  });

  it('stores the e-mail itself when the rule takes no attachment of it and asks for that', async () => {
    const lib = local().ensureDefaultLibrary();
    const photo = await image(1280, 960, 'jpeg');
    const photoOnly = imap.add(
      message({
        from: 'kim@example.com',
        subject: 'Nur Fotos',
        attachments: [{ name: 'IMG_2000.jpg', data: photo, type: 'image/jpeg' }],
      }),
    );
    const account = await createAccount(lib, {
      after: 'seen',
      rules: [{ attachmentNames: ['*.pdf'], storeMail: 'no_attachments' }],
    });
    expect(await check(account.id)).toMatchObject({ messages: 1, stored: 1, errors: [] });
    const files = (
      h.ctx.db.prepare("SELECT original_filename FROM lib_documents WHERE source = 'mail'").all() as {
        original_filename: string;
      }[]
    ).map((d) => d.original_filename);
    // The photo does not match the rule: the message counts as one without attachments.
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/\.eml$/);
    expect(imap.folders.get('INBOX')!.messages.get(photoOnly)!.flags.has('\\Seen')).toBe(true);
  });

  it('leaves messages untouched when asked – unread, in their folder – and reads each one once', async () => {
    const lib = local().ensureDefaultLibrary();
    const first = imap.add(
      message({
        from: 'a@example.com',
        subject: 'Rechnung',
        attachments: [{ name: 'r1.pdf', data: makePdf([['Rechnung eins']]), type: 'application/pdf' }],
      }),
    );
    const account = await createAccount(lib, { after: 'leave' });
    expect(account.after).toBe('leave');
    expect(await check(account.id)).toMatchObject({ messages: 1, stored: 1, errors: [] });
    // Opened read-only, nothing changed: still unread, still in the inbox.
    expect(imap.readOnly.get('INBOX')).toBe(true);
    expect(imap.folders.get('INBOX')!.messages.get(first)!.flags.size).toBe(0);
    // The next check reads only what is new.
    expect(await check(account.id)).toMatchObject({ messages: 0, stored: 0 });
    const second = imap.add(
      message({
        from: 'a@example.com',
        subject: 'Noch eine',
        attachments: [{ name: 'r2.pdf', data: makePdf([['Rechnung zwei']]), type: 'application/pdf' }],
      }),
    );
    expect(await check(account.id)).toMatchObject({ messages: 1, stored: 1 });
    expect(imap.folders.get('INBOX')!.messages.get(second)!.flags.size).toBe(0);
    const files = (
      h.ctx.db.prepare("SELECT original_filename FROM lib_documents WHERE source = 'mail' ORDER BY id").all() as {
        original_filename: string;
      }[]
    ).map((d) => d.original_filename);
    expect(files).toEqual(['r1.pdf', 'r2.pdf']);
    // The other choices still open the folder for changes.
    await h.inject({
      method: 'PUT',
      url: `/api/intake/mail/${account.id}`,
      headers: { cookie },
      payload: { name: 'M', host: 'h', username: 'u', password: '', after: 'seen' },
    });
    imap.add(
      message({
        from: 'a@example.com',
        subject: 'Dritte',
        attachments: [{ name: 'r3.pdf', data: makePdf([['Rechnung drei']]), type: 'application/pdf' }],
      }),
    );
    expect(await check(account.id)).toMatchObject({ stored: 1, errors: [] });
    expect(imap.readOnly.get('INBOX')).toBe(false);
  });

  it('adds a label in Gmail, a keyword elsewhere, with "leave untouched" nothing else', async () => {
    const lib = local().ensureDefaultLibrary();
    const inbox = imap.folders.get('INBOX')!.messages;
    imap.caps.set('X-GM-EXT-1', true);
    const first = imap.add(pdf('r1.pdf'));
    const noDocument = imap.add(message({ from: 'a@example.com', subject: 'Hallo', attachments: [] }));
    const account = await createAccount(lib, { after: 'leave', afterLabel: 'Paperless' });
    expect(account.afterLabel).toBe('Paperless');
    expect(await check(account.id)).toMatchObject({ messages: 2, stored: 1, errors: [] });
    // Opened for the label, which is all that changed, and only on the processed message.
    expect(imap.readOnly.get('INBOX')).toBe(false);
    expect([...inbox.get(first)!.labels]).toEqual(['Paperless']);
    expect(inbox.get(first)!.flags.size).toBe(0);
    expect(inbox.get(noDocument)!.labels.size).toBe(0);

    const update = (extra: Record<string, unknown>) =>
      h.inject({
        method: 'PUT',
        url: `/api/intake/mail/${account.id}`,
        headers: { cookie },
        payload: { name: 'M', host: 'h', username: 'u', password: '', afterLabel: 'Paperless', ...extra },
      });
    // With a move, the label goes first and travels with the message.
    await update({ after: 'move', afterFolder: 'Archived' });
    const moved = imap.add(pdf('r2.pdf'));
    expect(await check(account.id)).toMatchObject({ stored: 1, errors: [] });
    expect([...imap.folders.get('Archived')!.messages.get(moved)!.labels]).toEqual(['Paperless']);

    // Another server: an IMAP keyword.
    imap.caps.delete('X-GM-EXT-1');
    await update({ after: 'seen' });
    const keyword = imap.add(pdf('r3.pdf'));
    expect(await check(account.id)).toMatchObject({ stored: 1, errors: [] });
    expect([...inbox.get(keyword)!.flags].sort()).toEqual(['Paperless', '\\Seen']);
    // A keyword cannot hold a space: the account says so, the rest is done.
    await update({ after: 'seen', afterLabel: 'Mein Archiv' });
    const spaced = imap.add(pdf('r4.pdf'));
    expect(await check(account.id)).toMatchObject({ stored: 1, errors: [expect.stringContaining('"Mein Archiv"')] });
    expect([...inbox.get(spaced)!.flags]).toEqual(['\\Seen']);
    // No system flag: it would delete (\\Deleted) or bin (Gmail's \\Trash) the message.
    for (const flag of ['\\Deleted', '\\Trash', ' \\Seen'])
      expect((await update({ after: 'leave', afterLabel: flag })).statusCode).toBe(400);
    // Nor from an account stored before this was checked.
    h.ctx.db.prepare('UPDATE intake_mail_accounts SET after_label = ?, after = ? WHERE id = ?').run('\\Deleted', 'leave', account.id);
    const stored = imap.add(pdf('r5.pdf'));
    expect(await check(account.id)).toMatchObject({ stored: 1, errors: [] });
    expect(inbox.get(stored)!.flags.size).toBe(0);
  });

  it('sends messages to other libraries by rule, with one account per mailbox', async () => {
    const lib = local().ensureDefaultLibrary();
    const family = (
      await h.inject({ method: 'POST', url: '/api/libraries', headers: { cookie }, payload: { name: 'Family' } })
    ).json() as { id: number };
    imap.add(
      message({
        from: 'kita@example.com',
        subject: 'Elternbrief',
        attachments: [{ name: 'kita.pdf', data: makePdf([['Elternbrief der Kita']]), type: 'application/pdf' }],
      }),
    );
    imap.add(
      message({
        from: 'shop@example.com',
        subject: 'Rechnung',
        attachments: [{ name: 'shop.pdf', data: makePdf([['Rechnung vom Shop']]), type: 'application/pdf' }],
      }),
    );
    const account = await createAccount(lib, { after: 'seen', rules: [{ from: 'kita@', libraryId: family.id }] });
    expect(account.rules[0].libraryId).toBe(family.id);
    expect(await check(account.id)).toMatchObject({ stored: 2, errors: [] });
    const rows = h.ctx.db
      .prepare("SELECT original_filename AS file, library_id FROM lib_documents WHERE source = 'mail' ORDER BY original_filename")
      .all();
    expect(rows).toEqual([
      { file: 'kita.pdf', library_id: family.id },
      { file: 'shop.pdf', library_id: lib },
    ]);
    // A second account on the same mailbox would take the messages away from the first one.
    const dup = await h.inject({
      method: 'POST',
      url: `/api/libraries/${family.id}/intake/mail`,
      headers: { cookie },
      payload: { name: 'Dup', host: 'H', username: 'U', password: 'imap-secret' },
    });
    expect(dup.statusCode).toBe(400);
    expect(dup.json().error).toMatch(/connected already/);
    // A rule naming a library that does not exist is refused.
    const bad = await h.inject({
      method: 'PUT',
      url: `/api/intake/mail/${account.id}`,
      headers: { cookie },
      payload: { name: 'M', host: 'h', username: 'u', rules: [{ from: 'x', libraryId: 999 }] },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('imports the messages again into a mailbox added anew after its library was deleted (#1159)', async () => {
    const newLibrary = async (name: string) =>
      ((await h.inject({ method: 'POST', url: '/api/libraries', headers: { cookie }, payload: { name } })).json() as { id: number }).id;
    const family = await newLibrary('Family');
    imap.add(
      message({
        from: 'kita@example.com',
        subject: 'Elternbrief',
        attachments: [{ name: 'kita.pdf', data: makePdf([['Elternbrief der Kita']]), type: 'application/pdf' }],
      }),
    );
    const first = await createAccount(family, { after: 'leave' });
    expect(await check(first.id)).toMatchObject({ stored: 1, errors: [] });
    // The documents deleted for good, then the library.
    h.ctx.db.prepare('DELETE FROM lib_documents WHERE library_id = ?').run(family);
    expect((await h.inject({ method: 'DELETE', url: `/api/libraries/${family}`, headers: { cookie } })).statusCode).toBe(200);

    // The same mailbox in a new library: a new account id, so the messages are not taken as stored.
    const school = await newLibrary('School');
    const second = await createAccount(school, { after: 'leave' });
    expect(second.id).toBeGreaterThan(first.id);
    expect(await check(second.id)).toMatchObject({ stored: 1, errors: [] });
    expect(h.ctx.db.prepare("SELECT original_filename AS file, library_id AS lib FROM lib_documents WHERE source = 'mail'").all()).toEqual([
      { file: 'kita.pdf', lib: school },
    ]);
  });

  it('stores nothing in a library deleted while its mail check runs (#1159)', async () => {
    const family = (
      (await h.inject({ method: 'POST', url: '/api/libraries', headers: { cookie }, payload: { name: 'Family' } })).json() as {
        id: number;
      }
    ).id;
    imap.add(
      message({
        from: 'kita@example.com',
        subject: 'Elternbrief',
        attachments: [{ name: 'kita.pdf', data: makePdf([['Elternbrief der Kita']]), type: 'application/pdf' }],
      }),
    );
    const account = await createAccount(family, { after: 'leave' });
    // The library goes while the attachment is being stored.
    const blobs = local().blobs;
    const put = blobs.putBytes.bind(blobs);
    vi.spyOn(blobs, 'putBytes').mockImplementationOnce(async (data) => {
      h.ctx.repos.libraries.markDeleted(family);
      return put(data);
    });
    const res = await check(account.id);
    expect(res.stored).toBe(0);
    expect(res.errors.join()).toMatch(/library was deleted meanwhile.*left in the mailbox/);
    expect(h.ctx.db.prepare('SELECT COUNT(*) AS c FROM lib_documents WHERE library_id = ?').get(family)).toEqual({ c: 0 });
    expect(h.ctx.db.prepare("SELECT status, error FROM lib_intake WHERE channel = 'mail'").all()).toEqual([
      { status: 'rejected', error: 'The library was deleted meanwhile, the file was not stored' },
    ]);
  });
});
