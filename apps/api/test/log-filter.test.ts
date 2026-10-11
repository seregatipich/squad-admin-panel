import type { LogEntry } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import { buildLogFilter } from '../src/lib/log-filter.js';

const SERVER_A = '0197c1d2-0000-7000-8000-000000000001';

function entry(overrides: Partial<LogEntry> = {}): LogEntry {
  return { ts: 1, source: 'api', level: 'info', msg: 'Hello World', ...overrides };
}

describe('buildLogFilter', () => {
  it('matches everything for an empty filter', () => {
    expect(buildLogFilter({})(entry())).toBe(true);
  });

  it('keeps entries at or above the minimum level', () => {
    const matches = buildLogFilter({ lvl: 'warn' });
    expect(matches(entry({ level: 'info' }))).toBe(false);
    expect(matches(entry({ level: 'warn' }))).toBe(true);
    expect(matches(entry({ level: 'error' }))).toBe(true);
  });

  it('filters by comma-separated source codes and ignores unknown codes', () => {
    const matches = buildLogFilter({ src: 'R,nope' });
    expect(matches(entry({ source: 'rcon' }))).toBe(true);
    expect(matches(entry({ source: 'api' }))).toBe(false);
  });

  it('filters by server id', () => {
    const matches = buildLogFilter({ srv: SERVER_A });
    expect(matches(entry({ serverId: SERVER_A }))).toBe(true);
    expect(matches(entry({ serverId: 'other' }))).toBe(false);
    expect(matches(entry())).toBe(false);
  });

  it('matches the message case-insensitively', () => {
    const matches = buildLogFilter({ q: 'WORLD' });
    expect(matches(entry())).toBe(true);
    expect(matches(entry({ msg: 'nothing here' }))).toBe(false);
  });
});
