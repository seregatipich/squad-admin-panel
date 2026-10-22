import { afterEach, describe, expect, it, vi } from 'vitest';

const lookupMock = vi.hoisted(() => vi.fn());
vi.mock('node:dns/promises', () => ({ lookup: lookupMock }));

import { resolveHost } from '../src/lib/remote-list-fetch-source.js';

afterEach(() => {
  vi.useRealTimers();
  lookupMock.mockReset();
});

describe('resolveHost', () => {
  it('returns an IP literal without a lookup', async () => {
    expect(await resolveHost('::ffff:192.0.2.10')).toEqual(['192.0.2.10']);
    expect(lookupMock).not.toHaveBeenCalled();
  });

  it('normalizes every resolved address and leaves no timer behind', async () => {
    vi.useFakeTimers();
    lookupMock.mockResolvedValue([{ address: '::ffff:192.0.2.10' }, { address: '2001:DB8::1' }]);

    expect(await resolveHost('game.example')).toEqual(['192.0.2.10', '2001:db8::1']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up on a resolver that never answers, after the timeout, without leaving a timer', async () => {
    vi.useFakeTimers();
    lookupMock.mockReturnValue(new Promise(() => undefined));

    const result = resolveHost('silent.example');
    await vi.advanceTimersByTimeAsync(2_000);

    expect(await result).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('yields no addresses when the lookup fails, without leaving a timer', async () => {
    vi.useFakeTimers();
    lookupMock.mockRejectedValue(new Error('ENOTFOUND'));

    expect(await resolveHost('missing.example')).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
