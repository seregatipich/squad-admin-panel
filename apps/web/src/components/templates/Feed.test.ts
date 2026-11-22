import { describe, expect, it } from 'vitest';
import { feedDayLabel, feedInitials, groupByDay } from './Feed';

const NOW = new Date(2026, 10, 22, 15, 0, 0);

describe('Feed template helpers', () => {
  it('names today, yesterday, this year and older days', () => {
    expect(feedDayLabel(new Date(2026, 10, 22, 9), NOW)).toBe('Сегодня · 22 ноября');
    expect(feedDayLabel(new Date(2026, 10, 21, 23), NOW)).toBe('Вчера · 21 ноября');
    expect(feedDayLabel(new Date(2026, 4, 3), NOW)).toBe('3 мая');
    expect(feedDayLabel(new Date(2025, 4, 3), NOW)).toBe('3 мая 2025 г.');
    expect(feedDayLabel('not a date', NOW)).toBe('Без даты');
  });

  it('groups consecutive entries of one day and keeps their order', () => {
    const items = [
      new Date(2026, 10, 22, 14).toISOString(),
      new Date(2026, 10, 22, 9).toISOString(),
      new Date(2026, 10, 21, 20).toISOString(),
    ];
    const groups = groupByDay(items, (iso) => iso, NOW);
    expect(groups.map((group) => [group.label, group.items.length])).toEqual([
      ['Сегодня · 22 ноября', 2],
      ['Вчера · 21 ноября', 1],
    ]);
  });

  it('takes two initials, skipping the clan tag and a parenthesised suffix', () => {
    expect(feedInitials('[VDV] Алексей Волк')).toBe('АВ');
    expect(feedInitials('Сергей (demo)')).toBe('С');
    expect(feedInitials('Панель')).toBe('П');
    expect(feedInitials('')).toBe('?');
  });
});
