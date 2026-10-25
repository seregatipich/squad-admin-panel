import { describe, expect, it } from 'vitest';
import { parseTeamkillBackfillArgs } from '../src/statistics/server-daily-teamkills-cli.js';

describe('parseTeamkillBackfillArgs', () => {
  it('covers every stored day when no bound is given', () => {
    expect(parseTeamkillBackfillArgs([])).toEqual({});
  });

  it('reads --from and --to in any order', () => {
    expect(parseTeamkillBackfillArgs(['--to', '2026-10-25', '--from', '2026-09-01'])).toEqual({
      fromDay: '2026-09-01',
      toDay: '2026-10-25',
    });
  });

  it('skips the literal -- that pnpm forwards before the flags', () => {
    expect(parseTeamkillBackfillArgs(['--', '--from', '2026-09-01'])).toEqual({
      fromDay: '2026-09-01',
    });
  });

  it('refuses an unknown argument instead of silently running a different window', () => {
    expect(() => parseTeamkillBackfillArgs(['--form', '2026-09-01'])).toThrow(
      /unknown argument --form/,
    );
  });

  it('refuses a missing or malformed day', () => {
    expect(() => parseTeamkillBackfillArgs(['--from'])).toThrow(/needs a day/);
    expect(() => parseTeamkillBackfillArgs(['--to', '25.10.2026'])).toThrow(/needs a day/);
    expect(() => parseTeamkillBackfillArgs(['--from', '2026-13-40'])).toThrow(/needs a day/);
  });
});
