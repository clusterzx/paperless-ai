/**
 * Where outgoing requests chosen by users may connect (the HTTP request step of workflows). The
 * address is checked after the name is resolved, at the moment of connecting, so a name that
 * resolves differently later (DNS rebinding) cannot lead somewhere else; every redirect is checked
 * again. Link-local and reserved addresses (cloud metadata services, multicast …) are never allowed.
 */
import dns from 'node:dns';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** What an administrator allows: public addresses, private ones (local network, this host), both, or none. */
export type NetAccess = 'off' | 'public' | 'private' | 'all';
export type AddressClass = 'public' | 'private' | 'blocked';

export interface NetPolicy {
  access: NetAccess;
  /** When not empty: only these hosts (`api.example.com`, `*.example.com`, IP addresses). */
  allowedHosts: string[];
}

const PRIVATE = new BlockList();
const BLOCKED = new BlockList();

// IPv4
BLOCKED.addSubnet('0.0.0.0', 8);
PRIVATE.addSubnet('10.0.0.0', 8);
PRIVATE.addSubnet('100.64.0.0', 10); // carrier-grade NAT, Tailscale
PRIVATE.addSubnet('127.0.0.0', 8);
BLOCKED.addSubnet('169.254.0.0', 16); // link-local, cloud metadata (169.254.169.254)
PRIVATE.addSubnet('172.16.0.0', 12);
BLOCKED.addSubnet('192.0.0.0', 24);
BLOCKED.addSubnet('192.0.2.0', 24);
BLOCKED.addSubnet('192.88.99.0', 24);
PRIVATE.addSubnet('192.168.0.0', 16);
BLOCKED.addSubnet('198.18.0.0', 15);
BLOCKED.addSubnet('198.51.100.0', 24);
BLOCKED.addSubnet('203.0.113.0', 24);
BLOCKED.addSubnet('224.0.0.0', 4); // multicast
BLOCKED.addSubnet('240.0.0.0', 4); // reserved, broadcast

// IPv6
BLOCKED.addAddress('::', 'ipv6');
PRIVATE.addAddress('::1', 'ipv6');
BLOCKED.addSubnet('100::', 64, 'ipv6');
BLOCKED.addSubnet('2001::', 32, 'ipv6'); // Teredo (hides an IPv4 address)
BLOCKED.addSubnet('2001:db8::', 32, 'ipv6');
PRIVATE.addSubnet('64:ff9b:1::', 48, 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6'); // unique local
BLOCKED.addSubnet('fe80::', 10, 'ipv6'); // link-local
BLOCKED.addSubnet('fec0::', 10, 'ipv6');
BLOCKED.addSubnet('ff00::', 8, 'ipv6'); // multicast

function classifyV4(ip: string): AddressClass {
  if (BLOCKED.check(ip, 'ipv4')) return 'blocked';
  if (PRIVATE.check(ip, 'ipv4')) return 'private';
  return 'public';
}

/** The 16 bytes of an IPv6 address (null when it is none). */
function v6Bytes(ip: string): number[] | null {
  let s = ip;
  let tail: number[] = [];
  const dotted = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (dotted) {
    if (isIP(dotted[1]) !== 4) return null;
    tail = dotted[1].split('.').map(Number);
    s = `${s.slice(0, -dotted[1].length)}0:0`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(':').map((h) => parseInt(h, 16)) : []);
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const groups = halves.length === 2 ? [...head, ...new Array(8 - head.length - rest.length).fill(0), ...rest] : head;
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  const bytes = groups.flatMap((g) => [g >> 8, g & 0xff]);
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

/** An IPv4 address inside an IPv6 one (mapped, compatible, NAT64, 6to4). */
function embeddedV4(bytes: number[]): string | null {
  const zero = (from: number, to: number) => bytes.slice(from, to).every((b) => b === 0);
  const v4 = (at: number) => bytes.slice(at, at + 4).join('.');
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return v4(12);
  if (zero(0, 12) && !zero(12, 16)) return v4(12);
  if (bytes[0] === 0 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zero(4, 12)) return v4(12);
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return v4(2);
  return null;
}

export function classifyAddress(address: string): AddressClass {
  const ip = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const version = isIP(ip);
  if (version === 4) return classifyV4(ip);
  if (version !== 6) return 'blocked';
  if (BLOCKED.check(ip, 'ipv6')) return 'blocked';
  const bytes = v6Bytes(ip.toLowerCase());
  if (!bytes) return 'blocked';
  const inner = embeddedV4(bytes);
  if (inner && !(bytes.slice(0, 15).every((b) => b === 0) && bytes[15] <= 1)) return classifyV4(inner);
  if (PRIVATE.check(ip, 'ipv6')) return 'private';
  return 'public';
}

export function accessAllows(access: NetAccess, cls: AddressClass): boolean {
  if (cls === 'blocked' || access === 'off') return false;
  return access === 'all' || access === cls;
}

const normalizeHost = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');

/** Whether the host is on the allowlist (an empty list allows every host). */
export function hostAllowed(host: string, allowed: string[]): boolean {
  if (!allowed.length) return true;
  const h = normalizeHost(host);
  return allowed.some((entry) => {
    const e = normalizeHost(entry.replace(/:\d+$/, ''));
    if (e.startsWith('*.')) return h.endsWith(e.slice(1)) && h.length > e.length - 1;
    return h === e;
  });
}

export class NetPolicyError extends Error {
  readonly permanent = true;
  constructor(message: string) {
    super(message);
    this.name = 'NetPolicyError';
  }
}

const SETTING = 'Settings → Workflows → network access';

function refusal(host: string, address: string, cls: AddressClass, access: NetAccess): NetPolicyError {
  const shown = host === address ? address : `${host} (${address})`;
  if (access === 'off') return new NetPolicyError(`HTTP requests of workflows are turned off (${SETTING})`);
  if (cls === 'blocked')
    return new NetPolicyError(`${shown} is a link-local or reserved address - never reachable from workflows`);
  if (cls === 'private')
    return new NetPolicyError(`${shown} is in the local network - workflows may only reach public addresses (${SETTING})`);
  return new NetPolicyError(`${shown} is a public address - workflows may only reach the local network (${SETTING})`);
}

/** Check a URL before connecting: scheme, allowlist and (for an IP address) the address itself. */
export function checkUrl(url: URL, policy: NetPolicy): void {
  if (policy.access === 'off') throw new NetPolicyError(`HTTP requests of workflows are turned off (${SETTING})`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new NetPolicyError(`Only http and https addresses are possible, not ${url.protocol}`);
  const host = normalizeHost(url.hostname);
  if (!hostAllowed(host, policy.allowedHosts))
    throw new NetPolicyError(`${host} is not on the list of allowed hosts (${SETTING})`);
  if (isIP(host)) {
    const cls = classifyAddress(host);
    if (!accessAllows(policy.access, cls)) throw refusal(host, host, cls, policy.access);
  }
}

/**
 * A DNS lookup for `http.request` that only hands out allowed addresses: the connection goes to
 * the address that was checked.
 */
export function guardedLookup(policy: NetPolicy): LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { all: true, family: options.family, hints: options.hints }, (err, addresses) => {
      if (err) return callback(err, '', 4);
      const list = addresses as dns.LookupAddress[];
      const allowed = list.filter((a) => accessAllows(policy.access, classifyAddress(a.address)));
      if (!allowed.length) {
        const first = list[0];
        const error = first
          ? refusal(hostname, first.address, classifyAddress(first.address), policy.access)
          : new NetPolicyError(`${hostname} has no address`);
        return callback(error as NodeJS.ErrnoException, '', 4);
      }
      if ((options as { all?: boolean }).all)
        return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, allowed);
      callback(null, allowed[0].address, allowed[0].family);
    });
  };
}
