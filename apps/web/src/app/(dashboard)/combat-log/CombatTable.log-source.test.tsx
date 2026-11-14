// @vitest-environment happy-dom
import type { LogSourceState } from '@squad/shared-types';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogSourceServer } from '@/components/LogSourceNotice';
import { CombatTable } from './CombatTable';
import type { CombatApiRow } from './helpers';

vi.mock('@/lib/me-context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/me-context')>()),
  useMe: () => ({
    me: { permissions: ['server:edit_settings'] },
    loading: false,
    refresh: async () => {},
  }),
}));

const ROW: CombatApiRow = {
  id: 1,
  eventType: 'death',
  serverId: 'srv-1',
  matchId: null,
  weapon: 'BP_AK74',
  damage: null,
  attackerKit: null,
  victimKit: null,
  isTeamkill: false,
  occurredAt: '2026-09-15T10:00:00.000Z',
  attacker: { player_id: 'p1', current_name: 'Атакующий' },
  victim: { player_id: 'p2', current_name: 'Жертва' },
};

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

function renderTable(
  rows: CombatApiRow[],
  servers: LogSourceServer[],
  filters: { filtersApplied?: boolean; nonServerFiltersApplied?: boolean } = {},
) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} })),
  );
  return render(
    <CombatTable
      rows={rows}
      loading={false}
      failed={false}
      filtersApplied={filters.filtersApplied ?? false}
      nonServerFiltersApplied={filters.nonServerFiltersApplied ?? false}
      onReset={() => {}}
      showServer={false}
      serverNames={new Map()}
      logSourceServers={servers}
      damageVisible={false}
      damageSort="desc"
      onToggleDamageSort={() => {}}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CombatTable — log source notice', () => {
  it.each(STATES)('replaces the generic empty text in the %s state', (state) => {
    renderTable([], [serverIn(state)]);

    expect(screen.queryByText('Панель ещё не записала ни одного боевого события.')).toBeNull();
    expect(screen.getByText(/Alpha|worker-log-ingest/)).toBeInTheDocument();
  });

  it('keeps the generic empty text for a connected source and for a container server', () => {
    const { rerender } = renderTable([], [serverIn('connected')]);
    expect(
      screen.getByText('Панель ещё не записала ни одного боевого события.'),
    ).toBeInTheDocument();

    rerender(
      <CombatTable
        rows={[]}
        loading={false}
        failed={false}
        filtersApplied={false}
        nonServerFiltersApplied={false}
        onReset={() => {}}
        showServer={false}
        serverNames={new Map()}
        logSourceServers={[]}
        damageVisible={false}
        damageSort="desc"
        onToggleDamageSort={() => {}}
      />,
    );
    expect(
      screen.getByText('Панель ещё не записала ни одного боевого события.'),
    ).toBeInTheDocument();
  });

  it('warns above a non-empty table that the data stopped, dated by the shown rows', () => {
    renderTable([ROW], [serverIn('not_configured')]);

    expect(screen.getByText('Данные не обновляются')).toBeInTheDocument();
    expect(screen.getByText(/Последние данные: 15\.09\.2026/)).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Боевые события' })).toBeInTheDocument();
  });

  it('shows no banner above a non-empty table while the source is connected', () => {
    renderTable([ROW], [serverIn('connected')]);

    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Regression: a view filtered to one broken external server showed only «Нет совпадений.».
  it.each(STATES)('keeps the %s notice when only the server filter is set', (state) => {
    renderTable([], [serverIn(state)], { filtersApplied: true, nonServerFiltersApplied: false });

    expect(screen.queryByText('Нет совпадений.')).toBeNull();
    expect(screen.getByText(/Alpha|worker-log-ingest/)).toBeInTheDocument();
  });

  it('shows «Нет совпадений.» when another filter is set next to the server filter', () => {
    renderTable([], [serverIn('error')], { filtersApplied: true, nonServerFiltersApplied: true });

    expect(screen.getByText('Нет совпадений.')).toBeInTheDocument();
    expect(screen.queryByText(/Permission denied/)).toBeNull();
  });
});
