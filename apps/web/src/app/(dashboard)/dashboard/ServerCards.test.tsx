// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ServerCards } from './ServerCards';
import type { ServerRow } from './types';

function server(n: number, overrides: Partial<ServerRow> = {}): ServerRow {
  return {
    id: `s${n}`,
    display_name: `Сервер ${n}`,
    slug: `s${n}`,
    status: 'running',
    player_count: n,
    rcon_state: 'connected',
    last_poll_at: null,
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
        servers={[
          server(1, { status: 'running', a2s_status: { players: 10, max_players: 80 } }),
          server(2, { status: 'stopped' }),
        ]}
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
            runtime: 'external',
            team_factions: [
              { team_id: 1, faction: 'United States Army' },
              { team_id: 2, faction: 'Russian Ground Forces' },
            ],
            seeding: {
              state: 'seeding',
              current_players: 32,
              live_at: 60,
              progress_pct: 53,
              started_at: null,
            },
            a2s_status: { players: 32, max_players: 60, map: 'TestMap' },
          }),
          server(2, { runtime: 'external' }),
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
    expect(screen.getAllByText('внешний')).toHaveLength(2);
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
