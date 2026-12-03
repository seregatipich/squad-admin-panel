import { describe, expect, it } from 'vitest';

import { clansPath, toClanPage, visibleClans } from './clan-list';

const DTO = {
  id: 3,
  tag: 'ALF',
  name: 'Альфа',
  source: 'panel',
  priority_expires_at: null,
  member_count: 4,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

describe('clan list', () => {
  it('asks only for limit and cursor, the fields ClansQuery accepts', () => {
    expect(clansPath(100, null)).toBe('/api/v1/clans?limit=100');
    expect(clansPath(100, 'c 1')).toBe('/api/v1/clans?limit=100&cursor=c+1');
  });

  it('reads a ClanDto page and drops unreadable rows', () => {
    expect(toClanPage({ items: [DTO, { id: 1 }], next_cursor: 'n' })).toEqual({
      items: [
        {
          id: '3',
          tag: 'ALF',
          name: 'Альфа',
          source: 'panel',
          member_count: 4,
          priority_expires_at: null,
        },
      ],
      nextCursor: 'n',
    });
    expect(toClanPage(null)).toEqual({ items: [], nextCursor: null });
  });

  it('filters by name or tag and sorts in the browser', () => {
    const { items } = toClanPage({
      items: [DTO, { ...DTO, id: 4, tag: 'BRV', name: 'Браво', member_count: 9 }],
    });
    expect(visibleClans(items, 'brv', 'name', 'asc').map((c) => c.name)).toEqual(['Браво']);
    expect(visibleClans(items, '', 'members', 'desc').map((c) => c.name)).toEqual([
      'Браво',
      'Альфа',
    ]);
    expect(visibleClans(items, '', 'name', 'asc').map((c) => c.name)).toEqual(['Альфа', 'Браво']);
  });
});
