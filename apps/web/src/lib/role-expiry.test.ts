import { describe, expect, it } from 'vitest';
import {
  buildRoleAssignPayload,
  formatRoleExpiryDate,
  formatRoleExpiryLabel,
  formatVipExpiry,
  isRoleExpirySoon,
  minRoleExpiryDateValue,
  toRoleExpiryDateValue,
} from './role-expiry';

describe('role expiry helpers', () => {
  it('builds role assignment payload with optional expiry and trimmed comment', () => {
    expect(buildRoleAssignPayload('role-1', '2026-08-01', '  VIP по заявке  ')).toEqual({
      role_id: 'role-1',
      expires_at: '2026-08-01T23:59:59.999Z',
      comment: 'VIP по заявке',
    });
  });

  it('rejects an invalid date-only expiry instead of shifting it silently', () => {
    expect(() => buildRoleAssignPayload('role-1', '2026-02-30', '')).toThrow(
      'invalid_role_expiry_date',
    );
  });

  it('starts the pickable range at today in UTC, whose end is still in the future', () => {
    // 22:00 on 10 Oct in UTC-5 is already 11 Oct in UTC: 10 Oct would end in the past.
    const evening = new Date('2026-10-11T03:00:00.000Z');
    const min = minRoleExpiryDateValue(evening);
    expect(min).toBe('2026-10-11');
    const expiresAt = buildRoleAssignPayload('role-1', min, '').expires_at;
    expect(new Date(expiresAt ?? '').getTime()).toBeGreaterThan(evening.getTime());
    expect(
      new Date(buildRoleAssignPayload('role-1', '2026-10-10', '').expires_at ?? '').getTime(),
    ).toBeLessThan(evening.getTime());
  });

  it('omits blank expiry/comment values', () => {
    expect(buildRoleAssignPayload('role-1', '', '   ')).toEqual({
      role_id: 'role-1',
      expires_at: null,
      comment: null,
    });
  });

  it('formats a missing role expiry for compact table cells', () => {
    expect(formatRoleExpiryLabel(null)).toBe('Без срока');
  });

  it('formats a stored role expiry without time or locale-dependent order', () => {
    expect(formatRoleExpiryLabel('2099-12-31T23:59:59.999Z')).toBe(
      'До 31/12/2099 включительно (UTC)',
    );
  });

  it('formats a permanent VIP grant as infinity', () => {
    expect(formatVipExpiry(null)).toBe('∞ бессрочно');
    expect(formatVipExpiry(undefined)).toBe('∞ бессрочно');
  });

  it('formats a future VIP grant as a relative countdown in days', () => {
    const inThreeDays = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    expect(formatVipExpiry(inThreeDays)).toBe('через 3 дн.');
  });

  it('formats a VIP grant expiring within a day as a relative countdown in hours', () => {
    const inFiveHours = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString();
    expect(formatVipExpiry(inFiveHours)).toBe('через 5 ч.');
  });

  it('reports an already-passed expiry as expired', () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    expect(formatVipExpiry(yesterday)).toBe('Истекла');
  });

  it('reports an invalid timestamp distinctly', () => {
    expect(formatVipExpiry('not-a-date')).toBe('Некорректный срок');
  });

  it('round-trips stored expiry through a UTC date value', () => {
    expect(toRoleExpiryDateValue('2026-08-01T23:59:59.999Z')).toBe('2026-08-01');
    expect(toRoleExpiryDateValue('not-a-date')).toBe('');
    expect(toRoleExpiryDateValue(null)).toBe('');
  });

  it('formats the selected day as dd/mm/yyyy independently of browser locale', () => {
    expect(formatRoleExpiryDate('2099-12-31')).toBe('31/12/2099');
    expect(formatRoleExpiryDate('')).toBe('');
    expect(formatRoleExpiryDate('2099-02-29')).toBe('');
  });
});

describe('isRoleExpirySoon', () => {
  const now = new Date('2026-07-20T12:00:00.000Z');
  const windows = [7, 3, 1];

  it('is true inside the largest window', () => {
    const inTwoDays = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString();
    expect(isRoleExpirySoon(inTwoDays, windows, now)).toBe(true);
    const inSevenDays = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
    expect(isRoleExpirySoon(inSevenDays, windows, now)).toBe(true);
  });

  it('is false outside the largest window', () => {
    const inTenDays = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000).toISOString();
    expect(isRoleExpirySoon(inTenDays, windows, now)).toBe(false);
  });

  it('is false for a permanent grant', () => {
    expect(isRoleExpirySoon(null, windows, now)).toBe(false);
    expect(isRoleExpirySoon(undefined, windows, now)).toBe(false);
  });

  it('is false for an already-expired grant', () => {
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    expect(isRoleExpirySoon(yesterday, windows, now)).toBe(false);
  });

  it('is false for invalid input or empty windows', () => {
    expect(isRoleExpirySoon('not-a-date', windows, now)).toBe(false);
    const inTwoDays = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000).toISOString();
    expect(isRoleExpirySoon(inTwoDays, [], now)).toBe(false);
  });
});
