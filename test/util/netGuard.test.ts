import { describe, expect, it } from 'vitest';
import { accessAllows, checkUrl, classifyAddress, hostAllowed } from '../../src/server/util/netGuard.js';

describe('network guard of workflow requests', () => {
  it('classifies addresses: public, private (local network, this host) and never reachable', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111', '2a00:1450:4001::200e'])
      expect(classifyAddress(ip), ip).toBe('public');
    for (const ip of [
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.178.20',
      '127.0.0.1',
      '100.64.0.7',
      '::1',
      'fd12:3456::1',
      '64:ff9b:1::5',
    ])
      expect(classifyAddress(ip), ip).toBe('private');
    for (const ip of [
      '169.254.169.254',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      'fe80::1',
      'ff02::1',
      '2001:db8::1',
      '198.18.0.1',
      'not-an-ip',
    ])
      expect(classifyAddress(ip), ip).toBe('blocked');
  });

  it('sees IPv4 addresses hidden in IPv6 ones', () => {
    expect(classifyAddress('::ffff:127.0.0.1')).toBe('private');
    expect(classifyAddress('::ffff:7f00:1')).toBe('private');
    expect(classifyAddress('::ffff:169.254.169.254')).toBe('blocked');
    expect(classifyAddress('64:ff9b::10.0.0.1')).toBe('private');
    expect(classifyAddress('2002:c0a8:0101::1')).toBe('private'); // 6to4 of 192.168.1.1
    expect(classifyAddress('2001:0:4136:e378:8000:63bf:3fff:fdd2')).toBe('blocked'); // Teredo
    expect(classifyAddress('[::ffff:8.8.8.8]')).toBe('public');
  });

  it('applies the access setting', () => {
    expect(accessAllows('public', 'public')).toBe(true);
    expect(accessAllows('public', 'private')).toBe(false);
    expect(accessAllows('private', 'private')).toBe(true);
    expect(accessAllows('private', 'public')).toBe(false);
    expect(accessAllows('all', 'private')).toBe(true);
    expect(accessAllows('all', 'blocked')).toBe(false);
    expect(accessAllows('off', 'public')).toBe(false);
  });

  it('matches allowed hosts exactly or by a wildcard for subdomains', () => {
    expect(hostAllowed('api.example.com', [])).toBe(true);
    expect(hostAllowed('API.Example.com.', ['api.example.com'])).toBe(true);
    expect(hostAllowed('evil-api.example.com', ['api.example.com'])).toBe(false);
    expect(hostAllowed('a.b.example.org', ['*.example.org'])).toBe(true);
    expect(hostAllowed('example.org', ['*.example.org'])).toBe(false);
    expect(hostAllowed('example.org.evil.com', ['*.example.org'])).toBe(false);
    expect(hostAllowed('192.168.1.20', ['192.168.1.20:8123'])).toBe(true);
  });

  it('checks addresses written as IPs before connecting', () => {
    const policy = { access: 'public' as const, allowedHosts: [] };
    expect(() => checkUrl(new URL('http://127.0.0.1:8080/x'), policy)).toThrow(/local network/);
    expect(() => checkUrl(new URL('http://[::1]/'), policy)).toThrow(/local network/);
    expect(() => checkUrl(new URL('http://169.254.169.254/latest/meta-data'), { access: 'all', allowedHosts: [] })).toThrow(
      /never reachable/,
    );
    expect(() => checkUrl(new URL('http://0x7f000001/'), policy)).toThrow(/local network/); // the URL parser makes it 127.0.0.1
    expect(() => checkUrl(new URL('ftp://example.com/'), { access: 'all', allowedHosts: [] })).toThrow(/http and https/);
    expect(() => checkUrl(new URL('https://example.com/'), { access: 'all', allowedHosts: ['api.example.com'] })).toThrow(
      /allowed hosts/,
    );
    expect(() => checkUrl(new URL('https://example.com/'), { access: 'off', allowedHosts: [] })).toThrow(/turned off/);
    expect(() => checkUrl(new URL('https://8.8.8.8/'), policy)).not.toThrow();
  });
});
