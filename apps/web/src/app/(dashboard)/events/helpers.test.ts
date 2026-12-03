import { describe, expect, it } from 'vitest';
import { EVENT_TYPES, type EventRecord } from '@/lib/data/dto';
import {
  buildQueryString,
  defaultFilters,
  EVENT_TYPE_OPTIONS,
  type EventFilters,
  eventActor,
  eventKey,
  eventsBatchAffectsList,
  eventsQuery,
  hasActiveFilters,
  kindLabel,
  PLAYER_QUERY_MAX_LENGTH,
  parseFilters,
  shortServerName,
} from './helpers';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

function filters(overrides: Partial<EventFilters> = {}): EventFilters {
  return { ...defaultFilters(), ...overrides };
}

function record(data: unknown, ctx: Partial<EventRecord['payload']['ctx']> = {}): EventRecord {
  return {
    server_id: A,
    id: 9,
    event_at: '2026-12-03T05:00:00Z',
    event_type: 'PLAYER_DIED',
    match_id: null,
    payload: {
      data,
      ctx: {
        match_id: null,
        steam_id: null,
        eos_id: null,
        team_id: null,
        squad_id: null,
        participants: [],
        teamkill: null,
        by: null,
        backfill: false,
        ...ctx,
      },
    },
  };
}

describe('events URL filters', () => {
  it('round-trips and defaults to the last 24 hours', () => {
    const parsed = parseFilters(
      new URLSearchParams(`servers=${A},${B}&kinds=PLAYER_DIED,CHAT_MESSAGE&q=Krovlin&preset=week`),
    );
    expect(parsed).toEqual({
      servers: [A],
      kinds: ['PLAYER_DIED', 'CHAT_MESSAGE'],
      playerQuery: 'Krovlin',
      preset: 'week',
      from: '',
      to: '',
    });
    expect(parseFilters(new URLSearchParams(buildQueryString(parsed)))).toEqual(parsed);
    expect(parseFilters(new URLSearchParams(''))).toEqual(defaultFilters());
    expect(buildQueryString(defaultFilters())).toBe('');
  });

  it('drops what the backend would reject and ignores retired params', () => {
    const parsed = parseFilters(
      new URLSearchParams(
        `servers=not-a-uuid&kinds=player.connected,PLAYER_DIED&preset=all&order=asc&rule=${A}&q=${'x'.repeat(200)}`,
      ),
    );
    expect(parsed.servers).toEqual([]);
    expect(parsed.kinds).toEqual(['PLAYER_DIED']);
    expect(parsed.preset).toBe('24h');
    expect(parsed.playerQuery).toHaveLength(PLAYER_QUERY_MAX_LENGTH);
  });

  it('keeps custom bounds only for the custom preset, incl. the UTC instants statistics links use', () => {
    const custom = parseFilters(
      new URLSearchParams(
        'preset=custom&from=2026-07-04T00:00:00.000Z&to=2026-07-04T23:59:59.999Z',
      ),
    );
    expect(custom).toMatchObject({
      from: '2026-07-04T00:00:00.000Z',
      to: '2026-07-04T23:59:59.999Z',
    });
    expect(parseFilters(new URLSearchParams('preset=week&from=2026-07-01'))).toMatchObject({
      from: '',
    });
  });

  it('counts active filters', () => {
    expect(hasActiveFilters(defaultFilters())).toBe(false);
    expect(hasActiveFilters(filters({ preset: 'today' }))).toBe(true);
  });
});

describe('eventsQuery', () => {
  const now = new Date('2026-12-03T12:00:00');

  it('sends no period for the default window and joins the types', () => {
    expect(eventsQuery(filters({ kinds: ['PLAYER_DIED'], servers: [A] }), { now })).toEqual({
      serverId: A,
      playerId: undefined,
      types: ['PLAYER_DIED'],
      from: undefined,
      to: undefined,
      cursor: null,
      limit: 50,
    });
  });

  it('resolves presets, prefers the locked server and passes players.id and the cursor', () => {
    const query = eventsQuery(filters({ preset: 'today', servers: [A] }), {
      now,
      lockedServerId: B,
      playerId: '1001',
      cursor: 'c',
      limit: 100,
    });
    expect(query).toMatchObject({ serverId: B, playerId: '1001', cursor: 'c', limit: 100 });
    expect(query.from).toBe(new Date('2026-12-03T00:00:00').toISOString());
    expect(query.to).toBe(now.toISOString());
  });
});

describe('rows', () => {
  it('keys a row by server and id', () => {
    expect(eventKey({ server_id: A, id: 5 })).toBe(`${A}:5`);
  });

  it('finds the actor in payload.data, then ctx', () => {
    expect(eventActor(record({ name: 'Krovlin' }))).toBe('Krovlin');
    expect(eventActor(record({ attacker_name: 'Медведь', victim_name: 'x' }))).toBe('Медведь');
    expect(eventActor(record({}, { steam_id: '76561198000733103' }))).toBe('76561198000733103');
    expect(eventActor(record(null, { eos_id: 'abc' }))).toBe('abc');
    expect(eventActor(record({ name: '  ' }))).toBeNull();
  });

  it('labels every backend type in Russian and falls back to the raw type', () => {
    for (const type of EVENT_TYPES) expect(kindLabel(type)).not.toBe(type);
    expect(kindLabel('SOMETHING_NEW')).toBe('SOMETHING_NEW');
    expect(EVENT_TYPE_OPTIONS).toHaveLength(EVENT_TYPES.length);
  });

  it('shortens server names', () => {
    expect(shortServerName('Гарнизон | Narva')).toBe('Narva');
    expect(shortServerName('Narva')).toBe('Narva');
  });
});

describe('eventsBatchAffectsList', () => {
  const batch = (server_id: string | null, kinds: string[]) => ({ server_id, kinds });
  const now = new Date('2026-12-03T12:00:00');

  it('refreshes the default list for any server', () => {
    expect(
      eventsBatchAffectsList(batch(A, ['PLAYER_DIED']), defaultFilters(), undefined, now),
    ).toBe(true);
  });

  it('on a server page or with a server filter, reacts only to that server', () => {
    expect(eventsBatchAffectsList(batch(B, []), defaultFilters(), A, now)).toBe(false);
    expect(eventsBatchAffectsList(batch(B, []), filters({ servers: [A] }), undefined, now)).toBe(
      false,
    );
    expect(eventsBatchAffectsList(batch(A, []), filters({ servers: [A] }), undefined, now)).toBe(
      true,
    );
  });

  it('skips batches whose types the list filters out and windows that already ended', () => {
    expect(
      eventsBatchAffectsList(
        batch(A, ['CHAT_MESSAGE']),
        filters({ kinds: ['PLAYER_DIED'] }),
        undefined,
        now,
      ),
    ).toBe(false);
    expect(
      eventsBatchAffectsList(batch(A, []), filters({ preset: 'yesterday' }), undefined, now),
    ).toBe(false);
    expect(
      eventsBatchAffectsList(
        batch(A, []),
        filters({ preset: 'custom', from: '2026-11-01', to: '2026-11-02' }),
        undefined,
        now,
      ),
    ).toBe(false);
    expect(
      eventsBatchAffectsList(
        batch(A, []),
        filters({ preset: 'custom', from: '2026-12-01', to: '2026-12-03' }),
        undefined,
        now,
      ),
    ).toBe(true);
  });
});
