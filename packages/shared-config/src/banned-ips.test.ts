import { describe, expect, it } from 'vitest';
import {
  buildBannedIpKickMessage,
  ipMatchesPattern,
  parseIpAddress,
  parseIpPattern,
} from './banned-ips.js';

describe('parseIpAddress', () => {
  it('parses IPv4', () => {
    expect(parseIpAddress('192.168.0.1')).toEqual({ family: 4, value: 0xc0a80001n });
    expect(parseIpAddress('0.0.0.0')).toEqual({ family: 4, value: 0n });
    expect(parseIpAddress('255.255.255.255')).toEqual({ family: 4, value: 0xffffffffn });
  });

  it('rejects malformed IPv4', () => {
    expect(parseIpAddress('256.0.0.1')).toBeNull();
    expect(parseIpAddress('1.2.3')).toBeNull();
    expect(parseIpAddress('1.2.3.4.5')).toBeNull();
    expect(parseIpAddress('01.2.3.4')).toBeNull();
    expect(parseIpAddress('1.2.3.-4')).toBeNull();
    expect(parseIpAddress('')).toBeNull();
  });

  it('parses IPv6 with and without ::', () => {
    expect(parseIpAddress('::1')).toEqual({ family: 6, value: 1n });
    expect(parseIpAddress('2001:db8::1')).toEqual({
      family: 6,
      value: 0x20010db8000000000000000000000001n,
    });
    expect(parseIpAddress('fe80:0:0:0:0:0:0:1')).toEqual({
      family: 6,
      value: 0xfe800000000000000000000000000001n,
    });
  });

  it('rejects malformed IPv6', () => {
    expect(parseIpAddress('::1::2')).toBeNull();
    expect(parseIpAddress('12345::')).toBeNull();
    expect(parseIpAddress('gg::1')).toBeNull();
    expect(parseIpAddress('1:2:3:4:5:6:7')).toBeNull();
    expect(parseIpAddress('1:2:3:4:5:6:7:8:9')).toBeNull();
  });
});

describe('parseIpPattern', () => {
  it('parses bare addresses', () => {
    const v4 = parseIpPattern('203.0.113.7');
    expect(v4).toMatchObject({ family: 4 });
    const v6 = parseIpPattern('2001:db8::42');
    expect(v6).toMatchObject({ family: 6 });
  });

  it('parses CIDR and normalizes host bits', () => {
    const rule = parseIpPattern('203.0.113.77/24');
    expect(rule).not.toBeNull();
    expect(rule?.network).toBe(parseIpAddress('203.0.113.0')?.value);
    expect(rule?.broadcast).toBe(parseIpAddress('203.0.113.255')?.value);
  });

  it('accepts /32 and /0 and full-length IPv6 prefixes', () => {
    expect(parseIpPattern('10.0.0.1/32')?.network).toBe(0x0a000001n);
    expect(parseIpPattern('0.0.0.0/0')?.broadcast).toBe(0xffffffffn);
    expect(parseIpPattern('2001:db8::/32')).not.toBeNull();
    expect(parseIpPattern('::/0')?.broadcast).toBe((1n << 128n) - 1n);
  });

  it('rejects invalid prefixes and garbage', () => {
    expect(parseIpPattern('10.0.0.0/33')).toBeNull();
    expect(parseIpPattern('10.0.0.0/-1')).toBeNull();
    expect(parseIpPattern('10.0.0.0/')).toBeNull();
    expect(parseIpPattern('10.0.0.0/24/8')).toBeNull();
    expect(parseIpPattern('hello')).toBeNull();
    expect(parseIpPattern('203.0.113.0/16x')).toBeNull();
    expect(parseIpPattern('2001:db8::1/129')).toBeNull();
    expect(parseIpPattern('')).toBeNull();
  });
});

describe('ipMatchesPattern', () => {
  it('matches inside and at CIDR edges, rejects outside', () => {
    const rule = parseIpPattern('203.0.113.0/24');
    if (!rule) throw new Error('parse failed');
    expect(ipMatchesPattern('203.0.113.0', rule)).toBe(true);
    expect(ipMatchesPattern('203.0.113.255', rule)).toBe(true);
    expect(ipMatchesPattern('203.0.113.42', rule)).toBe(true);
    expect(ipMatchesPattern('203.0.114.0', rule)).toBe(false);
    expect(ipMatchesPattern('203.0.112.255', rule)).toBe(false);
  });

  it('bare address matches only itself', () => {
    const rule = parseIpPattern('10.1.2.3');
    if (!rule) throw new Error('parse failed');
    expect(ipMatchesPattern('10.1.2.3', rule)).toBe(true);
    expect(ipMatchesPattern('10.1.2.4', rule)).toBe(false);
  });

  it('IPv6 CIDR matches expanded and compressed forms', () => {
    const rule = parseIpPattern('2001:db8::/32');
    if (!rule) throw new Error('parse failed');
    expect(ipMatchesPattern('2001:db8::1', rule)).toBe(true);
    expect(ipMatchesPattern('2001:db8:ffff::1', rule)).toBe(true);
    expect(ipMatchesPattern('2001:db9::1', rule)).toBe(false);
  });

  it('never crosses address families or malformed input', () => {
    const v4 = parseIpPattern('10.0.0.0/8');
    const v6 = parseIpPattern('2001:db8::/32');
    if (!v4 || !v6) throw new Error('parse failed');
    expect(ipMatchesPattern('2001:db8::1', v4)).toBe(false);
    expect(ipMatchesPattern('10.0.0.1', v6)).toBe(false);
    expect(ipMatchesPattern('not-an-ip', v4)).toBe(false);
    expect(ipMatchesPattern('', v4)).toBe(false);
  });
});

describe('IPv6 compression limits', () => {
  it('rejects a "::" that stands for no group at all', () => {
    expect(parseIpAddress('1:2:3:4:5:6:7::8')).toBeNull();
    expect(parseIpAddress('1:2:3:4:5:6:7::')).not.toBeNull();
  });
});

describe('buildBannedIpKickMessage', () => {
  it('embeds the reason and stays under the length cap', () => {
    const msg = buildBannedIpKickMessage('читер');
    expect(msg).toContain('читер');
    expect(msg).toContain('Вы кикнуты');
    expect(msg).toContain('Kicked');
    expect(msg.length).toBeLessThanOrEqual(280);
  });

  it('handles a missing reason and strips control chars', () => {
    expect(buildBannedIpKickMessage(null)).toBe(
      'Вы кикнуты: заблокированный IP / Kicked: banned IP',
    );
    expect(buildBannedIpKickMessage('a\nb\0c')).not.toMatch(/[\r\n\0]/);
  });
});
