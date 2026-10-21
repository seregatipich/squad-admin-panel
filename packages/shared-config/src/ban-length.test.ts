import { describe, expect, it } from 'vitest';
import {
  BAN_LENGTH_PATTERN,
  isBanInForce,
  isValidBanLength,
  parseBanLengthToExpiry,
  resolveBanExpiry,
} from './ban-length.js';

describe('isValidBanLength', () => {
  it('accepts a bare number of days', () => {
    expect(isValidBanLength('0')).toBe(true);
    expect(isValidBanLength('7')).toBe(true);
  });

  it('accepts a number with a unit suffix', () => {
    expect(isValidBanLength('3d')).toBe(true);
    expect(isValidBanLength('12h')).toBe(true);
    expect(isValidBanLength('2w')).toBe(true);
    expect(isValidBanLength('1M')).toBe(true);
    expect(isValidBanLength('1y')).toBe(true);
  });

  it('trims surrounding whitespace before matching', () => {
    expect(isValidBanLength(' 3d ')).toBe(true);
  });

  it('keeps a bare zero (any number of digits) as the permanent spelling', () => {
    expect(isValidBanLength('0')).toBe(true);
    expect(isValidBanLength('00')).toBe(true);
  });

  it.each(['0h', '0d', '0m', '00w', '0M', '0y', '0s', ' 0h '])(
    'rejects the zero amount with a unit %j a cleared custom field produces',
    (value) => {
      expect(isValidBanLength(value)).toBe(false);
    },
  );

  it('rejects empty, non-numeric or malformed values', () => {
    expect(isValidBanLength('')).toBe(false);
    expect(isValidBanLength('x')).toBe(false);
    expect(isValidBanLength('1 d')).toBe(false);
    expect(isValidBanLength('-1')).toBe(false);
  });
});

describe('BAN_LENGTH_PATTERN', () => {
  it('exposes the amount and unit as capture groups', () => {
    const match = BAN_LENGTH_PATTERN.exec('12h');
    expect(match?.[1]).toBe('12');
    expect(match?.[2]).toBe('h');
  });

  it('leaves the unit group undefined for a bare number', () => {
    const match = BAN_LENGTH_PATTERN.exec('7');
    expect(match?.[1]).toBe('7');
    expect(match?.[2]).toBeUndefined();
  });
});

describe('parseBanLengthToExpiry', () => {
  const issuedAt = new Date('2026-01-01T00:00:00.000Z');

  it.each([
    ['30m', 30 * 60_000],
    ['12h', 12 * 3_600_000],
    ['7d', 7 * 86_400_000],
    ['2w', 2 * 604_800_000],
    ['1M', 2_592_000_000],
    ['2y', 2 * 31_536_000_000],
    ['45s', 45_000],
    ['3', 3 * 86_400_000],
  ])('resolves %j to the issue time plus %d ms', (banLength, milliseconds) => {
    expect(parseBanLengthToExpiry(banLength, issuedAt)).toEqual(
      new Date(issuedAt.getTime() + milliseconds),
    );
  });

  it.each(['0', '0d', '', '   ', 'forever', '1 d', null, undefined])(
    'treats %j as permanent',
    (banLength) => {
      expect(parseBanLengthToExpiry(banLength, issuedAt)).toBeNull();
    },
  );

  it('treats a duration past the Date range as permanent, not an Invalid Date', () => {
    expect(parseBanLengthToExpiry('300000y', issuedAt)).toBeNull();
    expect(parseBanLengthToExpiry('9'.repeat(400), issuedAt)).toBeNull();
  });
});

describe('resolveBanExpiry and isBanInForce', () => {
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const hour = 3_600_000;

  it('prefers context.expires_at over ban_length', () => {
    const context = { ban_length: '1d', expires_at: '2026-01-01T02:00:00.000Z' };
    expect(resolveBanExpiry(context, createdAt)).toEqual(new Date('2026-01-01T02:00:00.000Z'));
  });

  it('falls back to ban_length plus created_at when the row has no expires_at', () => {
    expect(resolveBanExpiry({ ban_length: '3h' }, createdAt)).toEqual(
      new Date(createdAt.getTime() + 3 * hour),
    );
  });

  it.each([
    ['null expires_at', { expires_at: null, ban_length: '1h' }],
    ['numeric expires_at', { expires_at: 1_700_000_000 }],
    ['unparseable expires_at', { expires_at: 'next tuesday' }],
    ['no ban_length at all', {}],
    ['permanent ban_length', { ban_length: '0' }],
  ])('treats %s as permanent', (_name, context) => {
    expect(resolveBanExpiry(context, createdAt)).toBeNull();
    expect(isBanInForce(context, createdAt, createdAt.getTime() + 10_000 * hour)).toBe(true);
  });

  it('is in force strictly before the expiry and not at or after it', () => {
    const context = { expires_at: '2026-01-01T02:00:00.000Z' };
    const expiry = Date.parse('2026-01-01T02:00:00.000Z');
    expect(isBanInForce(context, createdAt, expiry - 1)).toBe(true);
    expect(isBanInForce(context, createdAt, expiry)).toBe(false);
    expect(isBanInForce(context, createdAt, expiry + 1)).toBe(false);
  });

  it('reads an expired 1d ban written before expires_at existed as not in force', () => {
    expect(isBanInForce({ ban_length: '1d' }, createdAt, createdAt.getTime() + 25 * hour)).toBe(
      false,
    );
  });
});
