import { describe, expect, it } from 'vitest';
import { MAX_TEMPORARY_BAN_DAYS, parseBanLengthToExpiry } from '../src/ban-length.js';

describe('MAX_TEMPORARY_BAN_DAYS', () => {
  it('is a year of days', () => {
    expect(MAX_TEMPORARY_BAN_DAYS).toBe(365);
  });

  it('matches the expiry of a one-year ban, the longest spelling that stays temporary', () => {
    const issuedAt = new Date('2026-01-01T00:00:00Z');
    const expiry = parseBanLengthToExpiry('1y', issuedAt);

    expect(expiry?.getTime()).toBe(issuedAt.getTime() + MAX_TEMPORARY_BAN_DAYS * 86_400_000);
  });
});
