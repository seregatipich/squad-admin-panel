// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerLive } from '@/lib/server-model';
import { ServerCards } from './ServerCards';
import type { ServerRow } from './types';

const LIVE: ServerLive = {
  layer: 'Narva_RAAS_v1',
  next_layer: null,
  players: 10,
  max_players: 80,
  public_queue: 0,
  reserved_queue: 0,
  play_time_s: 120,
  stale: false,
  teams: [],
};

function server(n: number, overrides: Partial<ServerRow> = {}): ServerRow {
  return {
    id: `s${n}`,
    display_name: `Сервер ${n}`,
    status: 'running',
    observed_state: 'running',
    desired_state: 'running',
    slot: n,
    ports: { game: 7787 + n, query: 27165 + n, beacon: 15000 + n, rcon: 21114 + n },
    build_id: null,
    memory_max_mb: 8192,
    seed_live_at: 60,
    live: null,
    ...overrides,
  };
}

function listClass(count: number): string {
  cleanup();
  render(
    <ServerCards
      servers={Array.from({ length: count }, (_, i) => server(i + 1))}
      loading={false}
      error={null}
      onRefresh={() => {}}
    />,
  );
  const list =
    screen.queryByRole('list', { name: 'Активные серверы' }) ??
    screen.getByRole('list', { name: 'Серверы' });
  return list.className;
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('ServerCards layout', () => {
  it('uses map tiles for four servers or fewer', () => {
    expect(listClass(4)).toContain('sm:grid-cols-2');
    expect(listClass(1)).not.toContain('sm:grid-cols-2');
  });

  it('switches to rows once there are more than four servers', () => {
    const className = listClass(5);
    expect(className).toContain('divide-y');
    expect(className).not.toContain('grid-cols-2');
  });

  it('lets the operator pin list view even with a small fleet', () => {
    localStorage.setItem('sq-dashboard:server-cards-layout', 'list');
    const className = listClass(2);
    expect(className).toContain('divide-y');
    expect(className).not.toContain('grid-cols-2');
  });

  it('lets the operator pin tiles even with a large fleet', () => {
    localStorage.setItem('sq-dashboard:server-cards-layout', 'tiles');
    const className = listClass(6);
    expect(className).toContain('sm:grid-cols-2');
  });

  it('shows compact stopped tiles beside a single running server', () => {
    render(
      <ServerCards
        servers={[server(1, { status: 'running', live: LIVE }), server(2, { status: 'stopped' })]}
        loading={false}
        error={null}
        onRefresh={() => {}}
      />,
    );

    expect(screen.getByTestId('server-tiles-prioritized')).toBeInTheDocument();
    expect(screen.getByLabelText('Активные серверы')).toBeInTheDocument();
    expect(screen.getByLabelText('Остановленные серверы')).toBeInTheDocument();
    expect(screen.getByText('Сервер 1')).toBeInTheDocument();
    expect(screen.getByText('Сервер 2')).toBeInTheDocument();
  });

  it('uses equal tiles when every server is stopped', () => {
    render(
      <ServerCards
        servers={[server(1, { status: 'stopped' }), server(2, { status: 'stopped' })]}
        loading={false}
        error={null}
        onRefresh={() => {}}
      />,
    );

    expect(screen.queryByTestId('server-tiles-prioritized')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Серверы' })).toBeInTheDocument();
  });

  it('keeps tile notes on two fixed rows so sparse and rich cards align', () => {
    render(
      <ServerCards
        servers={[
          server(1, {
            live: {
              ...LIVE,
              layer: 'TestMap_RAAS_v1',
              players: 32,
              max_players: 60,
              public_queue: 2,
              teams: [
                { team_id: 1, faction: 'United States Army' },
                { team_id: 2, faction: 'Russian Ground Forces' },
              ],
            },
          }),
          server(2),
        ]}
        loading={false}
        error={null}
        onRefresh={() => {}}
      />,
    );

    const notes = screen.getAllByTestId('server-notes');
    expect(notes).toHaveLength(2);
    for (const block of notes) {
      expect(block.className).toContain('min-h-[2.125rem]');
      expect(within(block).getByTestId('server-notes-factions')).toBeInTheDocument();
      expect(within(block).getByTestId('server-notes-tags')).toBeInTheDocument();
    }
    expect(screen.getByText(/United States Army VS Russian Ground Forces/)).toBeInTheDocument();
    expect(screen.getByText('Сид: 32/60 (53%)')).toBeInTheDocument();
    expect(screen.getByText('очередь 2')).toBeInTheDocument();
  });

  it('persists the choice when the toggle is used', () => {
    render(
      <ServerCards
        servers={[server(1), server(2)]}
        loading={false}
        error={null}
        onRefresh={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Список' }));
    expect(localStorage.getItem('sq-dashboard:server-cards-layout')).toBe('list');
    expect(screen.getByRole('list', { name: 'Серверы' }).className).toContain('divide-y');
  });
});
