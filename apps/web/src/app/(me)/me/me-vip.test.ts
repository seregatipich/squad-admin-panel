import { describe, expect, it } from 'vitest';
import { daysUntil, errorMessage } from './me-vip';

describe('daysUntil', () => {
  const now = new Date('2026-07-27T00:00:00.000Z');

  it('rounds a future date up to whole days', () => {
    expect(daysUntil('2026-08-01T12:00:00.000Z', now)).toBe(6);
  });

  it('floors a past date at zero', () => {
    expect(daysUntil('2026-07-01T00:00:00.000Z', now)).toBe(0);
  });

  it('returns null without a date', () => {
    expect(daysUntil(null, now)).toBeNull();
    expect(daysUntil('nonsense', now)).toBeNull();
  });
});

describe('errorMessage', () => {
  it('maps known API codes to Russian copy', () => {
    expect(errorMessage('unauthenticated')).toBe('Сессия истекла — войдите заново.');
    expect(errorMessage('player_not_found')).toBe('Игрок не найден.');
  });

  it('keeps an unknown code visible in the fallback', () => {
    expect(errorMessage('brand_new_code')).toContain('brand_new_code');
  });

  it('has a message for a missing code', () => {
    expect(errorMessage(null)).toBe('Не удалось выполнить операцию.');
    expect(errorMessage(undefined)).toBe('Не удалось выполнить операцию.');
  });
});
