import { isPrivateNetworkAddress, isRestrictedNetworkHost } from '@squad/shared-types';
import { describe, expect, it } from 'vitest';
import { parseIpAddress } from '../src/banned-ips.js';
import { isPublicUnicastAddress } from '../src/outbound-url.js';

/**
 * Frozen behaviour of the three IPv6 literal parsers that used to be separate
 * copies (shared-types `network-host`, shared-config `outbound-url` and
 * `banned-ips`), captured before they were unified on `parseIpv6Groups`. Each
 * caller keeps its own IPv4 and range rules, so the same text is deliberately
 * accepted by one and refused by another (dotted tails: canonical in
 * network-host, leading zeros tolerated in outbound-url, refused in banned-ips).
 *
 * Columns: text, isRestrictedNetworkHost, isPrivateNetworkAddress,
 * isPublicUnicastAddress, parseIpAddress as `<family>:<hex value>` (or null).
 */
type Row = readonly [
  text: string,
  restricted: boolean,
  isPrivate: boolean,
  publicUnicast: boolean,
  bannedIp: string | null,
];

const CASES: readonly Row[] = [
  ['::ffff:1.2.3.4', false, false, true, null],
  ['::ffff:01.2.3.4', true, false, true, null],
  ['::ffff:1.2.3.04', true, false, true, null],
  ['::ffff:001.002.003.004', true, false, true, null],
  ['::ffff:1.2.3', true, false, false, null],
  ['::ffff:1.2.3.4.5', true, false, false, null],
  ['::ffff:256.1.1.1', true, false, false, null],
  ['::ffff:0x7f.0.0.1', true, false, false, null],
  ['::ffff:0177.0.0.1', true, false, false, null],
  ['::ffff:127.0.0.1', true, false, false, null],
  ['::ffff:10.0.0.1', false, true, false, null],
  ['::ffff:8.8.8.8', false, false, true, null],
  ['::ffff:7f00:1', true, false, false, '6:ffff7f000001'],
  ['::ffff:808:808', false, false, true, '6:ffff08080808'],
  ['::1.2.3.4', false, false, false, null],
  ['::8.8.8.8', false, false, false, null],
  ['1::1.2.3.4', false, false, true, null],
  ['1:2:3:4:5:6:1.2.3.4', false, false, true, null],
  ['1:2:3:4:5:6:7:1.2.3.4', true, false, false, null],
  ['1:2:3:4:5:1.2.3.4', true, false, false, null],
  ['1.2.3.4::', true, false, false, null],
  ['::1.2.3.4:5', true, false, false, null],
  ['1.2.3.4', false, false, true, '4:1020304'],
  ['64:ff9b::8.8.8.8', false, false, true, null],
  ['64:ff9b::127.0.0.1', true, false, false, null],
  ['64:ff9b::0808:0808', false, false, true, '6:64ff9b000000000000000008080808'],
  ['2002:808:808::1', false, false, true, '6:20020808080800000000000000000001'],
  ['2001:db8::1', false, false, false, '6:20010db8000000000000000000000001'],
  ['2001:DB8::1', false, false, false, '6:20010db8000000000000000000000001'],
  ['2001:4860:4860::8888', false, false, true, '6:20014860486000000000000000008888'],
  ['2606:4700:4700::1111', false, false, true, '6:26064700470000000000000000001111'],
  ['FE80::1', true, false, false, '6:fe800000000000000000000000000001'],
  ['fe80::1%eth0', true, false, false, null],
  ['fe80::1%25eth0', true, false, false, null],
  ['2001:4860::8888%1', true, false, false, null],
  ['::1%lo', true, false, false, null],
  ['::%0', true, false, false, null],
  ['[::1]', true, false, false, null],
  ['[2001:4860:4860::8888]', false, false, false, null],
  ['::', true, false, false, '6:0'],
  [':::', true, false, false, null],
  ['::::', true, false, false, null],
  ['1::', false, false, true, '6:10000000000000000000000000000'],
  ['::1', true, false, false, '6:1'],
  ['1::2', false, false, true, '6:10000000000000000000000000002'],
  ['1:2:3:4:5:6:7::', false, false, true, '6:10002000300040005000600070000'],
  ['::2:3:4:5:6:7:8', false, false, true, '6:2000300040005000600070008'],
  ['1:2:3:4:5:6:7:8', false, false, true, '6:10002000300040005000600070008'],
  ['1:2:3:4:5:6:7:8:9', true, false, false, null],
  ['1:2:3:4:5:6:7', true, false, false, null],
  ['1:2:3:4:5:6:7:', true, false, false, null],
  [':1:2:3:4:5:6:7', true, false, false, null],
  ['1::2::3', true, false, false, null],
  ['1:::2', true, false, false, null],
  [':1::2', true, false, false, null],
  ['1::2:', true, false, false, null],
  ['12345::1', true, false, false, null],
  ['0000:0000:0000:0000:0000:0000:0000:0001', true, false, false, '6:1'],
  ['0:0:0:0:0:ffff:1.2.3.4', false, false, true, null],
  ['0:0:0:0:0:0:1.2.3.4', false, false, false, null],
  ['0:0:0:0:0:0:0.0.0.1', true, false, false, null],
  ['0:0:0:0:0:0:0.0.0.0', true, false, false, null],
  ['g::1', true, false, false, null],
  ['z:z:z:z:z:z:z:z', true, false, false, null],
  ['1:2:3:4:5:6:7:8%eth0', true, false, false, null],
  [' ::1', true, false, false, null],
  ['::1 ', true, false, false, null],
  ['', true, false, false, null],
  [':', true, false, false, null],
  ['0x7f.0.0.1', true, false, false, null],
  ['127.1', true, false, false, null],
  ['2130706433', true, false, false, null],
  ['0177.0.0.1', true, false, false, null],
  ['127.0.0.1', true, false, false, '4:7f000001'],
  ['127.000.000.001', true, false, false, null],
  ['08.8.8.8', true, false, true, null],
  ['8.8.8.08', true, false, true, null],
  ['8.8.8.8', false, false, true, '4:8080808'],
  ['1.1.1.1', false, false, true, '4:1010101'],
  ['192.168.1.1', false, true, false, '4:c0a80101'],
  ['100.64.0.1', false, true, false, '4:64400001'],
  ['fc00::1', false, true, false, '6:fc000000000000000000000000000001'],
  ['fd12:3456::1', false, true, false, '6:fd123456000000000000000000000001'],
  ['fec0::1', false, false, false, '6:fec00000000000000000000000000001'],
  ['ff02::1', true, false, false, '6:ff020000000000000000000000000001'],
  ['100::1', false, false, false, '6:1000000000000000000000000000001'],
  ['100::', false, false, false, '6:1000000000000000000000000000000'],
  ['3fff::1', false, false, false, '6:3fff0000000000000000000000000001'],
  ['5f00::1', false, false, false, '6:5f000000000000000000000000000001'],
  ['2001::1', false, false, false, '6:20010000000000000000000000000001'],
  ['2001:2::1', false, false, false, '6:20010002000000000000000000000001'],
  ['2001:200::1', false, false, true, '6:20010200000000000000000000000001'],
  ['64:ff9b:1::1', false, false, false, '6:64ff9b000100000000000000000001'],
  ['1.2.3.4/32', false, false, false, null],
  ['a:b:c:d:e:f:0:1', false, false, true, '6:a000b000c000d000e000f00000001'],
  ['A:B:C:D:E:F:0:1', false, false, true, '6:a000b000c000d000e000f00000001'],
  ['1:2:3:4:5:6:7:8::', true, false, false, null],
  ['::1:2:3:4:5:6:7:8', true, false, false, null],
  ['1:2:3:4:5:6:7::8', true, false, false, null],
  ['1:2:3:4::5:6:7:8', true, false, false, null],
  [
    'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    true,
    false,
    false,
    '6:ffffffffffffffffffffffffffffffff',
  ],
  ['2001:db8::', false, false, false, '6:20010db8000000000000000000000000'],
  ['2001:db8:0:0:0:0:0:0', false, false, false, '6:20010db8000000000000000000000000'],
  ['0:0:0:0:0:0:0:0', true, false, false, '6:0'],
  ['ffff::', true, false, false, '6:ffff0000000000000000000000000000'],
  ['::ffff', true, false, false, '6:ffff'],
  ['::ffff:0:0', true, false, false, '6:ffff00000000'],
  ['::ffff:ffff:ffff', true, false, false, '6:ffffffffffff'],
];

describe('IP literal parsing parity across network-host, outbound-url and banned-ips', () => {
  it.each(CASES)('%s: restricted=%s', (text, restricted) => {
    expect(isRestrictedNetworkHost(text)).toBe(restricted);
  });

  it.each(CASES)('%s: private=%s', (text, _restricted, isPrivate) => {
    expect(isPrivateNetworkAddress(text)).toBe(isPrivate);
  });

  it.each(CASES)('%s: publicUnicast=%s', (text, _restricted, _private, publicUnicast) => {
    expect(isPublicUnicastAddress(text)).toBe(publicUnicast);
  });

  it.each(CASES)('%s: bannedIp=%s', (text, _restricted, _private, _public, bannedIp) => {
    const parsed = parseIpAddress(text);
    expect(parsed ? `${parsed.family}:${parsed.value.toString(16)}` : null).toBe(bannedIp);
  });
});
