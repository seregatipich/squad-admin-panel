import { describe, expect, it } from 'vitest';
import { ipv6GroupsToBigInt, parseIpv6Groups } from '../src/ip.js';

const dottedQuad = (text: string): number[] | null => {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map(Number);
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)
    ? octets
    : null;
};
const noIpv4Tail = () => null;

describe('parseIpv6Groups', () => {
  it.each([
    ['1:2:3:4:5:6:7:8', [1, 2, 3, 4, 5, 6, 7, 8]],
    ['::', [0, 0, 0, 0, 0, 0, 0, 0]],
    ['::1', [0, 0, 0, 0, 0, 0, 0, 1]],
    ['1::', [1, 0, 0, 0, 0, 0, 0, 0]],
    ['1::8', [1, 0, 0, 0, 0, 0, 0, 8]],
    ['1:2:3:4:5:6:7::', [1, 2, 3, 4, 5, 6, 7, 0]],
    ['::2:3:4:5:6:7:8', [0, 2, 3, 4, 5, 6, 7, 8]],
    ['2001:db8::1', [0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]],
    ['2001:DB8::FFFF', [0x2001, 0xdb8, 0, 0, 0, 0, 0, 0xffff]],
    ['0:0:0:0:0:0:0:1', [0, 0, 0, 0, 0, 0, 0, 1]],
  ])('expands %s', (text, groups) => {
    expect(parseIpv6Groups(text, noIpv4Tail)).toEqual(groups);
  });

  it.each([
    ['::ffff:1.2.3.4', [0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]],
    ['::1.2.3.4', [0, 0, 0, 0, 0, 0, 0x0102, 0x0304]],
    ['1::1.2.3.4', [1, 0, 0, 0, 0, 0, 0x0102, 0x0304]],
    ['1:2:3:4:5:6:1.2.3.4', [1, 2, 3, 4, 5, 6, 0x0102, 0x0304]],
    ['::255.255.255.255', [0, 0, 0, 0, 0, 0, 0xffff, 0xffff]],
  ])('folds the dotted tail of %s into the last two groups', (text, groups) => {
    expect(parseIpv6Groups(text, dottedQuad)).toEqual(groups);
  });

  it('hands only the text after the last colon to the tail parser', () => {
    const seen: string[] = [];
    parseIpv6Groups('::ffff:1.2.3.4', (tail) => {
      seen.push(tail);
      return [1, 2, 3, 4];
    });
    expect(seen).toEqual(['1.2.3.4']);
  });

  it('refuses a dotted tail the caller rejects', () => {
    expect(parseIpv6Groups('::ffff:1.2.3.4', noIpv4Tail)).toBeNull();
    expect(parseIpv6Groups('::ffff:1.2.3', dottedQuad)).toBeNull();
    expect(parseIpv6Groups('::ffff:256.0.0.1', dottedQuad)).toBeNull();
  });

  it.each([
    ['empty text', ''],
    ['a lone colon', ':'],
    ['three colons', ':::'],
    ['two compressions', '1::2::3'],
    ['a compression glued to a colon', '1:::2'],
    ['a leading single colon', ':1:2:3:4:5:6:7'],
    ['a trailing single colon', '1:2:3:4:5:6:7:'],
    ['too few groups without compression', '1:2:3:4:5:6:7'],
    ['too many groups', '1:2:3:4:5:6:7:8:9'],
    ['eight groups plus a compression', '1:2:3:4:5:6:7:8::'],
    ['a compression that stands for no group', '1:2:3:4::5:6:7:8'],
    ['a group longer than four digits', '12345::1'],
    ['a non-hex group', 'g::1'],
    ['a zone id', 'fe80::1%eth0'],
    ['a dotted quad without any colon', '1.2.3.4'],
    ['a dot outside the tail', '1.2::3'],
    ['an empty head group', ':1::2'],
    ['an empty tail group', '1::2:'],
  ])('refuses %s', (_name, text) => {
    expect(parseIpv6Groups(text, dottedQuad)).toBeNull();
  });

  it('counts the dotted tail towards the group limit', () => {
    expect(parseIpv6Groups('1:2:3:4:5:6:7:1.2.3.4', dottedQuad)).toBeNull();
    expect(parseIpv6Groups('1:2:3:4:5:1.2.3.4', dottedQuad)).toBeNull();
  });
});

describe('ipv6GroupsToBigInt', () => {
  it('folds the groups big-endian', () => {
    expect(ipv6GroupsToBigInt([0, 0, 0, 0, 0, 0, 0, 1])).toBe(1n);
    expect(ipv6GroupsToBigInt([1, 0, 0, 0, 0, 0, 0, 0])).toBe(1n << 112n);
    expect(ipv6GroupsToBigInt([0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304])).toBe(0xffff01020304n);
    expect(ipv6GroupsToBigInt(new Array<number>(8).fill(0xffff))).toBe((1n << 128n) - 1n);
  });
});
