// @vitest-environment happy-dom
import type { LogSourceState } from '@squad/shared-types';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogSourceServer } from '@/components/LogSourceNotice';
import {
  defaultFilters,
  hasNonServerFilters,
  type MatchFilters,
  type MatchListItem,
} from './helpers';
import { MatchTable } from './MatchTable';

vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({
    me: { permissions: ['server:edit_settings'] },
    loading: false,
    refresh: async () => {},
  }),
}));

const STATES: LogSourceState[] = [
  'not_configured',
  'disabled',
  'no_report',
  'connecting',
  'error',
  'stale',
];

function serverIn(state: LogSourceState): LogSourceServer {
  return {
    id: 'srv-1',
    name: 'Alpha',
    logSource: { state, last_line_at: '2026-09-15T10:00:00.000Z', error: 'Permission denied' },
  };
}

function match(overrides: Partial<MatchListItem> = {}): MatchListItem {
  return {
    id: 'm-1',
    server_id: 'srv-1',
    server_name: 'Alpha',
    server_slug: 'alpha',
    layer: 'Gorodok_RAAS_v1',
    map: 'Gorodok',
    game_mode: 'RAAS',
    team1_faction: null,
    team2_faction: null,
    team1_tickets: null,
    team2_tickets: null,
    winner: null,
    is_seed: false,
    started_at: '2026-09-15T09:00:00.000Z',
    ended_at: '2026-09-15T09:40:00.000Z',
    duration_seconds: 2400,
    end_reason: null,
    ...overrides,
  };
}

function renderTable(
  items: MatchListItem[],
  servers: LogSourceServer[],
  filters: Partial<MatchFilters> = {},
) {
  const merged = { ...defaultFilters(), ...filters };
  return render(
    <MatchTable
      items={items}
      loading={false}
      failed={false}
      filters={merged}
      filtersApplied={hasNonServerFilters(merged) || merged.servers.length > 0}
      logSourceServers={servers}
      now={new Date('2026-10-01T00:00:00.000Z')}
      onSort={() => {}}
      onOpen={() => {}}
      listHref="/matches"
    />,
  );
}

afterEach(cleanup);

describe('MatchTable — log source notice', () => {
  it.each(STATES)('replaces «Запустите сервер и сыграйте раунд.» in the %s state', (state) => {
    renderTable([], [serverIn(state)]);

    expect(screen.queryByText(/Запустите сервер и сыграйте раунд/)).toBeNull();
    expect(screen.getByText(/Alpha|worker-log-ingest/)).toBeInTheDocument();
  });

  it('keeps the existing text for a connected source', () => {
    renderTable([], [serverIn('connected')]);

    expect(screen.getByText(/Запустите сервер и сыграйте раунд/)).toBeInTheDocument();
  });

  it('dates the frozen-data banner by the newest closed match, never by an open one', () => {
    renderTable(
      [
        match({ id: 'open', started_at: '2026-09-30T09:00:00.000Z', ended_at: null }),
        match({ id: 'closed' }),
      ],
      [serverIn('disabled')],
    );

    expect(screen.getByText('Данные не обновляются')).toBeInTheDocument();
    expect(screen.getByText(/Последние данные: 15\.09\.2026/)).toBeInTheDocument();
  });

  it('shows no banner while the source is connected', () => {
    renderTable([match()], [serverIn('connected')]);

    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Regression: a list filtered to one broken external server showed only «Нет совпадений.».
  it.each(STATES)('keeps the %s notice when only the server filter is set', (state) => {
    renderTable([], [serverIn(state)], { servers: ['srv-1'] });

    expect(screen.queryByText('Нет совпадений.')).toBeNull();
    expect(screen.getByText(/Alpha|worker-log-ingest/)).toBeInTheDocument();
  });

  it.each([{ layer: 'Gorodok' }, { playerId: 'p-1' }, { preset: 'week' as const }])(
    'shows «Нет совпадений.» when %j is set next to the server filter',
    (extra) => {
      renderTable([], [serverIn('error')], { servers: ['srv-1'], ...extra });

      expect(screen.getByText('Нет совпадений.')).toBeInTheDocument();
      expect(screen.queryByText(/Permission denied/)).toBeNull();
    },
  );
});
