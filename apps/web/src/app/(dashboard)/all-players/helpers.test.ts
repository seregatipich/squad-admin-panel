import { describe, expect, it } from 'vitest';
import {
  buildPlayersListQuery,
  buildPlayersViewQuery,
  DEFAULT_SORT_STATE,
  nextSortState,
  parsePlayersViewParams,
} from './helpers';

describe('nextSortState', () => {
  it('nextSortState flips the direction when the active column is clicked again', () => {
    expect(nextSortState({ key: 'last_seen', dir: 'desc' }, 'last_seen')).toEqual({
      key: 'last_seen',
      dir: 'asc',
    });
  });

  it('nextSortState flips back on a third click of the same column', () => {
    const once = nextSortState(DEFAULT_SORT_STATE, 'last_seen');
    const twice = nextSortState(once, 'last_seen');
    expect(twice).toEqual({ key: 'last_seen', dir: 'desc' });
  });

  it('nextSortState switches column and applies that column default direction', () => {
    expect(nextSortState({ key: 'nickname', dir: 'desc' }, 'total_time')).toEqual({
      key: 'total_time',
      dir: 'desc',
    });
    expect(nextSortState({ key: 'last_seen', dir: 'asc' }, 'created')).toEqual({
      key: 'created',
      dir: 'desc',
    });
  });

  it('nextSortState starts the nickname column ascending', () => {
    expect(nextSortState(DEFAULT_SORT_STATE, 'nickname')).toEqual({
      key: 'nickname',
      dir: 'asc',
    });
  });
});

describe('buildPlayersListQuery', () => {
  it('buildPlayersListQuery sends a picked page size as limit, offset only after the first page', () => {
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false, 1, '', 25)).toBe(
      'sort=last_seen&dir=desc&limit=25',
    );
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false, 3, '', 50)).toBe(
      'sort=last_seen&dir=desc&limit=50&offset=100',
    );
  });

  it('buildPlayersListQuery emits sort and dir for the default state', () => {
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false)).toBe('sort=last_seen&dir=desc');
  });

  it('buildPlayersListQuery appends filter=new when the new-players toggle is on', () => {
    expect(buildPlayersListQuery({ key: 'nickname', dir: 'asc' }, true)).toBe(
      'sort=nickname&dir=asc&filter=new',
    );
  });

  it('buildPlayersListQuery sends no paging params for the first page', () => {
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false, 1)).toBe('sort=last_seen&dir=desc');
  });

  it('buildPlayersListQuery appends limit and offset for later pages', () => {
    expect(buildPlayersListQuery({ key: 'nickname', dir: 'asc' }, true, 3)).toBe(
      'sort=nickname&dir=asc&filter=new&limit=200&offset=400',
    );
  });

  it('buildPlayersListQuery omits filter when the new-players toggle is off', () => {
    expect(buildPlayersListQuery({ key: 'nickname', dir: 'asc' }, false)).toBe(
      'sort=nickname&dir=asc',
    );
  });

  it('sends q so the search runs server-side instead of over only the loaded page (#485)', () => {
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false, 1, 'Alpha')).toBe(
      'sort=last_seen&dir=desc&q=Alpha',
    );
  });

  it('trims q and omits it when empty', () => {
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false, 1, '   ')).toBe(
      'sort=last_seen&dir=desc',
    );
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false, 1, '  Bravo  ')).toBe(
      'sort=last_seen&dir=desc&q=Bravo',
    );
  });

  it('omits q longer than the API accepts (64 chars)', () => {
    const tooLong = 'x'.repeat(65);
    expect(buildPlayersListQuery(DEFAULT_SORT_STATE, false, 1, tooLong)).toBe(
      'sort=last_seen&dir=desc',
    );
  });
});

describe('players view in the address bar', () => {
  it('round-trips a non-default view', () => {
    const state = {
      sort: { key: 'nickname', dir: 'desc' },
      onlyNew: true,
      onlyOnline: true,
      page: 3,
      q: 'Alpha',
    } as const;
    const query = buildPlayersViewQuery(state);
    expect(parsePlayersViewParams(new URLSearchParams(query))).toEqual(state);
  });

  it('leaves the address bar clean for the default view', () => {
    expect(
      buildPlayersViewQuery({
        sort: DEFAULT_SORT_STATE,
        onlyNew: false,
        onlyOnline: false,
        page: 1,
        q: '  ',
      }),
    ).toBe('');
  });

  it('falls back to defaults on unknown or malformed params', () => {
    expect(
      parsePlayersViewParams(new URLSearchParams('sort=bogus&dir=up&page=-4&new=yes')),
    ).toEqual({
      sort: DEFAULT_SORT_STATE,
      onlyNew: false,
      onlyOnline: false,
      page: 1,
      q: '',
    });
  });

  it('uses the column default direction when only the sort key is given', () => {
    expect(parsePlayersViewParams(new URLSearchParams('sort=nickname')).sort).toEqual({
      key: 'nickname',
      dir: 'asc',
    });
  });
});
