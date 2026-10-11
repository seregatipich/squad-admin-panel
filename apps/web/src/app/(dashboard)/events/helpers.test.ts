import { EVENT_TYPES } from '@squad/shared-types';
import { describe, expect, it } from 'vitest';
import {
  appendEventPage,
  buildCountApiQuery,
  buildExportApiQuery,
  buildListApiQuery,
  buildQueryString,
  defaultFilters,
  type EventFilters,
  type EventListItem,
  eventsBatchAffectsList,
  formatDateTime,
  kindLabel,
  kindOptionsFromEvents,
  kindTone,
  mergeEventPage,
  PLAYER_QUERY_MAX_LENGTH,
  parseFilters,
  resolveDateRange,
  serverOptionsFromEvents,
  shortServerName,
} from './helpers';

function params(query: string): URLSearchParams {
  return new URLSearchParams(query);
}

function makeEvent(overrides: Partial<EventListItem> = {}): EventListItem {
  return {
    event_id: overrides.event_id ?? '11111111-1111-1111-1111-111111111111',
    server_id: overrides.server_id === undefined ? 'srv-1' : overrides.server_id,
    server_name: overrides.server_name === undefined ? 'Main Server' : overrides.server_name,
    server_slug: overrides.server_slug === undefined ? 'main' : overrides.server_slug,
    occurred_at: overrides.occurred_at ?? '2026-07-02T10:00:00.000Z',
    kind: overrides.kind ?? 'player.connected',
    version: overrides.version ?? 1,
    actor_kind: overrides.actor_kind === undefined ? 'system' : overrides.actor_kind,
    actor_id: overrides.actor_id === undefined ? 'plr-1' : overrides.actor_id,
    actor_nickname: overrides.actor_nickname === undefined ? 'Rambo' : overrides.actor_nickname,
    correlation_id: overrides.correlation_id === undefined ? null : overrides.correlation_id,
  };
}

describe('events helpers', () => {
  it('round-trips filters through the query string', () => {
    const filters: EventFilters = {
      servers: ['aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'],
      kinds: ['player.connected', 'match.ended'],
      playerQuery: 'rambo',
      ruleId: '22222222-2222-2222-2222-222222222222',
      preset: 'custom',
      from: '2026-07-01',
      to: '2026-07-31',
      order: 'asc',
    };
    const parsed = parseFilters(params(buildQueryString(filters)));
    expect(parsed).toEqual(filters);
  });

  it('round-trips the rule filter through the "rule" query param', () => {
    const filters: EventFilters = {
      ...defaultFilters(),
      ruleId: '33333333-3333-4333-8333-333333333333',
    };
    const qs = buildQueryString(filters);
    expect(new URLSearchParams(qs).get('rule')).toBe('33333333-3333-4333-8333-333333333333');
    expect(parseFilters(params(qs))).toEqual(filters);
  });

  it('sends the rule filter as ruleId on list/count/export API queries', () => {
    const filters: EventFilters = {
      ...defaultFilters(),
      ruleId: '33333333-3333-4333-8333-333333333333',
    };
    for (const qs of [
      buildListApiQuery(filters),
      buildCountApiQuery(filters),
      buildExportApiQuery(filters),
    ]) {
      expect(new URLSearchParams(qs).get('ruleId')).toBe('33333333-3333-4333-8333-333333333333');
    }
  });

  it('defaults to empty desc filters', () => {
    expect(parseFilters(params(''))).toEqual(defaultFilters());
  });

  it('appends repeated serverId and kind params for the API', () => {
    const filters: EventFilters = {
      ...defaultFilters(),
      servers: ['a', 'b'],
      kinds: ['player.connected', 'player.disconnected'],
      playerQuery: 'ghost',
    };
    const qs = buildListApiQuery(filters, { limit: 25 });
    const search = new URLSearchParams(qs);
    expect(search.getAll('serverId')).toEqual(['a', 'b']);
    expect(search.getAll('kind')).toEqual(['player.connected', 'player.disconnected']);
    expect(search.get('playerQuery')).toBe('ghost');
    expect(search.get('order')).toBe('desc');
    expect(search.get('limit')).toBe('25');
  });

  it('locks the server id when provided and ignores filter servers', () => {
    const filters: EventFilters = { ...defaultFilters(), servers: ['ignored'] };
    const search = new URLSearchParams(buildListApiQuery(filters, { lockedServerId: 'locked-id' }));
    expect(search.getAll('serverId')).toEqual(['locked-id']);
  });

  it('adds the csv format flag to the export query', () => {
    const search = new URLSearchParams(
      buildExportApiQuery(defaultFilters(), { lockedServerId: 'srv-x' }),
    );
    expect(search.get('format')).toBe('csv');
    expect(search.getAll('serverId')).toEqual(['srv-x']);
  });

  it('omits pagination fields from the count query', () => {
    const search = new URLSearchParams(buildCountApiQuery(defaultFilters()));
    expect(search.get('limit')).toBeNull();
    expect(search.get('cursor')).toBeNull();
  });

  it('resolves the custom date range to full days', () => {
    const range = resolveDateRange({
      ...defaultFilters(),
      preset: 'custom',
      from: '2026-07-01',
      to: '2026-07-02',
    });
    expect(range.dateFrom?.getHours()).toBe(0);
    expect(range.dateTo?.getHours()).toBe(23);
  });

  it('resolves a fixed 30-day window relative to now', () => {
    const now = new Date('2026-07-31T12:00:00.000Z');
    const range = resolveDateRange({ ...defaultFilters(), preset: '30days' }, now);
    expect(range.dateTo).toEqual(now);
    expect(range.dateFrom).toEqual(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000));
  });

  it('derives server and kind options from loaded events', () => {
    const items = [
      makeEvent({ event_id: 'e1', server_id: 'srv-1', kind: 'player.connected' }),
      makeEvent({ event_id: 'e2', server_id: 'srv-2', kind: 'combat.custom' }),
      makeEvent({ event_id: 'e3', server_id: null }),
    ];
    expect(serverOptionsFromEvents(items).map((entry) => entry.id)).toEqual(['srv-1', 'srv-2']);
    expect(kindOptionsFromEvents(items).map((entry) => entry.value)).toContain('combat.custom');
  });

  it('merges and appends pages without duplicating events', () => {
    const first = makeEvent({ event_id: 'e1' });
    const second = makeEvent({ event_id: 'e2' });
    expect(appendEventPage([first], [first, second]).map((event) => event.event_id)).toEqual([
      'e1',
      'e2',
    ]);
    expect(mergeEventPage([second], [first, second]).map((event) => event.event_id)).toEqual([
      'e2',
      'e1',
    ]);
  });

  it('labels known kinds and tones crash events red', () => {
    expect(kindLabel('player.connected')).toBe('Игрок подключился');
    expect(kindLabel('unknown.kind')).toBe('unknown.kind');
    expect(kindTone('server.crashed')).toContain('red');
    expect(kindTone('player.connected')).toContain('emerald');
  });

  it('labels banname.matched and tones it amber', () => {
    expect(kindLabel('banname.matched')).toBe('Совпадение по запрещённому нику');
    expect(kindTone('banname.matched')).toContain('amber');
  });

  it('labels the squad history kinds in Russian and offers them as filters', () => {
    expect(kindLabel('squad.created')).toBe('Отряд создан');
    expect(kindLabel('squad.leader_changed')).toBe('Смена командира отряда');
    expect(kindLabel('squad.disbanded')).toBe('Отряд распущен');
    expect(kindOptionsFromEvents([]).map((option) => option.value)).toEqual(
      expect.arrayContaining(['squad.created', 'squad.leader_changed', 'squad.disbanded']),
    );
  });

  it('falls back through slug, name, id for the server label', () => {
    expect(shortServerName(makeEvent({ server_slug: 'main' }))).toBe('main');
    expect(shortServerName(makeEvent({ server_slug: null, server_name: 'Named' }))).toBe('Named');
    expect(
      shortServerName(
        makeEvent({ server_slug: null, server_name: null, server_id: 'abcdefgh1234' }),
      ),
    ).toBe('abcdefgh');
  });

  it('formats and guards timestamps', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime('not-a-date')).toBe('—');
    expect(formatDateTime('2026-07-02T10:00:00.000Z')).not.toBe('—');
  });
});

describe('eventsBatchAffectsList', () => {
  const batch = { server_id: 'srv-1', kinds: ['player.connected', 'combat_damage'] };

  it('refreshes the default newest-first list for any server', () => {
    expect(eventsBatchAffectsList(batch, defaultFilters())).toBe(true);
    expect(eventsBatchAffectsList({ server_id: null, kinds: ['x'] }, defaultFilters())).toBe(true);
  });

  it('on a server page, reacts only to that server', () => {
    expect(eventsBatchAffectsList(batch, defaultFilters(), 'srv-1')).toBe(true);
    expect(eventsBatchAffectsList(batch, defaultFilters(), 'srv-2')).toBe(false);
    expect(eventsBatchAffectsList({ ...batch, server_id: null }, defaultFilters(), 'srv-1')).toBe(
      false,
    );
  });

  it('honours the server filter of the global list', () => {
    const filters: EventFilters = { ...defaultFilters(), servers: ['srv-2'] };
    expect(eventsBatchAffectsList(batch, filters)).toBe(false);
    expect(eventsBatchAffectsList({ ...batch, server_id: null }, filters)).toBe(false);
    expect(eventsBatchAffectsList(batch, { ...filters, servers: ['srv-2', 'srv-1'] })).toBe(true);
  });

  it('skips batches whose kinds the list filters out', () => {
    expect(eventsBatchAffectsList(batch, { ...defaultFilters(), kinds: ['match.ended'] })).toBe(
      false,
    );
    expect(eventsBatchAffectsList(batch, { ...defaultFilters(), kinds: ['combat_damage'] })).toBe(
      true,
    );
  });

  it('leaves oldest-first lists and windows that already ended alone', () => {
    expect(eventsBatchAffectsList(batch, { ...defaultFilters(), order: 'asc' })).toBe(false);
    expect(eventsBatchAffectsList(batch, { ...defaultFilters(), preset: 'yesterday' })).toBe(false);
    expect(
      eventsBatchAffectsList(batch, { ...defaultFilters(), preset: 'custom', to: '2026-01-01' }),
    ).toBe(false);
    expect(
      eventsBatchAffectsList(batch, { ...defaultFilters(), preset: 'custom', from: '2026-01-01' }),
    ).toBe(true);
  });

  it('still appends to a custom range ending today, since the range covers now', () => {
    const now = new Date('2026-07-02T10:00:00.000Z');
    expect(
      eventsBatchAffectsList(
        batch,
        { ...defaultFilters(), preset: 'custom', to: '2026-07-02' },
        undefined,
        now,
      ),
    ).toBe(true);
  });
});

describe('parseFilters — values the API would answer with a 400', () => {
  const serverId = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

  it('drops servers that are not uuids and keeps the valid ones', () => {
    const parsed = parseFilters(params(`servers=${serverId},not-a-uuid,,srv-1`));
    expect(parsed.servers).toEqual([serverId]);
  });

  it('drops a rule that is not a uuid', () => {
    expect(parseFilters(params('rule=rule-abc')).ruleId).toBe('');
  });

  it('cuts an over-long player query to the API limit', () => {
    const parsed = parseFilters(params(`q=${'x'.repeat(300)}`));
    expect(parsed.playerQuery).toHaveLength(PLAYER_QUERY_MAX_LENGTH);
  });

  it('drops kinds longer than the API allows', () => {
    const parsed = parseFilters(params(`kinds=match.ended,${'k'.repeat(65)}`));
    expect(parsed.kinds).toEqual(['match.ended']);
  });
});

describe('kindLabel', () => {
  it('has a Russian label for every event type the API can emit', () => {
    const unlabelled = EVENT_TYPES.filter((type) => kindLabel(type) === type);
    expect(unlabelled).toEqual([]);
  });

  it('falls back to the raw kind for an unknown type', () => {
    expect(kindLabel('something.new')).toBe('something.new');
  });
});
