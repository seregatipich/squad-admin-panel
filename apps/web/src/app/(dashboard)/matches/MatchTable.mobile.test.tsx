// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultFilters, type MatchListItem } from './helpers';
import { MatchTable } from './MatchTable';

const MATCH: MatchListItem = {
  id: 'm-1',
  server_id: 'srv-1',
  server_name: 'Alpha',
  server_slug: 'alpha',
  layer: 'Gorodok_RAAS_v1',
  map: 'Gorodok',
  game_mode: 'RAAS',
  team1_faction: 'Canadian Armed Forces',
  team2_faction: 'Russian Ground Forces',
  team1_tickets: 120,
  team2_tickets: 0,
  winner: 'team1',
  is_seed: false,
  started_at: '2026-09-15T09:00:00.000Z',
  ended_at: '2026-09-15T09:40:00.000Z',
  duration_seconds: 2400,
  end_reason: null,
};

function renderTable() {
  return render(
    <MatchTable
      items={[MATCH]}
      loading={false}
      failed={false}
      filters={defaultFilters()}
      filtersApplied={false}
      logSourceServers={[]}
      now={new Date('2026-10-01T00:00:00.000Z')}
      onSort={() => {}}
      onOpen={() => {}}
      listHref="/matches"
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MatchTable on a phone (§2.D, W6)', () => {
  it('shows matches as cards with the map, both teams and a link to the match', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })),
    );
    renderTable();
    expect(screen.queryByRole('table', { name: 'Матчи' })).toBeNull();
    const list = screen.getByRole('list', { name: 'Матчи' });
    const link = within(list).getByRole('link', { name: 'Gorodok_RAAS_v1' });
    expect(link.getAttribute('href')).toContain('/matches/m-1');
    expect(within(list).getByText('Canadian Armed Forces')).toBeInTheDocument();
    expect(within(list).getByText('Russian Ground Forces')).toBeInTheDocument();
  });

  it('keeps every column in one table on a wide screen: start and end share a column, so do the teams', () => {
    renderTable();
    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent?.trim());
    expect(headers).toHaveLength(6);
    expect(headers).toContain('Команды');
  });
});
