import { describe, expect, it } from 'vitest';
import {
  moscowDayKey,
  moscowDayKeys,
  parseDailyPresence,
  presenceDailyPath,
  presenceDays,
} from './presence-daily';

const row = {
  day: '2026-03-09',
  server_id: 's1',
  play_minutes: 60,
  seed_minutes: 10,
  boost_minutes: 5,
};

describe('moscowDayKey', () => {
  it('keys days in Europe/Moscow like the backend', () => {
    expect(moscowDayKey(Date.parse('2026-06-30T20:59:59Z'))).toBe('2026-06-30');
    expect(moscowDayKey(Date.parse('2026-06-30T21:00:00Z'))).toBe('2026-07-01');
  });

  it('counts back across a leap day without gaps', () => {
    expect(moscowDayKeys(4, Date.parse('2028-03-02T12:00:00Z'))).toEqual([
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
      '2028-03-02',
    ]);
  });
});

describe('presenceDailyPath', () => {
  it('sends from = Moscow midnight of the first day, stable within the day', () => {
    const morning = presenceDailyPath('42', 30, Date.parse('2026-03-10T06:00:00Z'));
    expect(morning).toBe(
      '/api/v1/players/42/presence/daily?from=2026-02-09T00%3A00%3A00%2B03%3A00',
    );
    expect(presenceDailyPath('42', 30, Date.parse('2026-03-10T20:00:00Z'))).toBe(morning);
  });
});

describe('parseDailyPresence', () => {
  it('accepts the bare array and rejects the old {series} envelope', () => {
    expect(parseDailyPresence([row])).toEqual([row]);
    expect(parseDailyPresence({ series: [] })).toBeNull();
    expect(parseDailyPresence([{ ...row, play_minutes: '1' }])).toBeNull();
  });
});

describe('presenceDays', () => {
  it('sums servers per day and zero-fills the window', () => {
    const days = presenceDays(
      [row, { ...row, server_id: 's2', play_minutes: 30 }],
      3,
      Date.parse('2026-03-10T12:00:00Z'),
    );
    expect(days).toEqual([
      { day: '2026-03-08', play_minutes: 0, seed_minutes: 0, boost_minutes: 0 },
      { day: '2026-03-09', play_minutes: 90, seed_minutes: 20, boost_minutes: 10 },
      { day: '2026-03-10', play_minutes: 0, seed_minutes: 0, boost_minutes: 0 },
    ]);
  });
});
