import { describe, expect, it } from 'vitest';
import { ipv6GroupsToBigInt, parseIpv6Groups } from '../src/ip.js';

/**
 * `parseIpv6Groups` replaced three hand-written IPv6 parsers that differed only
 * in the IPv4 tail they accepted. The originals are kept here verbatim as
 * oracles: every text must be accepted or refused exactly as before, with the
 * same value, by each caller's configuration of the shared core.
 */

/** network-host.ts: canonical dotted quad (no leading zeros). */
function canonicalTail(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/** outbound-url.ts: any 1-3 digit octets, leading zeros tolerated. */
function lenientTail(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    octets.push(octet);
  }
  return octets;
}

function legacyNetworkHost(host: string): number[] | null {
  let text = host;
  const tail: number[] = [];
  const lastColon = text.lastIndexOf(':');
  const lastPart = text.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    const v4 = canonicalTail(lastPart);
    if (!v4) return null;
    const [a = 0, b = 0, c = 0, d = 0] = v4;
    tail.push((a << 8) | b, (c << 8) | d);
    text = text.slice(0, lastColon + 1);
    if (!text.endsWith('::')) text = text.slice(0, -1);
  }
  const toGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const groups: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };
  const halves = text.split('::');
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const groups = toGroups(text);
    if (!groups) return null;
    const all = [...groups, ...tail];
    return all.length === 8 ? all : null;
  }
  const head = toGroups(halves[0] as string);
  const rest = toGroups(halves[1] as string);
  if (!head || !rest) return null;
  const known = head.length + rest.length + tail.length;
  if (known > 7) return null;
  return [...head, ...new Array<number>(8 - known).fill(0), ...rest, ...tail];
}

function legacyOutboundUrl(text: string): number[] | null {
  let body = text;
  const tail: number[] = [];
  const lastColon = text.lastIndexOf(':');
  const lastGroup = text.slice(lastColon + 1);
  if (lastGroup.includes('.')) {
    const octets = lenientTail(lastGroup);
    if (octets === null) return null;
    const v4 = octets.reduce((value, octet) => value * 256 + octet, 0);
    tail.push(Math.floor(v4 / 65536), v4 % 65536);
    body = text.slice(0, lastColon + 1);
    if (!body.endsWith('::')) body = body.slice(0, -1);
  }
  const halves = body.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (half: string): number[] | null => {
    if (half === '') return [];
    const groups: number[] = [];
    for (const group of half.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0] as string);
  const rest = halves.length === 2 ? parseGroups(halves[1] as string) : [];
  if (head === null || rest === null) return null;
  const explicit = head.length + rest.length + tail.length;
  if (halves.length === 1) {
    return explicit === 8 ? [...head, ...tail] : null;
  }
  if (explicit > 7) return null;
  return [...head, ...new Array<number>(8 - explicit).fill(0), ...rest, ...tail];
}

function legacyBannedIp(text: string): bigint | null {
  const doubleColon = text.indexOf('::');
  if (doubleColon !== text.lastIndexOf('::')) return null;
  const [head = '', tail = ''] =
    doubleColon === -1 ? [text, ''] : [text.slice(0, doubleColon), text.slice(doubleColon + 2)];
  const headParts = head === '' ? [] : head.split(':');
  const tailParts = tail === '' ? [] : tail.split(':');
  if (
    headParts
      .concat(tailParts)
      .some((part) => part === '' || part.length > 4 || !/^[0-9a-fA-F]+$/.test(part))
  ) {
    return null;
  }
  const groups = headParts.length + tailParts.length;
  if (doubleColon === -1 && groups !== 8) return null;
  if (doubleColon !== -1 && groups > 7) return null;
  const zeros = 8 - groups;
  const parts = [...headParts, ...Array<string>(zeros).fill('0'), ...tailParts];
  let value = 0n;
  for (const part of parts) {
    value = (value << 16n) | BigInt(Number.parseInt(part, 16));
  }
  return value;
}

const noTail = () => null;

/** Every text each parser must treat identically: tricky literals plus seeded random mutations. */
function corpus(): string[] {
  const fixed = [
    '::ffff:1.2.3.4',
    '::ffff:01.2.3.4',
    '::ffff:001.002.003.004',
    '::ffff:0x7f.0.0.1',
    '::ffff:0177.0.0.1',
    '::ffff:1.2.3',
    '::ffff:1.2.3.4.5',
    '::ffff:256.1.1.1',
    '::1.2.3.4',
    '1::1.2.3.4',
    '1:2:3:4:5:6:1.2.3.4',
    '1:2:3:4:5:6:7:1.2.3.4',
    'fe80::1%eth0',
    'FE80::1',
    '2001:DB8::1',
    '::',
    ':::',
    '1::2::3',
    '1:::2',
    ':1::2',
    '1::2:',
    '12345::1',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4:5:6:7:8::',
    '',
    ':',
  ];
  let seed = 0x2f6e2b1;
  const random = (limit: number): number => {
    seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x297a2d39) | 0;
    return (seed >>> 0) % limit;
  };
  const alphabet = ['0', '1', '7', 'f', 'F', 'a', 'g', ':', ':', ':', '.', '.', '%', '2', '5'];
  const generated: string[] = [];
  for (let i = 0; i < 20_000; i += 1) {
    const length = 1 + random(24);
    let text = '';
    for (let j = 0; j < length; j += 1) text += alphabet[random(alphabet.length)];
    generated.push(text);
  }
  const mutated = fixed.flatMap((text) => {
    const variants: string[] = [];
    for (let i = 0; i < 40; i += 1) {
      const cut = random(text.length + 1);
      variants.push(
        text.slice(0, cut) + alphabet[random(alphabet.length)] + text.slice(cut + random(2)),
      );
    }
    return variants;
  });
  return [...fixed, ...generated, ...mutated];
}

describe('parseIpv6Groups parity with the parsers it replaced', () => {
  const texts = corpus();

  it('matches the network-host parser with a canonical dotted-quad tail', () => {
    for (const text of texts) {
      expect(parseIpv6Groups(text, canonicalTail), JSON.stringify(text)).toEqual(
        legacyNetworkHost(text.toLowerCase()),
      );
    }
  });

  it('matches the outbound-url parser with a lenient dotted-quad tail', () => {
    for (const text of texts) {
      expect(parseIpv6Groups(text, lenientTail), JSON.stringify(text)).toEqual(
        legacyOutboundUrl(text),
      );
    }
  });

  it('matches the banned-ips parser when every dotted tail is refused', () => {
    for (const text of texts) {
      const groups = parseIpv6Groups(text, noTail);
      expect(groups === null ? null : ipv6GroupsToBigInt(groups), JSON.stringify(text)).toEqual(
        legacyBannedIp(text),
      );
    }
  });

  it('accepts a meaningful share of the corpus, so the comparison is not vacuous', () => {
    const accepted = texts.filter((text) => parseIpv6Groups(text, lenientTail) !== null);
    expect(accepted.length).toBeGreaterThan(50);
    expect(accepted.length).toBeLessThan(texts.length);
  });
});
