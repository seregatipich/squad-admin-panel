import { describe, expect, it } from 'vitest';
import { isActiveMark, itemsOf, type MarkView, markTitle, markTitles } from './marks';

function mark(overrides: Partial<MarkView> = {}): MarkView {
  return {
    id: 1,
    player_id: 7,
    mark_type: 'aimbot',
    comment: null,
    created_by_player_id: 2,
    created_by_service_account_id: null,
    created_at: '2026-12-01T10:00:00Z',
    removed_at: null,
    removed_by_player_id: null,
    removed_by_service_account_id: null,
    remove_reason: null,
    ...overrides,
  };
}

describe('marks', () => {
  it('reads a mark as active until it has removed_at', () => {
    expect(isActiveMark(mark())).toBe(true);
    expect(isActiveMark(mark({ removed_at: '2026-12-02T10:00:00Z' }))).toBe(false);
  });

  it('reads items of the {items} envelope and nothing from any other body', () => {
    expect(itemsOf({ items: [mark()] })).toHaveLength(1);
    expect(itemsOf(null)).toEqual([]);
    expect(itemsOf([mark()] as never)).toEqual([]);
  });

  it('titles a known type and falls back to the raw code for an unknown one', () => {
    const titles = markTitles([{ code: 'aimbot', title: 'Aimbot', active: true }]);
    expect(markTitle(titles, 'aimbot')).toBe('Aimbot');
    expect(markTitle(titles, 'future_cheat')).toBe('future_cheat');
  });
});
