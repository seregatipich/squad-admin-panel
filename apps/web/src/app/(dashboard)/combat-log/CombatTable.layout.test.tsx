// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CombatTable } from './CombatTable';
import type { CombatApiRow } from './helpers';

const ROWS: CombatApiRow[] = [
  {
    id: 1,
    eventType: 'death',
    serverId: 'srv-1',
    matchId: null,
    weapon: 'M4A1',
    damage: '100',
    attackerKit: null,
    isTeamkill: false,
    occurredAt: '2026-07-23T10:00:00.000Z',
    attacker: { player_id: 'p1', current_name: 'Атакующий' },
    victim: { player_id: 'p2', current_name: 'Жертва' },
  },
];

/** A viewport that matches `(min-width: 768px)` or not; `change` listeners fire on `setWide`. */
function stubViewport(wide: boolean) {
  let matches = wide;
  const listeners = new Set<() => void>();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      get matches() {
        return matches;
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    })),
  );
  return {
    setWide(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

function renderTable() {
  return render(
    <CombatTable
      rows={ROWS}
      loading={false}
      failed={false}
      filtersApplied={false}
      onReset={() => {}}
      showServer={false}
      serverNames={new Map()}
      damageVisible={true}
      damageSort="desc"
      onToggleDamageSort={() => {}}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('CombatTable layout', () => {
  it('renders the table, and only the table, on a wide viewport', () => {
    stubViewport(true);
    renderTable();

    expect(screen.getByRole('table', { name: 'Боевые события' })).toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getAllByText('Атакующий')).toHaveLength(1);
  });

  it('renders the card list, and only the list, on a narrow viewport', () => {
    stubViewport(false);
    renderTable();

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('list')).toBeInTheDocument();
    expect(screen.getAllByText('Атакующий')).toHaveLength(1);
  });

  it('switches layout when the viewport crosses the breakpoint', () => {
    const viewport = stubViewport(true);
    renderTable();
    expect(screen.getByRole('table')).toBeInTheDocument();

    act(() => viewport.setWide(false));

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('list')).toBeInTheDocument();
  });
});
