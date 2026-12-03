import { describe, expect, it } from 'vitest';
import type { ChatDto } from '@/lib/data/dto';
import {
  buildQueryString,
  type ChatRow,
  channelToScope,
  chatListQuery,
  combineRows,
  dtoToRow,
  EMPTY_FILTERS,
  hasActiveFilters,
  liveMessageToRow,
  liveRowMatchesFilters,
  mergeHeadRows,
  parseFilters,
  playerHref,
  prependLiveRow,
  rowAuthor,
  scopeMeta,
  teamFlagMeta,
} from './helpers';

const DTO: ChatDto = {
  at: '2026-12-03T05:30:20.485123Z',
  server_id: 'srv-1',
  event_id: 42,
  player_id: 1001,
  channel: 'squad',
  team_id: 2,
  squad_id: 3,
  message: 'Нужен медик на FOB',
  is_flagged: true,
  flag_rule_ids: [3],
};

const row = (extra: Partial<ChatRow> = {}): ChatRow => ({ ...dtoToRow(DTO), ...extra });

describe('chat URL filters', () => {
  it('round-trips and keeps only the first server', () => {
    const parsed = parseFilters(
      new URLSearchParams(
        'player=Krovlin&text=гг&server=a&server=b&scope=team&from=2026-12-01&to=bad&flagged=1',
      ),
    );
    expect(parsed).toEqual({
      playerQuery: 'Krovlin',
      text: 'гг',
      serverIds: ['a'],
      from: '2026-12-01',
      to: '',
      flaggedOnly: true,
    });
    expect(buildQueryString(parsed)).toBe(
      'player=Krovlin&text=%D0%B3%D0%B3&server=a&from=2026-12-01&flagged=1',
    );
    expect(buildQueryString({ ...EMPTY_FILTERS, serverIds: ['srv'] })).toBe('server=srv');
  });

  it('counts active filters', () => {
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...EMPTY_FILTERS, to: '2026-12-01' })).toBe(true);
  });
});

describe('chatListQuery', () => {
  it('leaves the period to the backend default without dates', () => {
    expect(chatListQuery(EMPTY_FILTERS, undefined)).toEqual({
      serverId: undefined,
      playerRef: undefined,
      q: undefined,
      flagged: undefined,
      from: undefined,
      to: undefined,
      cursor: null,
      limit: 100,
    });
  });

  it('turns local days into an inclusive start and an exclusive next-day end', () => {
    const query = chatListQuery(
      {
        ...EMPTY_FILTERS,
        serverIds: ['s'],
        text: 'гг вп',
        flaggedOnly: true,
        from: '2026-12-01',
        to: '2026-12-31',
      },
      '1001',
      'c1',
      50,
    );
    expect(query).toMatchObject({
      serverId: 's',
      playerRef: '1001',
      q: 'гг вп',
      flagged: true,
      cursor: 'c1',
      limit: 50,
    });
    expect(query.from).toBe(new Date('2026-12-01T00:00:00').toISOString());
    expect(query.to).toBe(new Date('2027-01-01T00:00:00').toISOString());
  });
});

describe('rows', () => {
  it('maps ChatDto and its channel', () => {
    expect(dtoToRow(DTO)).toEqual({
      key: 'db:srv-1:42',
      playerId: 1001,
      liveName: null,
      scope: 'squad',
      message: 'Нужен медик на FOB',
      teamId: 2,
      serverId: 'srv-1',
      sentAt: DTO.at,
      isFlagged: true,
      live: false,
    });
    expect(scopeMeta('squad').labelRu).toBe('Отряд');
    expect(scopeMeta('broadcast').labelRu).toBe('Прочее');
  });

  it('maps a live frame, keeping its nickname and a numeric id', () => {
    const live = liveMessageToRow({
      id: 'f1',
      server_id: 'srv-1',
      ts: '2026-12-03T06:00:00Z',
      channel: 'ChatAdmin',
      player_id: '1003',
      player_name: 'Сапёр',
      steam_id64: null,
      eos_id: null,
      message: 'hi',
      source: 'log',
    });
    expect(live).toMatchObject({
      key: 'live:f1',
      playerId: 1003,
      liveName: 'Сапёр',
      scope: 'admin',
      live: true,
    });
    expect(channelToScope('ChatTeam')).toBe('team');
  });

  it('names the author from the live frame, the profile, then #id; no player is «Сервер»', () => {
    const names = new Map([[1001, 'Krovlin']]);
    expect(rowAuthor(row({ liveName: 'Живой' }), names)).toBe('Живой');
    expect(rowAuthor(row(), names)).toBe('Krovlin');
    expect(rowAuthor(row({ playerId: 7 }), names)).toBe('#7');
    expect(rowAuthor(row({ playerId: null }), names)).toBe('Сервер');
    expect(playerHref(row())).toBe('/all-players/1001');
    expect(playerHref(row({ playerId: null }))).toBeNull();
  });

  it('checks live frames against server and every word of the text', () => {
    const r = row();
    expect(liveRowMatchesFilters(r, EMPTY_FILTERS)).toBe(true);
    expect(liveRowMatchesFilters(r, { ...EMPTY_FILTERS, serverIds: ['other'] })).toBe(false);
    expect(liveRowMatchesFilters(r, { ...EMPTY_FILTERS, text: 'медик fob' })).toBe(true);
    expect(liveRowMatchesFilters(r, { ...EMPTY_FILTERS, text: 'медик танк' })).toBe(false);
    expect(liveRowMatchesFilters(r, { ...EMPTY_FILTERS, flaggedOnly: true })).toBe(false);
  });

  it('merges live rows and head refetches without duplicates', () => {
    const a = row();
    const b = row({ key: 'db:srv-1:43', message: 'другое' });
    expect(prependLiveRow([a], a)).toEqual([a]);
    expect(prependLiveRow([a], b, 1)).toEqual([b]);
    expect(mergeHeadRows([a], [b, a])).toEqual([b, a]);
    const current = [a];
    expect(mergeHeadRows(current, [a])).toBe(current);
    const live = row({ key: 'live:x', live: true, sentAt: '2026-12-03T05:30:20.485Z' });
    expect(combineRows([live], [a, b])).toEqual([live, b]);
  });

  it('labels teams', () => {
    expect(teamFlagMeta(1)?.label).toBe('К1');
    expect(teamFlagMeta(null)).toBeNull();
  });
});
