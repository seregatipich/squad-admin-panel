import { describe, expect, it, vi } from 'vitest';
import {
  fetchSteamBans,
  fetchSteamOwnedGames,
  fetchSteamProfiles,
  OWNED_GAMES_CACHE_TTL_SECONDS,
  OWNED_GAMES_UNKNOWN_CACHE_TTL_SECONDS,
  STEAM_BATCH_SIZE,
} from '../src/index.js';

function memoryRedis() {
  const store = new Map<string, string>();
  return {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, ..._rest: unknown[]) => {
      store.set(key, value);
      return 'OK' as const;
    }),
    store,
  };
}

describe('fetchSteamProfiles', () => {
  it('does not call Steam without an API key', async () => {
    const request = vi.fn();

    await expect(
      fetchSteamProfiles([76561198000000001n], {
        apiKey: '',
        redis: memoryRedis(),
        fetch: request as unknown as typeof fetch,
      }),
    ).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it('uses cached profiles and batches at most 100 cold ids per request', async () => {
    const redis = memoryRedis();
    const ids = Array.from(
      { length: STEAM_BATCH_SIZE + 1 },
      (_, index) => 76561198000000000n + BigInt(index + 1),
    );
    redis.store.set(
      `steam-profile:${ids[0]}`,
      JSON.stringify({
        persona: 'Cached',
        avatarUrl: '',
        visibility: 1,
        createdAt: null,
      }),
    );
    const request = vi.fn(async (url: URL) => {
      const requestedIds = url.searchParams.get('steamids')?.split(',') ?? [];
      return {
        ok: true,
        json: async () => ({
          response: {
            players: requestedIds.map((steamid) => ({
              steamid,
              personaname: `Player ${steamid.slice(-3)}`,
              avatarfull: '',
              communityvisibilitystate: 3,
            })),
          },
        }),
      };
    });

    const result = await fetchSteamProfiles(ids, {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
    });

    expect(result?.size).toBe(ids.length);
    expect(result?.get(String(ids[0]))?.persona).toBe('Cached');
    expect(request).toHaveBeenCalledTimes(1);
    const requested = (request.mock.calls[0]?.[0] as URL).searchParams.get('steamids')?.split(',');
    expect(requested).toHaveLength(STEAM_BATCH_SIZE);
  });

  it('splits more than 100 cold ids into bounded requests', async () => {
    const redis = memoryRedis();
    const ids = Array.from(
      { length: STEAM_BATCH_SIZE + 1 },
      (_, index) => 76561198100000000n + BigInt(index),
    );
    const request = vi.fn(async (url: URL) => {
      const requestedIds = url.searchParams.get('steamids')?.split(',') ?? [];
      return {
        ok: true,
        json: async () => ({
          response: {
            players: requestedIds.map((steamid) => ({ steamid, personaname: steamid })),
          },
        }),
      };
    });

    await fetchSteamProfiles(ids, {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
    });

    expect(request).toHaveBeenCalledTimes(2);
    expect(
      (request.mock.calls[0]?.[0] as URL).searchParams.get('steamids')?.split(','),
    ).toHaveLength(STEAM_BATCH_SIZE);
    expect(
      (request.mock.calls[1]?.[0] as URL).searchParams.get('steamids')?.split(','),
    ).toHaveLength(1);
  });

  it('keeps results from a successful batch when a later batch fails (#1191)', async () => {
    const redis = memoryRedis();
    const ids = Array.from(
      { length: STEAM_BATCH_SIZE + 1 },
      (_, index) => 76561198200000000n + BigInt(index),
    );
    let call = 0;
    const request = vi.fn(async (url: URL) => {
      call++;
      const requestedIds = url.searchParams.get('steamids')?.split(',') ?? [];
      if (call === 2) return { ok: false, json: async () => ({}) };
      return {
        ok: true,
        json: async () => ({
          response: { players: requestedIds.map((steamid) => ({ steamid, personaname: steamid })) },
        }),
      };
    });

    const result = await fetchSteamProfiles(ids, {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
    });

    expect(request).toHaveBeenCalledTimes(2);
    // The first batch's results must survive the second batch's failure
    // instead of the whole call collapsing to null.
    expect(result).not.toBeNull();
    expect(result?.size).toBe(STEAM_BATCH_SIZE);
  });

  it('does not throw when a 200 response body is not valid JSON', async () => {
    const redis = memoryRedis();
    const request = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    }));

    await expect(
      fetchSteamProfiles([76561198000000099n], {
        apiKey: 'test-key',
        redis,
        fetch: request as unknown as typeof fetch,
      }),
    ).resolves.toBeNull();
  });
});

describe('fetchSteamProfiles cache validation', () => {
  const id = 76561198000000002n;
  const deps = (redis: ReturnType<typeof memoryRedis>, request: ReturnType<typeof vi.fn>) => ({
    apiKey: 'test-key',
    redis,
    fetch: request as unknown as typeof fetch,
  });

  it('serves a cached profile whose optional fields are malformed with their empty values', async () => {
    const redis = memoryRedis();
    redis.store.set(
      `steam-profile:${id}`,
      JSON.stringify({ persona: 'Cached', avatarUrl: 7, visibility: 'public', createdAt: 12 }),
    );
    const request = vi.fn();

    const result = await fetchSteamProfiles([id], deps(redis, request));

    expect(result?.get(String(id))).toEqual({
      persona: 'Cached',
      avatarUrl: '',
      visibility: null,
      createdAt: 12,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', '{broken'],
    ['not an object', '5'],
    ['null', 'null'],
  ])('refetches a cached profile that is %s', async (_name, cached) => {
    const redis = memoryRedis();
    redis.store.set(`steam-profile:${id}`, cached);
    const request = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        response: {
          players: [
            {
              steamid: String(id),
              personaname: 'Fresh',
              avatarfull: '',
              communityvisibilitystate: 3,
            },
          ],
        },
      }),
    }));

    const result = await fetchSteamProfiles([id], deps(redis, request));

    expect(request).toHaveBeenCalledOnce();
    expect(result?.get(String(id))?.persona).toBe('Fresh');
  });
});

describe('fetchSteamBans cache validation (#1189)', () => {
  it('treats a malformed cached ban entry as cold and re-fetches it', async () => {
    const redis = memoryRedis();
    const id = '76561198000000123';
    redis.store.set(`steam-bans:${id}`, JSON.stringify({ unexpected: 'shape' }));
    const request = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        players: [
          {
            SteamId: id,
            CommunityBanned: false,
            VACBanned: true,
            NumberOfVACBans: 2,
            NumberOfGameBans: 0,
            DaysSinceLastBan: 10,
          },
        ],
      }),
    }));

    const result = await fetchSteamBans([BigInt(id)], {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(result?.get(id)?.vacBanCount).toBe(2);
  });

  it('uses a well-formed cached ban entry without calling Steam', async () => {
    const redis = memoryRedis();
    const id = '76561198000000124';
    redis.store.set(
      `steam-bans:${id}`,
      JSON.stringify({
        steamId64: id,
        communityBanned: false,
        vacBanned: false,
        vacBanCount: 0,
        gameBanCount: 0,
        daysSinceLastBan: null,
        economyBan: null,
      }),
    );
    const request = vi.fn();

    const result = await fetchSteamBans([BigInt(id)], {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
    });

    expect(request).not.toHaveBeenCalled();
    expect(result?.get(id)?.steamId64).toBe(id);
  });
});

describe('fetchSteamOwnedGames cache validation (#1189)', () => {
  it('treats a malformed cached owned-games entry as cold and re-fetches it', async () => {
    const redis = memoryRedis();
    const id = 76561198000000200n;
    redis.store.set(`steam-owned-games:${id}`, JSON.stringify({ unexpected: 'shape' }));
    const request = vi.fn(async () => ({
      ok: true,
      json: async () => ({ response: { games: [{ appid: 393380, playtime_forever: 42 }] } }),
    }));

    const result = await fetchSteamOwnedGames(id, {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(result?.playtimeMinutes).toBe(42);
  });
});

describe('fetchSteamOwnedGames cache lifetime', () => {
  function ownedGamesFetch(payload: unknown) {
    return vi.fn(async () => ({ ok: true, json: async () => payload }));
  }

  it('caches a known answer for a day', async () => {
    const redis = memoryRedis();
    await fetchSteamOwnedGames(76561198000000210n, {
      apiKey: 'test-key',
      redis,
      fetch: ownedGamesFetch({
        response: { games: [{ appid: 393380, playtime_forever: 5 }] },
      }) as unknown as typeof fetch,
    });

    expect(redis.set).toHaveBeenCalledWith(
      'steam-owned-games:76561198000000210',
      expect.any(String),
      'EX',
      OWNED_GAMES_CACHE_TTL_SECONDS,
    );
  });

  it('caches an unknown answer (private library) only briefly', async () => {
    const redis = memoryRedis();
    const result = await fetchSteamOwnedGames(76561198000000211n, {
      apiKey: 'test-key',
      redis,
      fetch: ownedGamesFetch({ response: {} }) as unknown as typeof fetch,
    });

    expect(result).toEqual({ ownsSquad: null, playtimeMinutes: null });
    expect(OWNED_GAMES_UNKNOWN_CACHE_TTL_SECONDS).toBeLessThan(OWNED_GAMES_CACHE_TTL_SECONDS);
    expect(redis.set).toHaveBeenCalledWith(
      'steam-owned-games:76561198000000211',
      expect.any(String),
      'EX',
      OWNED_GAMES_UNKNOWN_CACHE_TTL_SECONDS,
    );
  });
});

describe('bypassCache', () => {
  const id = '76561198000000300';
  const cachedBan = {
    steamId64: id,
    communityBanned: false,
    vacBanned: false,
    vacBanCount: 0,
    gameBanCount: 0,
    daysSinceLastBan: null,
    economyBan: null,
  };

  it('asks Steam for bans even when a cached ban list exists, and caches the fresh one', async () => {
    const redis = memoryRedis();
    redis.store.set(`steam-bans:${id}`, JSON.stringify(cachedBan));
    const request = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        players: [{ SteamId: id, VACBanned: true, NumberOfVACBans: 1, DaysSinceLastBan: 0 }],
      }),
    }));

    const result = await fetchSteamBans([BigInt(id)], {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
      bypassCache: true,
    });

    expect(redis.get).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    expect(result?.get(id)?.vacBanned).toBe(true);
    expect(JSON.parse(redis.store.get(`steam-bans:${id}`) ?? '{}').vacBanned).toBe(true);
  });

  it('asks Steam for the profile and owned games despite cached copies', async () => {
    const redis = memoryRedis();
    redis.store.set(
      `steam-profile:${id}`,
      JSON.stringify({ persona: 'Old', avatarUrl: '', visibility: 3, createdAt: null }),
    );
    redis.store.set(
      `steam-owned-games:${id}`,
      JSON.stringify({ ownsSquad: null, playtimeMinutes: null }),
    );
    const request = vi.fn(async (url: URL) => ({
      ok: true,
      json: async () =>
        url.pathname.includes('GetPlayerSummaries')
          ? { response: { players: [{ steamid: id, personaname: 'New' }] } }
          : { response: { games: [{ appid: 393380, playtime_forever: 9 }] } },
    }));
    const deps = {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
      bypassCache: true,
    };

    const profiles = await fetchSteamProfiles([BigInt(id)], deps);
    const owned = await fetchSteamOwnedGames(BigInt(id), deps);

    expect(request).toHaveBeenCalledTimes(2);
    expect(profiles?.get(id)?.persona).toBe('New');
    expect(owned).toEqual({ ownsSquad: true, playtimeMinutes: 9 });
  });
});

// #53 (#1188): a hung api.steampowered.com used to hold Steam login (and the
// steam-refresh tick) for undici's 300 s default.
describe('Steam request deadline', () => {
  /** A fetch that never answers on its own — it settles only when aborted. */
  function hangingFetch() {
    return vi.fn(
      (_url: URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) return;
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    );
  }

  const calls = [
    [
      'fetchSteamProfiles',
      (deps: Parameters<typeof fetchSteamProfiles>[1]) =>
        fetchSteamProfiles([76561198000000001n], deps),
    ],
    [
      'fetchSteamBans',
      (deps: Parameters<typeof fetchSteamBans>[1]) => fetchSteamBans([76561198000000001n], deps),
    ],
    [
      'fetchSteamOwnedGames',
      (deps: Parameters<typeof fetchSteamOwnedGames>[1]) =>
        fetchSteamOwnedGames(76561198000000001n, deps),
    ],
  ] as const;

  it.each(calls)('%s aborts a hung request after timeoutMs', async (_name, call) => {
    const request = hangingFetch();
    const started = Date.now();
    // A timed-out request is a failed batch (#80 partial-batch contract): the
    // call resolves null when nothing was recovered, well before undici's 300 s.
    await expect(
      call({
        apiKey: 'key',
        redis: memoryRedis(),
        fetch: request as unknown as typeof fetch,
        timeoutMs: 50,
      }),
    ).resolves.toBeNull();
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it.each(calls)('%s always sends an abort signal (default deadline)', async (_name, call) => {
    const request = vi.fn(async (_url: URL, _init?: RequestInit) => ({
      ok: false,
      json: async () => ({}),
    }));
    await call({ apiKey: 'key', redis: memoryRedis(), fetch: request as unknown as typeof fetch });
    expect(request.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('cache round trips (#1190)', () => {
  it('reads every cache key of a batch concurrently instead of one at a time', async () => {
    let inFlight = 0;
    let peak = 0;
    const redis = {
      get: vi.fn(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        return null;
      }),
      set: vi.fn(async () => 'OK' as const),
    };
    const ids = Array.from({ length: 20 }, (_, i) => 76561198000000000n + BigInt(i));
    const request = vi.fn(async () => ({ ok: true, json: async () => ({ players: [] }) }));

    await fetchSteamBans(ids, { apiKey: 'k', redis, fetch: request as unknown as typeof fetch });
    expect(peak).toBe(20);
    peak = 0;
    await fetchSteamProfiles(ids, {
      apiKey: 'k',
      redis,
      fetch: request as unknown as typeof fetch,
    });
    expect(peak).toBe(20);
  });
});

describe('malformed Steam payloads', () => {
  const ID = '76561198000000321';

  function respondWith(body: unknown) {
    return vi.fn(async () => ({ ok: true, json: async () => body }));
  }

  it.each([
    ['a JSON null body', null],
    ['a players value that is not a list', { response: { players: 'none' } }],
  ])('profiles: %s is a failed request and caches nothing', async (_name, body) => {
    const redis = memoryRedis();
    const result = await fetchSteamProfiles([BigInt(ID)], {
      apiKey: 'test-key',
      redis,
      fetch: respondWith(body) as unknown as typeof fetch,
    });

    expect(result).toBeNull();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('profiles: a field of the wrong type degrades to the empty value instead of failing', async () => {
    const redis = memoryRedis();
    const result = await fetchSteamProfiles([BigInt(ID)], {
      apiKey: 'test-key',
      redis,
      fetch: respondWith({
        response: {
          players: [
            { steamid: ID, personaname: 7, avatarfull: 'a.png', communityvisibilitystate: '3' },
          ],
        },
      }) as unknown as typeof fetch,
    });

    expect(result?.get(ID)).toEqual({
      persona: '',
      avatarUrl: 'a.png',
      visibility: null,
      createdAt: null,
    });
  });

  it('profiles: a cached entry that is not an object is refetched', async () => {
    const redis = memoryRedis();
    redis.store.set(`steam-profile:${ID}`, 'null');
    const request = respondWith({
      response: { players: [{ steamid: ID, personaname: 'Fresh' }] },
    });

    const result = await fetchSteamProfiles([BigInt(ID)], {
      apiKey: 'test-key',
      redis,
      fetch: request as unknown as typeof fetch,
    });

    expect(request).toHaveBeenCalledOnce();
    expect(result?.get(ID)?.persona).toBe('Fresh');
  });

  it.each([
    ['a JSON null body', null],
    ['a players value that is not a list', { players: { SteamId: ID } }],
  ])('bans: %s is a failed request and caches nothing', async (_name, body) => {
    const redis = memoryRedis();
    const result = await fetchSteamBans([BigInt(ID)], {
      apiKey: 'test-key',
      redis,
      fetch: respondWith(body) as unknown as typeof fetch,
    });

    expect(result).toBeNull();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('bans: a ban count of the wrong type reads as zero', async () => {
    const result = await fetchSteamBans([BigInt(ID)], {
      apiKey: 'test-key',
      redis: memoryRedis(),
      fetch: respondWith({
        players: [{ SteamId: ID, VACBanned: true, NumberOfVACBans: 'many' }],
      }) as unknown as typeof fetch,
    });

    expect(result?.get(ID)).toMatchObject({ vacBanned: true, vacBanCount: 0 });
  });

  it.each([
    ['a JSON null body', null],
    ['a games value that is not a list', { response: { games: 'all' } }],
  ])('owned games: %s is a failed request and caches nothing', async (_name, body) => {
    const redis = memoryRedis();
    const result = await fetchSteamOwnedGames(BigInt(ID), {
      apiKey: 'test-key',
      redis,
      fetch: respondWith(body) as unknown as typeof fetch,
    });

    expect(result).toBeNull();
    expect(redis.set).not.toHaveBeenCalled();
  });
});
