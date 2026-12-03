import { describe, expect, it } from 'vitest';
import type { ChatDto } from '@/lib/data/dto';
import {
  buildQueryString,
  type ChatRow,
  channelToScope,
  chatListQuery,
  dtoToRow,
  EMPTY_FILTERS,
  hasActiveFilters,
  mergeHeadRows,
  parseFilters,
  playerHref,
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
      scope: 'squad',
      message: 'Нужен медик на FOB',
      teamId: 2,
      serverId: 'srv-1',
      sentAt: DTO.at,
      isFlagged: true,
    });
    expect(scopeMeta('squad').labelRu).toBe('Отряд');
    expect(scopeMeta('broadcast').labelRu).toBe('Прочее');
  });

  it('maps a chat channel of the live bus to an archive scope', () => {
    expect(channelToScope('ChatTeam')).toBe('team');
    expect(channelToScope('ChatAdmin')).toBe('admin');
  });

  it('names the author from the profile, then #id; no player is «Сервер»', () => {
    const names = new Map([[1001, 'Krovlin']]);
    expect(rowAuthor(row(), names)).toBe('Krovlin');
    expect(rowAuthor(row({ playerId: 7 }), names)).toBe('#7');
    expect(rowAuthor(row({ playerId: null }), names)).toBe('Сервер');
    expect(playerHref(row())).toBe('/all-players/1001');
    expect(playerHref(row({ playerId: null }))).toBeNull();
  });

  it('merges head refetches without duplicates', () => {
    const a = row();
    const b = row({ key: 'db:srv-1:43', message: 'другое' });
    expect(mergeHeadRows([a], [b, a])).toEqual([b, a]);
    const current = [a];
    expect(mergeHeadRows(current, [a])).toBe(current);
  });

  it('labels teams', () => {
    expect(teamFlagMeta(1)?.label).toBe('К1');
    expect(teamFlagMeta(null)).toBeNull();
  });
});
