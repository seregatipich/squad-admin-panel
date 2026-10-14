import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUST_PROXY,
  isValidTrustProxy,
  parseTrustProxy,
} from '../../src/lib/trust-proxy.js';

describe('parseTrustProxy', () => {
  it.each([undefined, '', '   '])(
    'falls back to the loopback and private-range default for %j',
    (raw) => {
      expect(parseTrustProxy(raw)).toBe(DEFAULT_TRUST_PROXY);
      expect(DEFAULT_TRUST_PROXY).toBe('loopback,uniquelocal');
    },
  );

  it.each(['false', 'none', '0'])('trusts no peer for %j', (raw) => {
    expect(parseTrustProxy(raw)).toBe(false);
  });

  it('reads a whole number as a hop count: only the nearest N peers are trusted', () => {
    const oneHop = parseTrustProxy('1');
    const twoHops = parseTrustProxy(' 2 ');
    if (typeof oneHop !== 'function' || typeof twoHops !== 'function') {
      throw new Error('a hop count must parse to a predicate');
    }
    expect([oneHop('172.18.0.5', 0), oneHop('203.0.113.9', 1)]).toEqual([true, false]);
    expect([twoHops('172.18.0.5', 0), twoHops('10.0.0.2', 1), twoHops('203.0.113.9', 2)]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('accepts keywords, addresses and CIDR blocks and normalizes the spacing', () => {
    expect(parseTrustProxy('loopback, 10.9.0.0/16 ,fd00::1,linklocal')).toBe(
      'loopback,10.9.0.0/16,fd00::1,linklocal',
    );
  });

  it('refuses true, which would trust every hop', () => {
    expect(() => parseTrustProxy('true')).toThrow(/trusts every hop/);
  });

  it.each(['everyone', 'loopback,', '10.0.0.1/8', '300.1.1.1', 'a,b'])(
    'refuses the entry list %j',
    (raw) => {
      expect(() => parseTrustProxy(raw)).toThrow(/TRUST_PROXY entry/);
    },
  );
});

describe('isValidTrustProxy', () => {
  it('mirrors parseTrustProxy for the config schema', () => {
    expect(isValidTrustProxy(undefined)).toBe(true);
    expect(isValidTrustProxy('loopback,172.16.0.0/12')).toBe(true);
    expect(isValidTrustProxy('true')).toBe(false);
    expect(isValidTrustProxy('nonsense')).toBe(false);
  });
});
