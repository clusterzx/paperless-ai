/**
 * A ZIP archive written as a stream, one file after the other (method "stored": PDFs and images
 * are compressed already). Only one file is in memory at a time. Without ZIP64: at most 65,535
 * files and 4 GB; callers stay below (`fits`). And `readZipEntry`: one file of an archive.
 */
import { crc32, inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Uint8Array;
  modified?: Date;
}

const LIMIT = 0xffffffff;

function dosDateTime(d: Date): { date: number; time: number } {
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
  };
}

export class ZipWriter {
  private offset = 0;
  private readonly central: Buffer[] = [];
  private count = 0;

  /** Whether a file of this size (and name) still fits without ZIP64. */
  fits(name: string, size: number): boolean {
    const header = 30 + Buffer.byteLength(name) + 46 + Buffer.byteLength(name);
    return this.count < 65_000 && this.offset + size + header + 1024 < LIMIT;
  }

  /** The local header and the data of one file. */
  entry(e: ZipEntry): Buffer[] {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data.buffer, e.data.byteOffset, e.data.byteLength);
    const crc = crc32(data);
    const { date, time } = dosDateTime(e.modified && !Number.isNaN(e.modified.getTime()) ? e.modified : new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // file names in UTF-8
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6); // needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(this.offset, 42);
    this.central.push(central, name);
    this.offset += local.length + name.length + data.length;
    this.count++;
    return [local, name, data];
  }

  /** The central directory and its end record. */
  finish(): Buffer {
    const directory = Buffer.concat(this.central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(this.offset, 16);
    return Buffer.concat([directory, end]);
  }
}

/**
 * One file of a ZIP archive (stored or deflated), or null when it is not there or the archive is
 * damaged. At most `maxBytes` unpacked: a larger file counts as not there.
 */
export function readZipEntry(zip: Uint8Array, name: string, maxBytes = 50 * 1024 * 1024): Buffer | null {
  const buf = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  // The end record is in the last 22 bytes plus a comment of up to 64 KB.
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
    const method = buf.readUInt16LE(p + 10);
    const packed = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLength = buf.readUInt16LE(p + 28);
    const skip = nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    if (buf.toString('utf8', p + 46, p + 46 + nameLength) === name) {
      if (size > maxBytes || local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return null;
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      if (start + packed > buf.length) return null;
      const data = buf.subarray(start, start + packed);
      try {
        if (method === 0) return Buffer.from(data);
        if (method === 8) return inflateRawSync(data, { maxOutputLength: maxBytes });
      } catch {
        return null;
      }
      return null;
    }
    p += 46 + skip;
  }
  return null;
}

/** A file name that is safe in an archive on every system: no folders, no reserved characters. */
export function safeZipName(name: string, fallback: string): string {
  // eslint-disable-next-line no-control-regex
  let n = name.slice(0, 1000).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_');
  // No dots or spaces at the ends (".." and hidden files) – trimmed without a regular expression.
  const edge = (c: string) => c === '.' || c.trim() === '';
  let start = 0;
  let end = n.length;
  while (start < end && edge(n[start])) start++;
  while (end > start && edge(n[end - 1])) end--;
  n = n.slice(start, end);
  if (!n) n = fallback;
  if (n.length > 150) {
    const dot = n.lastIndexOf('.');
    const ext = dot > 0 && n.length - dot <= 10 ? n.slice(dot) : '';
    n = n.slice(0, 150 - ext.length) + ext;
  }
  return n;
}
