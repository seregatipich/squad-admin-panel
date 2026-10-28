import { describe, expect, it } from 'vitest';
import { PollRollups } from '../../src/rcon/poll-rollup.js';

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 9, 28, 10, 0, 0);

describe('PollRollups', () => {
  it('holds a minute open until a poll of a later minute arrives', () => {
    const rollups = new PollRollups();

    expect(rollups.add('ListPlayers', 'poll', 10, false, T0 + 5_000)).toEqual([]);
    expect(rollups.add('ListPlayers', 'poll', 30, false, T0 + 55_000)).toEqual([]);
    const closed = rollups.add('ListPlayers', 'poll', 20, false, T0 + MINUTE + 1_000);

    expect(closed).toEqual([
      {
        verb: 'ListPlayers',
        source: 'poll',
        minuteStart: T0,
        count: 2,
        errors: 0,
        p95DurationMs: 30,
        maxDurationMs: 30,
      },
    ]);
    expect(rollups.drain()).toEqual([
      expect.objectContaining({ minuteStart: T0 + MINUTE, count: 1 }),
    ]);
  });

  it('keeps a bucket per verb and per source, and counts the failures', () => {
    const rollups = new PollRollups();
    rollups.add('ListPlayers', 'poll', 10, false, T0);
    rollups.add('ListPlayers', 'poll', 90, true, T0);
    rollups.add('ShowServerInfo', 'poll', 5, false, T0);
    rollups.add('ShowServerInfo', 'keepalive', 7, false, T0);

    const rows = rollups.drain();

    expect(rows.map((r) => [r.source, r.verb, r.count, r.errors]).sort()).toEqual([
      ['keepalive', 'ShowServerInfo', 1, 0],
      ['poll', 'ListPlayers', 2, 1],
      ['poll', 'ShowServerInfo', 1, 0],
    ]);
  });

  it('reports the 95th percentile and the maximum of a minute', () => {
    const rollups = new PollRollups();
    for (let ms = 1; ms <= 100; ms += 1) rollups.add('ListSquads', 'poll', ms, false, T0);

    const [row] = rollups.drain();

    expect(row).toMatchObject({ count: 100, p95DurationMs: 95, maxDurationMs: 100 });
  });

  it('hands every bucket out once', () => {
    const rollups = new PollRollups();
    rollups.add('ListPlayers', 'poll', 1, false, T0);

    expect(rollups.drain()).toHaveLength(1);
    expect(rollups.drain()).toEqual([]);
  });
});
