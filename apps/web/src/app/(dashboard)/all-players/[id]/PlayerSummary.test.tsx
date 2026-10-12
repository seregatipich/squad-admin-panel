// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PlayerSummary } from './PlayerSummary';
import type { Player } from './player-detail';

const BASE: Player = {
  id: 'p1',
  steam_id64: '76561198000000001',
  canonical_name: 'Alpha',
  eos_id: null,
  first_seen_at: '2026-01-01T10:00:00Z',
  last_seen_at: '2026-02-01T10:00:00Z',
  total_time_played_seconds: 7200,
};

function renderSummary(overrides: Partial<Player> = {}) {
  return render(<PlayerSummary player={{ ...BASE, ...overrides }} locale="ru-RU" />);
}

afterEach(cleanup);

describe('PlayerSummary', () => {
  it('shows a dash, not "Чисто", while Steam data was never refreshed', () => {
    renderSummary();
    const tile = screen.getByText('Статус Steam').closest('div');
    expect(tile).toHaveTextContent('—');
    expect(tile).not.toHaveTextContent('Чисто');
  });

  it('marks a VAC-banned account with the ban count in words', () => {
    renderSummary({ steam_checked_at: '2026-02-01T00:00:00Z', vac_banned: true, vac_ban_count: 2 });
    expect(screen.getByText('VAC ×2')).toBeInTheDocument();
  });

  it('reports game bans when there is no VAC ban', () => {
    renderSummary({ steam_checked_at: '2026-02-01T00:00:00Z', game_ban_count: 1 });
    expect(screen.getByText('Игровых банов: 1')).toBeInTheDocument();
  });

  it('shows "Чисто" only for a checked account without bans', () => {
    renderSummary({ steam_checked_at: '2026-02-01T00:00:00Z', vac_banned: false });
    expect(screen.getByText('Чисто')).toBeInTheDocument();
  });

  it('renders time in game and both visit dates', () => {
    renderSummary();
    expect(screen.getByText('Времени в игре').closest('div')).toHaveTextContent(/2/);
    expect(screen.getByText('Первый заход')).toBeInTheDocument();
    expect(screen.getByText('Последний визит')).toBeInTheDocument();
  });
});
