import { describe, expect, it } from 'vitest';
import { banStatusBadge, trustLevelLabel } from './external-bans';

describe('banStatusBadge', () => {
  it('renders "Перманентный" for an active permanent ban', () => {
    expect(banStatusBadge({ is_active: true, is_permanent: true }).label).toBe('Перманентный');
  });

  it('renders "Временный" for an active temporary ban', () => {
    expect(banStatusBadge({ is_active: true, is_permanent: false }).label).toBe('Временный');
  });

  it('renders "Неактивен" for an expired ban', () => {
    expect(banStatusBadge({ is_active: false, is_permanent: false }).label).toBe('Неактивен');
  });

  it('renders "Неактивен" for a revoked permanent ban', () => {
    expect(banStatusBadge({ is_active: false, is_permanent: true }).label).toBe('Неактивен');
  });
});

describe('trustLevelLabel', () => {
  it('maps trusted/normal/low to Russian labels', () => {
    expect(trustLevelLabel('trusted')).toBe('Доверенный');
    expect(trustLevelLabel('normal')).toBe('Обычный');
    expect(trustLevelLabel('low')).toBe('Низкий');
  });

  it('falls back to the raw value for an unknown level', () => {
    expect(trustLevelLabel('mystery')).toBe('mystery');
  });
});
