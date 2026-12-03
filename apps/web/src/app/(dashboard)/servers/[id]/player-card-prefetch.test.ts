import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cachedApiGet = vi.hoisted(() => vi.fn());
vi.mock('@/lib/read-cache', () => ({ cachedApiGet }));

import {
  activeBansPath,
  PRESENCE_DEFAULT_RANGE,
  playerChatPath,
  prefetchPlayerCard,
  presenceRangePath,
} from './player-card-prefetch';

beforeEach(() => {
  vi.useFakeTimers();
  cachedApiGet.mockReset();
  cachedApiGet.mockResolvedValue({});
});

afterEach(() => {
  vi.useRealTimers();
});

function warmedPaths(): string[] {
  return cachedApiGet.mock.calls.map(([path]) => String(path));
}

describe('player card paths', () => {
  it('shares one active-bans path between the card and the prefetch', () => {
    expect(activeBansPath('p1')).toBe('/api/v1/bans?player_id=p1&active=true&limit=20');
  });

  it('builds the presence path from the range as a from = Moscow midnight window', () => {
    vi.setSystemTime(new Date('2026-03-10T06:00:00Z'));
    expect(presenceRangePath('p1', PRESENCE_DEFAULT_RANGE)).toBe(
      '/api/v1/players/p1/presence/daily?from=2026-02-09T00%3A00%3A00%2B03%3A00',
    );
  });
});

describe('prefetchPlayerCard', () => {
  it('waits for the debounce and requests only the sections the viewer may read', () => {
    prefetchPlayerCard('p-view', ['player:view']);
    expect(cachedApiGet).not.toHaveBeenCalled();

    vi.advanceTimersByTime(150);

    const paths = warmedPaths();
    expect(paths).toContain('/api/v1/players/p-view/dossier');
    expect(paths).toContain(activeBansPath('p-view'));
    expect(paths).toContain(presenceRangePath('p-view', PRESENCE_DEFAULT_RANGE));
    expect(paths.some((path) => path.endsWith('/chat?limit=50'))).toBe(false);
  });

  it('adds the chat history for events:view and nothing else without player:view', () => {
    prefetchPlayerCard('p-events', ['events:view']);
    vi.advanceTimersByTime(150);

    expect(warmedPaths()).toEqual([playerChatPath('p-events')]);
  });

  it('requests nothing for a viewer with neither permission', () => {
    prefetchPlayerCard('p-none', ['mod:warn']);
    vi.advanceTimersByTime(150);

    expect(cachedApiGet).not.toHaveBeenCalled();
  });

  it('collapses rapid hovers into the last player', () => {
    prefetchPlayerCard('p-first', ['events:view']);
    vi.advanceTimersByTime(100);
    prefetchPlayerCard('p-second', ['events:view']);
    vi.advanceTimersByTime(150);

    expect(warmedPaths()).toEqual([playerChatPath('p-second')]);
  });

  it('does not hit a failed path again within the retry window, then retries', async () => {
    cachedApiGet.mockRejectedValue(new Error('403'));
    prefetchPlayerCard('p-fail', ['events:view']);
    vi.advanceTimersByTime(150);
    await vi.advanceTimersByTimeAsync(0);
    expect(cachedApiGet).toHaveBeenCalledTimes(1);

    prefetchPlayerCard('p-fail', ['events:view']);
    vi.advanceTimersByTime(150);
    expect(cachedApiGet).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    prefetchPlayerCard('p-fail', ['events:view']);
    vi.advanceTimersByTime(150);
    expect(cachedApiGet).toHaveBeenCalledTimes(2);
  });
});
