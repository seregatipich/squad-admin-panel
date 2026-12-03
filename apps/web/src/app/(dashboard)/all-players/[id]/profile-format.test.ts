import { describe, expect, it } from 'vitest';
import {
  type ActivityAction,
  activeBanLine,
  activityAuthor,
  activityDetails,
  activityTag,
  dailyAxisMax,
  dailyHours,
  flagCode,
  fmtDayLabel,
  fmtDayShort,
  fmtHm,
  fmtHours,
  fmtShortDate,
  fmtShortDateTime,
  fmtUtcOffset,
  highlightSegments,
  otherAccountsLabel,
  splitChatCommand,
} from './profile-format';

const NOW = new Date(2026, 9, 25, 12, 0);
const local = (y: number, m: number, d: number, h = 0, min = 0) =>
  new Date(y, m - 1, d, h, min).toISOString();

function action(overrides: Partial<ActivityAction>): ActivityAction {
  return {
    id: 'a',
    action_type: 'ban',
    reason: null,
    context: {},
    created_at: local(2026, 10, 19, 15, 34),
    reverted_at: null,
    in_force: true,
    author: { kind: 'player', id: 'p', name: 'Kot_31' },
    ...overrides,
  };
}

describe('dates', () => {
  it('drops the year inside the current year and keeps it otherwise', () => {
    expect(fmtShortDate(local(2026, 9, 20), NOW)).toBe('20.09');
    expect(fmtShortDate(local(2019, 11, 19), NOW)).toBe('19.11.2019');
    expect(fmtShortDateTime(local(2026, 10, 20, 7, 55), NOW)).toBe('20.10 07:55');
    expect(fmtShortDateTime(local(2025, 1, 2, 3, 4), NOW)).toBe('02.01.2025 03:04');
  });

  it('renders a dash for a missing or broken date', () => {
    expect(fmtShortDate(null, NOW)).toBe('—');
    expect(fmtShortDateTime('nope', NOW)).toBe('—');
  });

  it('labels UTC day keys with the weekday', () => {
    expect(fmtDayShort('2026-10-24', NOW)).toBe('24.10');
    expect(fmtDayLabel('2026-10-24', NOW)).toBe('Сб 24.10');
    expect(fmtDayShort('2025-12-31', NOW)).toBe('31.12.2025');
  });
});

describe('durations', () => {
  it('formats whole hours with a thousands separator', () => {
    expect(fmtHours(412 * 3600 + 3599)).toBe('412 ч');
    expect(fmtHours(1240 * 3600)).toBe('1 240 ч');
    expect(fmtHours(null)).toBe('—');
  });

  it('formats hours and padded minutes', () => {
    expect(fmtHm(114 * 60)).toBe('1ч 54м');
    expect(fmtHm(0)).toBe('0ч 00м');
    expect(fmtHm(-5)).toBe('0ч 00м');
  });

  it('formats a UTC offset', () => {
    expect(fmtUtcOffset(180)).toBe('UTC+03:00');
    expect(fmtUtcOffset(-330)).toBe('UTC-05:30');
    expect(fmtUtcOffset(0)).toBe('UTC+00:00');
  });
});

describe('flagCode', () => {
  it('lowercases a two-letter code for the flag-icons class', () => {
    expect(flagCode('RU')).toBe('ru');
    expect(flagCode('de')).toBe('de');
  });

  it('returns null for a missing or malformed code', () => {
    expect(flagCode(null)).toBeNull();
    expect(flagCode('RUS')).toBeNull();
    expect(flagCode('1A')).toBeNull();
    expect(flagCode('r"')).toBeNull();
  });
});

describe('otherAccountsLabel', () => {
  it('uses the Russian plural of «аккаунт»', () => {
    expect(otherAccountsLabel(1)).toBe('ещё 1 аккаунт');
    expect(otherAccountsLabel(2)).toBe('ещё 2 аккаунта');
    expect(otherAccountsLabel(5)).toBe('ещё 5 аккаунтов');
    expect(otherAccountsLabel(11)).toBe('ещё 11 аккаунтов');
    expect(otherAccountsLabel(21)).toBe('ещё 21 аккаунт');
    expect(otherAccountsLabel(14)).toBe('ещё 14 аккаунтов');
  });
});

describe('chat text', () => {
  it('splits matches case-insensitively, keeping the original case', () => {
    expect(highlightSegments('Танк и танк', 'ТАНК')).toEqual([
      { text: 'Танк', match: true },
      { text: ' и ', match: false },
      { text: 'танк', match: true },
    ]);
    expect(highlightSegments('abc', '  ')).toEqual([{ text: 'abc', match: false }]);
    expect(highlightSegments('abc', 'zz')).toEqual([{ text: 'abc', match: false }]);
  });

  it('splits a leading !command off the message', () => {
    expect(splitChatCommand('!cmd 1 отряд танк')).toEqual({
      command: '!cmd',
      rest: ' 1 отряд танк',
    });
    expect(splitChatCommand('привет !cmd')).toEqual({ command: null, rest: 'привет !cmd' });
    expect(splitChatCommand('!')).toEqual({ command: null, rest: '!' });
  });
});

describe('activity rows', () => {
  it('colours a ban red only while it binds', () => {
    expect(activityTag(action({ in_force: true }))).toEqual({ label: 'Бан', tone: 'ban' });
    expect(activityTag(action({ in_force: false }))).toEqual({ label: 'Бан', tone: 'banOff' });
    expect(activityTag(action({ action_type: 'unban', in_force: null }))).toEqual({
      label: 'Разбан',
      tone: 'ok',
    });
    expect(activityTag(action({ action_type: 'kick', in_force: null })).tone).toBe('off');
  });

  it('names the author or the system label', () => {
    expect(activityAuthor(action({}))).toBe('Kot_31');
    expect(activityAuthor(action({ author: { kind: 'system', label: 'ban-sync' } }))).toBe(
      'ban-sync',
    );
    expect(activityAuthor(action({ author: { kind: 'system', label: null } }))).toBe('Система');
  });

  it('adds the ban end and the reason', () => {
    const temp = action({ reason: 'Тимкилл', context: { expires_at: local(2026, 10, 22, 12) } });
    expect(activityDetails(temp, NOW)).toBe('до 22.10 · Тимкилл');
    expect(activityDetails(action({ context: { expires_at: null } }), NOW)).toBe('навсегда');
    expect(
      activityDetails(action({ action_type: 'warn', reason: 'мат', in_force: null }), NOW),
    ).toBe('мат');
    expect(
      activityDetails(action({ action_type: 'unban', reason: 'Ертт', in_force: null }), NOW),
    ).toBe('причина: Ертт');
  });

  it('builds the ban line from the first active ban of the dossier', () => {
    const ban = {
      id: 9,
      server_id: null,
      reason: 'читы',
      expires_at: null,
      created_at: local(2026, 10, 1, 12),
    };
    expect(activeBanLine([ban], NOW)).toEqual({ text: 'Забанен навсегда · читы', banId: 9 });
    expect(
      activeBanLine([{ ...ban, reason: '', expires_at: local(2026, 10, 22, 12) }], NOW)?.text,
    ).toBe('Забанен до 22.10');
    expect(activeBanLine([], NOW)).toBeNull();
    expect(activeBanLine(null, NOW)).toBeNull();
  });
});

describe('daily chart', () => {
  it('fills days without rows with zero and sums online, boost and seed', () => {
    const hours = dailyHours(
      [{ day: '2026-10-02', online_seconds: 3600, boost_seconds: 1800, seed_seconds: 1800 }],
      '2026-10-01',
      '2026-10-03',
    );
    expect(hours).toEqual([
      { day: '2026-10-01', hours: 0 },
      { day: '2026-10-02', hours: 2 },
      { day: '2026-10-03', hours: 0 },
    ]);
  });

  it('keeps a 10 h axis unless a day goes above it', () => {
    expect(dailyAxisMax([0, 3, 9.9])).toBe(10);
    expect(dailyAxisMax([11.2])).toBe(12);
    expect(dailyAxisMax([])).toBe(10);
  });
});
