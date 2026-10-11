import { describe, expect, it } from 'vitest';
import {
  computeSeedingWindows,
  computeSeedSecondsWithinWindows,
  type SeedingTransitionEvent,
  type SeedSessionInterval,
} from '../src/economy/accrual.js';

const DAY_START = 1_000_000;
const DAY_END = DAY_START + 86_400;

const started = (atSec: number): SeedingTransitionEvent => ({ type: 'started', atSec });
const ended = (atSec: number): SeedingTransitionEvent => ({ type: 'ended', atSec });

describe('computeSeedingWindows', () => {
  it('returns no window without transitions', () => {
    expect(computeSeedingWindows([], DAY_START, DAY_END)).toEqual([]);
  });

  it('builds one window per started/ended pair, in order', () => {
    const windows = computeSeedingWindows(
      [
        started(DAY_START + 100),
        ended(DAY_START + 200),
        started(DAY_START + 300),
        ended(DAY_START + 400),
      ],
      DAY_START,
      DAY_END,
    );

    expect(windows).toEqual([
      { startSec: DAY_START + 100, endSec: DAY_START + 200 },
      { startSec: DAY_START + 300, endSec: DAY_START + 400 },
    ]);
  });

  it('keeps a window that is still open at the end of the reconstruction window and closes it there', () => {
    expect(computeSeedingWindows([started(DAY_START + 500)], DAY_START, DAY_START + 900)).toEqual([
      { startSec: DAY_START + 500, endSec: DAY_START + 900 },
    ]);
  });

  it('drops a window that opens at the very end of the reconstruction window', () => {
    expect(computeSeedingWindows([started(DAY_END)], DAY_START, DAY_END)).toEqual([]);
  });

  it('stops reading transitions after the end of the reconstruction window', () => {
    const windows = computeSeedingWindows(
      [started(DAY_START + 100), ended(DAY_END + 50), started(DAY_END + 60)],
      DAY_START,
      DAY_START + 1000,
    );

    expect(windows).toEqual([{ startSec: DAY_START + 100, endSec: DAY_START + 1000 }]);
  });

  it('starts the day already seeding when the last pre-day transition was a start', () => {
    expect(
      computeSeedingWindows([started(DAY_START - 600), ended(DAY_START + 200)], DAY_START, DAY_END),
    ).toEqual([{ startSec: DAY_START, endSec: DAY_START + 200 }]);
  });

  it('starts the day live when the last pre-day transition was an end', () => {
    expect(
      computeSeedingWindows([ended(DAY_START - 600), started(DAY_START + 200)], DAY_START, DAY_END),
    ).toEqual([{ startSec: DAY_START + 200, endSec: DAY_END }]);
  });

  it('tolerates a duplicated start by keeping the first one', () => {
    expect(
      computeSeedingWindows(
        [started(DAY_START + 100), started(DAY_START + 150), ended(DAY_START + 200)],
        DAY_START,
        DAY_END,
      ),
    ).toEqual([{ startSec: DAY_START + 100, endSec: DAY_START + 200 }]);
  });

  it('ignores an end while the server is already live', () => {
    expect(
      computeSeedingWindows([ended(DAY_START + 100), ended(DAY_START + 200)], DAY_START, DAY_END),
    ).toEqual([]);
  });

  it('drops a window of zero length', () => {
    expect(
      computeSeedingWindows([started(DAY_START + 100), ended(DAY_START + 100)], DAY_START, DAY_END),
    ).toEqual([]);
  });

  it('clamps an end that is reported before its start to an empty window', () => {
    // Out-of-order timestamps: the window cannot run backwards.
    expect(
      computeSeedingWindows([started(DAY_START + 300), ended(DAY_START + 100)], DAY_START, DAY_END),
    ).toEqual([]);
  });
});

describe('computeSeedSecondsWithinWindows', () => {
  const session = (
    playerId: string,
    serverId: string,
    startSec: number,
    endSec: number,
  ): SeedSessionInterval => ({
    playerId,
    serverId,
    startSec,
    endSec,
  });

  it('counts only the part of a session inside a window', () => {
    const seconds = computeSeedSecondsWithinWindows(
      [session('p1', 's1', 50, 250)],
      new Map([['s1', [{ startSec: 100, endSec: 200 }]]]),
    );

    expect(seconds.get('p1|s1')).toBe(100);
  });

  it('sums the overlap with every window of the server', () => {
    const seconds = computeSeedSecondsWithinWindows(
      [session('p1', 's1', 0, 1000)],
      new Map([
        [
          's1',
          [
            { startSec: 100, endSec: 200 },
            { startSec: 400, endSec: 450 },
          ],
        ],
      ]),
    );

    expect(seconds.get('p1|s1')).toBe(150);
  });

  it('skips empty and inverted sessions', () => {
    const seconds = computeSeedSecondsWithinWindows(
      [session('p1', 's1', 100, 100), session('p2', 's1', 200, 100)],
      new Map([['s1', [{ startSec: 0, endSec: 1000 }]]]),
    );

    expect(seconds.size).toBe(0);
  });

  it('skips sessions on a server without windows, or with an empty window list', () => {
    const seconds = computeSeedSecondsWithinWindows(
      [session('p1', 's-none', 0, 100), session('p2', 's-empty', 0, 100)],
      new Map([['s-empty', []]]),
    );

    expect(seconds.size).toBe(0);
  });

  it('omits a session that never overlaps a window', () => {
    const seconds = computeSeedSecondsWithinWindows(
      [session('p1', 's1', 0, 90), session('p2', 's1', 200, 300)],
      new Map([['s1', [{ startSec: 100, endSec: 200 }]]]),
    );

    expect(seconds.size).toBe(0);
  });

  it('adds up several sessions of the same player on the same server', () => {
    const seconds = computeSeedSecondsWithinWindows(
      [session('p1', 's1', 100, 150), session('p1', 's1', 160, 200)],
      new Map([['s1', [{ startSec: 100, endSec: 200 }]]]),
    );

    expect(seconds.get('p1|s1')).toBe(90);
  });

  it('keeps players and servers apart', () => {
    const seconds = computeSeedSecondsWithinWindows(
      [session('p1', 's1', 0, 100), session('p1', 's2', 0, 100), session('p2', 's1', 0, 50)],
      new Map([
        ['s1', [{ startSec: 0, endSec: 100 }]],
        ['s2', [{ startSec: 50, endSec: 100 }]],
      ]),
    );

    expect([...seconds].sort()).toEqual([
      ['p1|s1', 100],
      ['p1|s2', 50],
      ['p2|s1', 50],
    ]);
  });
});
