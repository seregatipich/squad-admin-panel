import { describe, expect, it } from 'vitest';
import { parsePrimetime, primetimeUrl } from './primetime';

const week = (value: (day: number, hour: number) => number) =>
  Array.from({ length: 7 }, (_, day) => Array.from({ length: 24 }, (_, hour) => value(day, hour)));

describe('parsePrimetime', () => {
  it('folds minutes[weekday][hour] into one 24-hour histogram', () => {
    const parsed = parsePrimetime({ minutes: week((day, hour) => (hour === 20 ? day + 1 : 0)) });
    expect(parsed?.byHour).toHaveLength(24);
    expect(parsed?.byHour[20]).toBe(28);
    expect(parsed?.byHour[0]).toBe(0);
  });

  it('rejects the old histogram body, a short week and non-numeric cells', () => {
    expect(parsePrimetime({ histogram: Array.from({ length: 24 }, () => 0) })).toBeNull();
    expect(parsePrimetime({ minutes: week(() => 0).slice(1) })).toBeNull();
    const broken: unknown[][] = week(() => 0);
    broken[2] = [...(broken[2] ?? []).slice(1), 'x'];
    expect(parsePrimetime({ minutes: broken })).toBeNull();
    expect(parsePrimetime(null)).toBeNull();
  });
});

describe('primetimeUrl', () => {
  it('encodes the player id', () => {
    expect(primetimeUrl('p/1')).toBe('/api/v1/players/p%2F1/primetime');
  });
});
