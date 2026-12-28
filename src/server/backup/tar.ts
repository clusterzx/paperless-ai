/**
 * A minimal tar (ustar) writer and reader for backups: regular files only, names below 100
 * characters, sizes above 8 GiB in the base-256 form of GNU tar. Readable by any tar program.
 */
import type { Writable } from 'node:stream';

const BLOCK = 512;
const MAX_OCTAL_SIZE = 0o77777777777;

/**
 * Write a chunk, waiting while the destination is busy. A destination that failed (full disk) is
 * destroyed and never says "drain": that is an error here, not a wait without end (#1187).
 */
async function write(out: Writable, chunk: Buffer): Promise<void> {
  if (!out.destroyed && out.write(chunk)) return;
  if (!out.destroyed)
    await new Promise<void>((resolve) => {
      const events = ['drain', 'error', 'close'] as const;
      const done = () => {
        for (const e of events) out.off(e, done);
        resolve();
      };
      for (const e of events) out.on(e, done);
    });
  if (out.destroyed) throw out.errored ?? new Error('tar: the destination was closed');
}

function octal(value: number, length: number): string {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

function header(name: string, size: number, mtimeMs: number): Buffer {
  const nameBytes = Buffer.from(name, 'utf8');
  if (nameBytes.length >= 100) throw new Error(`tar: name too long: ${name}`);
  const h = Buffer.alloc(BLOCK);
  nameBytes.copy(h, 0);
  h.write(octal(0o644, 8), 100, 'ascii');
  h.write(octal(0, 8), 108, 'ascii');
  h.write(octal(0, 8), 116, 'ascii');
  if (size <= MAX_OCTAL_SIZE) h.write(octal(size, 12), 124, 'ascii');
  else {
    // GNU base-256: the first byte 0x80, then the size big-endian.
    h[124] = 0x80;
    let v = BigInt(size);
    for (let i = 135; i > 124; i--) {
      h[i] = Number(v & 0xffn);
      v >>= 8n;
    }
  }
  h.write(octal(Math.floor(mtimeMs / 1000), 12), 136, 'ascii');
  h.fill(0x20, 148, 156);
  h.write('0', 156, 'ascii');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return h;
}

export class TarWriter {
  constructor(private readonly out: Writable) {}

  /** Add a file from a buffer. */
  async addBuffer(name: string, data: Buffer, mtimeMs = Date.now()): Promise<void> {
    await write(this.out, header(name, data.length, mtimeMs));
    if (data.length) await write(this.out, data);
    await this.pad(data.length);
  }

  /** Add a file from a stream of exactly `size` bytes. */
  async addStream(name: string, size: number, source: AsyncIterable<unknown>, mtimeMs = Date.now()): Promise<void> {
    await write(this.out, header(name, size, mtimeMs));
    let written = 0;
    for await (const chunk of source) {
      const buf = chunk as Buffer;
      written += buf.length;
      if (written > size) throw new Error(`tar: ${name} grew while it was read`);
      await write(this.out, buf);
    }
    if (written !== size) throw new Error(`tar: ${name} changed while it was read`);
    await this.pad(size);
  }

  /** The two empty blocks that end a tar file. */
  async finish(): Promise<void> {
    await write(this.out, Buffer.alloc(BLOCK * 2));
  }

  private async pad(size: number): Promise<void> {
    const rest = size % BLOCK;
    if (rest) await write(this.out, Buffer.alloc(BLOCK - rest));
  }
}

function parseSize(h: Buffer): number {
  if (h[124] & 0x80) {
    let v = 0n;
    for (let i = 125; i < 136; i++) v = (v << 8n) | BigInt(h[i]);
    return Number(v);
  }
  return parseInt(h.toString('ascii', 124, 136).replace(/\0.*$/, '').trim() || '0', 8);
}

function checksumOk(h: Buffer): boolean {
  const stored = parseInt(h.toString('ascii', 148, 156).replace(/\0.*$/, '').trim(), 8);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
  return stored === sum;
}

export interface TarEntry {
  name: string;
  size: number;
}

/**
 * Read a tar stream: `onEntry` gets each regular file and an iterable of its content, which it must
 * consume before the next entry is read. Ends at the two empty blocks; anything else is an error.
 */
export async function readTar(
  source: AsyncIterable<Buffer | string>,
  onEntry: (entry: TarEntry, content: AsyncIterable<Buffer>) => Promise<void>,
): Promise<void> {
  const it = source[Symbol.asyncIterator]();
  let pending: Buffer = Buffer.alloc(0);
  let ended = false;
  // Exactly n bytes, or fewer at the end of the stream.
  const take = async (n: number): Promise<Buffer> => {
    while (pending.length < n && !ended) {
      const next = await it.next();
      if (next.done) ended = true;
      else pending = pending.length ? Buffer.concat([pending, Buffer.from(next.value)]) : Buffer.from(next.value);
    }
    const out = pending.subarray(0, n);
    pending = pending.subarray(out.length);
    return out;
  };
  for (;;) {
    const h = await take(BLOCK);
    if (h.length < BLOCK) throw new Error('The backup file ends too early (incomplete or damaged)');
    if (h.every((b) => b === 0)) return;
    if (!checksumOk(h)) throw new Error('The backup file is damaged (tar header checksum)');
    const name = h.toString('utf8', 0, 100).replace(/\0.*$/s, '');
    const type = String.fromCharCode(h[156] || 0x30);
    const size = parseSize(h);
    let left = size;
    async function* content(): AsyncIterable<Buffer> {
      while (left > 0) {
        const part = await take(Math.min(left, 1 << 20));
        if (!part.length) throw new Error('The backup file ends too early (incomplete or damaged)');
        left -= part.length;
        yield part;
      }
    }
    if (type === '0') await onEntry({ name, size }, content());
    // Whatever the callback left unread, and other entry types: skipped.
    for await (const _ of content()) void _;
    const rest = size % BLOCK;
    if (rest && (await take(BLOCK - rest)).length < BLOCK - rest)
      throw new Error('The backup file ends too early (incomplete or damaged)');
  }
}
