import { describe, expect, it } from 'vitest';
import { parseBleedOutBackfillArgs } from '../src/combat/bleed-out-weapon-backfill-cli.js';

describe('parseBleedOutBackfillArgs', () => {
  it('is a dry run over every month when no flag is given', () => {
    expect(parseBleedOutBackfillArgs([])).toEqual({});
  });

  it('reads the month bounds in any order', () => {
    expect(parseBleedOutBackfillArgs(['--to', '2026-10', '--from', '2026-09'])).toEqual({
      fromMonth: '2026-09',
      toMonth: '2026-10',
    });
  });

  it('reads --apply with its dump file and skips the -- that pnpm forwards', () => {
    expect(parseBleedOutBackfillArgs(['--', '--apply', '--dump', 'weapons.csv'])).toEqual({
      apply: true,
      dumpPath: 'weapons.csv',
    });
  });

  it('refuses --apply without a rollback file', () => {
    expect(() => parseBleedOutBackfillArgs(['--apply'])).toThrow(/--apply needs --dump/);
  });

  it('refuses an unknown argument instead of running a different window', () => {
    expect(() => parseBleedOutBackfillArgs(['--aply'])).toThrow(/unknown argument --aply/);
  });

  it('refuses a missing or malformed month and a missing dump path', () => {
    expect(() => parseBleedOutBackfillArgs(['--from'])).toThrow(/needs a month/);
    expect(() => parseBleedOutBackfillArgs(['--to', '2026-13'])).toThrow(/needs a month/);
    expect(() => parseBleedOutBackfillArgs(['--from', '2026-9'])).toThrow(/needs a month/);
    expect(() => parseBleedOutBackfillArgs(['--dump'])).toThrow(/needs a file path/);
  });
});
