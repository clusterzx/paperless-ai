/**
 * Encryption of backup files with a password: AES-256-GCM in chunks of 1 MiB, each with its own
 * authentication tag, so that a file is checked while it is read and a cut-off or changed file
 * is noticed. The key comes from scrypt.
 *
 *   header:  "PAI-BACKUP-ENC\n" (15 bytes) · salt (16) · nonce prefix (8) · log2 N (1) · r (1) · p (1)
 *   chunk:   length of the ciphertext (4, big-endian) · ciphertext · tag (16)
 *
 * Nonce of chunk i: the prefix and i (4 bytes, big-endian). The additional data of a chunk is one
 * byte: 1 for the last chunk, else 0; a file without a last chunk is incomplete.
 */
import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCb, type ScryptOptions } from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

export const ENCRYPTION_MAGIC = Buffer.from('PAI-BACKUP-ENC\n', 'ascii');
const HEADER_LENGTH = ENCRYPTION_MAGIC.length + 16 + 8 + 3;
const CHUNK = 1 << 20;
const TAG = 16;
const KDF = { logN: 15, r: 8, p: 1 };

export class BackupPasswordError extends Error {}

function deriveKey(password: string, salt: Buffer, logN: number, r: number, p: number): Promise<Buffer> {
  const opts: ScryptOptions = { N: 2 ** logN, r, p, maxmem: 256 * 2 ** logN * r + 1024 * 1024 };
  return new Promise((resolve, reject) =>
    scryptCb(password.normalize('NFC'), salt, 32, opts, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

function nonce(prefix: Buffer, index: number): Buffer {
  const n = Buffer.alloc(12);
  prefix.copy(n, 0);
  n.writeUInt32BE(index, 8);
  return n;
}

/** A stream that encrypts what passes through it. */
export async function encryptStream(password: string): Promise<Transform> {
  const salt = randomBytes(16);
  const prefix = randomBytes(8);
  const key = await deriveKey(password, salt, KDF.logN, KDF.r, KDF.p);
  let index = 0;
  let pending: Buffer = Buffer.alloc(0);
  const seal = (plain: Buffer, last: boolean): Buffer => {
    const cipher = createCipheriv('aes-256-gcm', key, nonce(prefix, index++));
    cipher.setAAD(Buffer.from([last ? 1 : 0]));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(body.length, 0);
    return Buffer.concat([len, body, cipher.getAuthTag()]);
  };
  let started = false;
  return new Transform({
    transform(chunk: Buffer, _enc, done: TransformCallback) {
      if (!started) {
        started = true;
        this.push(Buffer.concat([ENCRYPTION_MAGIC, salt, prefix, Buffer.from([KDF.logN, KDF.r, KDF.p])]));
      }
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      // Always keep the end back: the last chunk is sealed as last in flush().
      while (pending.length > CHUNK) {
        this.push(seal(pending.subarray(0, CHUNK), false));
        pending = pending.subarray(CHUNK);
      }
      done();
    },
    flush(done: TransformCallback) {
      if (!started) this.push(Buffer.concat([ENCRYPTION_MAGIC, salt, prefix, Buffer.from([KDF.logN, KDF.r, KDF.p])]));
      this.push(seal(pending, true));
      done();
    },
  });
}

/** A stream that decrypts and checks an encrypted backup; wrong passwords and damage are errors. */
export function decryptStream(password: string): Transform {
  let buffer: Buffer = Buffer.alloc(0);
  let key: Buffer | null = null;
  let prefix: Buffer | null = null;
  let index = 0;
  let sawLast = false;
  const open = (len: number): { plain: Buffer; last: boolean } => {
    const body = buffer.subarray(4, 4 + len);
    const tag = buffer.subarray(4 + len, 4 + len + TAG);
    for (const last of [false, true]) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key!, nonce(prefix!, index));
        decipher.setAAD(Buffer.from([last ? 1 : 0]));
        decipher.setAuthTag(tag);
        const plain = Buffer.concat([decipher.update(body), decipher.final()]);
        index++;
        return { plain, last };
      } catch {
        // Try the other flag, then give up.
      }
    }
    throw index === 0
      ? new BackupPasswordError('Wrong password, or the backup file is damaged')
      : new Error('The backup file is damaged (a part does not match its checksum)');
  };
  return new Transform({
    async transform(chunk: Buffer, _enc, done: TransformCallback) {
      try {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
        if (!key) {
          if (buffer.length < HEADER_LENGTH) return done();
          if (!buffer.subarray(0, ENCRYPTION_MAGIC.length).equals(ENCRYPTION_MAGIC))
            throw new Error('This is not an encrypted backup of Paperless-AI');
          let at = ENCRYPTION_MAGIC.length;
          const salt = buffer.subarray(at, (at += 16));
          prefix = Buffer.from(buffer.subarray(at, (at += 8)));
          const [logN, r, p] = buffer.subarray(at, (at += 3));
          if (logN > 20 || r > 32 || p > 16) throw new Error('The backup file has unknown encryption settings');
          key = await deriveKey(password, Buffer.from(salt), logN, r, p);
          buffer = buffer.subarray(HEADER_LENGTH);
        }
        while (buffer.length >= 4) {
          const len = buffer.readUInt32BE(0);
          if (len > CHUNK) throw new Error('The backup file is damaged (a part is too long)');
          if (buffer.length < 4 + len + TAG) break;
          if (sawLast) throw new Error('The backup file is damaged (data after its end)');
          const { plain, last } = open(len);
          sawLast = last;
          buffer = buffer.subarray(4 + len + TAG);
          if (plain.length) this.push(plain);
        }
        done();
      } catch (err) {
        done(err as Error);
      }
    },
    flush(done: TransformCallback) {
      if (!key) return done(new Error('The backup file ends too early (incomplete or damaged)'));
      if (buffer.length || !sawLast) return done(new Error('The backup file ends too early (incomplete or damaged)'));
      done();
    },
  });
}
