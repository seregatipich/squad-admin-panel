import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMmdbLookup } from '../src/geoip/mmdb.js';
import { NULL_GEO, resolveGeo } from '../src/geoip/resolver.js';

/**
 * Builds tiny MaxMind DB (v2.0, 24-bit records) files in memory so the lookup
 * closure of `createMmdbLookup` runs against a real reader instead of a stub.
 * Format reference: https://maxmind.github.io/MaxMind-DB/
 */
type MmdbValue = string | number | MmdbValue[] | { [key: string]: MmdbValue };

const SEPARATOR_BYTES = 16;
const RECORD_BYTES = 3;

function control(typeNumber: number, size: number): Buffer {
  // Sizes stay below 29 here, so the length always fits the control byte.
  if (typeNumber <= 7) return Buffer.from([(typeNumber << 5) | size]);
  return Buffer.from([size, typeNumber - 7]);
}

function minimalUint(value: number): Buffer {
  const bytes: number[] = [];
  for (let rest = value; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from(bytes);
}

function encode(
  value: MmdbValue,
  kind: 'uint16' | 'uint32' | 'uint64' | 'double' | 'auto' = 'auto',
): Buffer {
  if (Array.isArray(value)) {
    return Buffer.concat([control(11, value.length), ...value.map((item) => encode(item))]);
  }
  if (typeof value === 'string') {
    const text = Buffer.from(value, 'utf8');
    return Buffer.concat([control(2, text.length), text]);
  }
  if (typeof value === 'number') {
    if (kind === 'double' || (kind === 'auto' && !Number.isInteger(value))) {
      const buffer = Buffer.alloc(8);
      buffer.writeDoubleBE(value);
      return Buffer.concat([control(3, 8), buffer]);
    }
    const body = minimalUint(value);
    const typeNumber = { uint16: 5, uint32: 6, uint64: 9, auto: 6 }[kind as 'uint16'];
    return Buffer.concat([control(typeNumber, body.length), body]);
  }
  const entries = Object.entries(value);
  return Buffer.concat([
    control(7, entries.length),
    ...entries.flatMap(([key, item]) => [encode(key), encode(item)]),
  ]);
}

interface TrieNode {
  children: [TrieNode | null, TrieNode | null];
  dataOffset?: number;
}

interface Network {
  /** Address bits as a '0'/'1' string, e.g. the first 24 bits of an IPv4 /24. */
  bits: string;
  record: MmdbValue;
}

function bitsOfIpv4(address: string, prefix: number): string {
  return address
    .split('.')
    .map((octet) => Number(octet).toString(2).padStart(8, '0'))
    .join('')
    .slice(0, prefix);
}

function bitsOfIpv6Hextets(hextets: number[], prefix: number): string {
  return hextets
    .map((hextet) => hextet.toString(2).padStart(16, '0'))
    .join('')
    .padEnd(128, '0')
    .slice(0, prefix);
}

function buildMmdb(ipVersion: 4 | 6, networks: Network[]): Buffer {
  const dataParts: Buffer[] = [];
  let dataLength = 0;
  const root: TrieNode = { children: [null, null] };
  for (const network of networks) {
    const encoded = encode(network.record);
    const dataOffset = dataLength;
    dataParts.push(encoded);
    dataLength += encoded.length;
    let node = root;
    for (const bit of network.bits) {
      const index = bit === '0' ? 0 : 1;
      node.children[index] ??= { children: [null, null] };
      node = node.children[index] as TrieNode;
    }
    node.dataOffset = dataOffset;
  }

  const ordered: TrieNode[] = [];
  const queue = [root];
  while (queue.length > 0) {
    const node = queue.shift() as TrieNode;
    ordered.push(node);
    for (const child of node.children) {
      if (child && child.dataOffset === undefined) queue.push(child);
    }
  }
  const nodeCount = ordered.length;
  const indexOf = new Map(ordered.map((node, index) => [node, index]));
  const recordFor = (child: TrieNode | null): number => {
    if (!child) return nodeCount;
    if (child.dataOffset !== undefined) return nodeCount + SEPARATOR_BYTES + child.dataOffset;
    return indexOf.get(child) as number;
  };
  const tree = Buffer.alloc(nodeCount * RECORD_BYTES * 2);
  ordered.forEach((node, index) => {
    node.children.forEach((child, side) => {
      tree.writeUIntBE(
        recordFor(child),
        index * RECORD_BYTES * 2 + side * RECORD_BYTES,
        RECORD_BYTES,
      );
    });
  });

  const metadata = Buffer.concat([
    control(7, 9),
    ...(
      [
        ['binary_format_major_version', encode(2, 'uint16')],
        ['binary_format_minor_version', encode(0, 'uint16')],
        ['build_epoch', encode(1_700_000_000, 'uint64')],
        ['database_type', encode('GeoLite2-City')],
        ['description', encode({ en: 'fixture' })],
        ['ip_version', encode(ipVersion, 'uint16')],
        ['languages', encode(['en'])],
        ['node_count', encode(nodeCount, 'uint32')],
        ['record_size', encode(24, 'uint16')],
      ] as Array<[string, Buffer]>
    ).flatMap(([key, value]) => [encode(key), value]),
  ]);

  return Buffer.concat([
    tree,
    Buffer.alloc(SEPARATOR_BYTES),
    ...dataParts,
    Buffer.from([0xab, 0xcd, 0xef]),
    Buffer.from('MaxMind.com'),
    metadata,
  ]);
}

const BERLIN = {
  country: { iso_code: 'DE', names: { en: 'Germany' } },
  subdivisions: [{ names: { en: 'Land Berlin' } }, { names: { en: 'Berlin Mitte' } }],
  city: { names: { en: 'Berlin' } },
  location: { time_zone: 'Europe/Berlin', latitude: 52.52, longitude: 13.405 },
};
const COUNTRY_ONLY = { country: { iso_code: 'FR', names: { en: 'France' } } };

describe('createMmdbLookup against a real database file', () => {
  let directory: string;
  let ipv4Path: string;
  let ipv6Path: string;
  let truncatedPath: string;
  let noMetadataPath: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'squad-mmdb-'));
    const ipv4 = buildMmdb(4, [
      { bits: bitsOfIpv4('203.0.113.0', 24), record: BERLIN },
      { bits: bitsOfIpv4('198.51.100.0', 24), record: COUNTRY_ONLY },
    ]);
    ipv4Path = join(directory, 'city-v4.mmdb');
    await writeFile(ipv4Path, ipv4);

    ipv6Path = join(directory, 'city-v6.mmdb');
    await writeFile(
      ipv6Path,
      buildMmdb(6, [{ bits: bitsOfIpv6Hextets([0x2001, 0x0db8], 32), record: BERLIN }]),
    );

    truncatedPath = join(directory, 'truncated.mmdb');
    await writeFile(truncatedPath, ipv4.subarray(0, 40));
    noMetadataPath = join(directory, 'no-metadata.mmdb');
    await writeFile(noMetadataPath, Buffer.alloc(256, 7));
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('maps a hit to the geo fields, taking the last subdivision as the region', async () => {
    const lookup = await createMmdbLookup(ipv4Path);

    expect(lookup?.lookup('203.0.113.77')).toEqual({
      countryCode: 'DE',
      countryName: 'Germany',
      region: 'Berlin Mitte',
      city: 'Berlin',
      timezoneOffset: 'Europe/Berlin',
      latitude: 52.52,
      longitude: 13.405,
    });
  });

  it('leaves the fields a record does not carry null', async () => {
    const lookup = await createMmdbLookup(ipv4Path);

    expect(lookup?.lookup('198.51.100.9')).toEqual({
      countryCode: 'FR',
      countryName: 'France',
      region: null,
      city: null,
      timezoneOffset: null,
      latitude: null,
      longitude: null,
    });
  });

  it('answers null for an address no network covers', async () => {
    const lookup = await createMmdbLookup(ipv4Path);

    expect(lookup?.lookup('192.0.2.1')).toBeNull();
    expect(lookup?.lookup('203.0.114.1')).toBeNull();
    expect(lookup?.lookup('203.0.112.255')).toBeNull();
  });

  it('resolves both ends of a network', async () => {
    const lookup = await createMmdbLookup(ipv4Path);

    expect(lookup?.lookup('203.0.113.0')?.countryCode).toBe('DE');
    expect(lookup?.lookup('203.0.113.255')?.countryCode).toBe('DE');
  });

  it('looks up IPv6 addresses in an IPv6 database', async () => {
    const lookup = await createMmdbLookup(ipv6Path);

    expect(lookup?.lookup('2001:db8::1')?.city).toBe('Berlin');
    expect(lookup?.lookup('2001:db9::1')).toBeNull();
  });

  it('never throws through resolveGeo for malformed addresses', async () => {
    const lookup = await createMmdbLookup(ipv4Path);

    expect(resolveGeo(lookup, 'not-an-ip')).toEqual(NULL_GEO);
    expect(resolveGeo(lookup, '')).toEqual(NULL_GEO);
    expect(resolveGeo(lookup, '2001:db8::1')).toEqual(NULL_GEO);
  });

  it('serves repeated lookups from one opened reader', async () => {
    const lookup = await createMmdbLookup(ipv4Path);

    const countries = ['203.0.113.1', '198.51.100.1', '203.0.113.2'].map(
      (ip) => lookup?.lookup(ip)?.countryCode,
    );

    expect(countries).toEqual(['DE', 'FR', 'DE']);
  });

  it('returns null for a truncated database and for a file without metadata', async () => {
    expect(await createMmdbLookup(truncatedPath)).toBeNull();
    expect(await createMmdbLookup(noMetadataPath)).toBeNull();
  });

  it('returns null for a directory, a missing file and an empty path', async () => {
    expect(await createMmdbLookup(directory)).toBeNull();
    expect(await createMmdbLookup(join(directory, 'missing.mmdb'))).toBeNull();
    expect(await createMmdbLookup('')).toBeNull();
    expect(await createMmdbLookup(null)).toBeNull();
    expect(await createMmdbLookup(undefined)).toBeNull();
  });
});
