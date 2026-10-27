// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async () => {
  const actual = await vi.importActual<typeof import('react')>('react');
  return { ...actual, use: vi.fn(() => ({ id: 'srv-1' })) };
});
vi.mock('./ServerControls', () => ({ ServerControls: () => null }));

import SettingsPage from './page';

const SETTINGS = {
  server_id: 'srv-1',
  game_port: 7787,
  query_port: 27165,
  beacon_port: 15000,
  rcon_port: 21114,
  max_players: 80,
  tickrate: 50,
  multihome: null,
  extra_args: '',
  cpu_affinity: null,
  cpu_weight: null,
  niceness: null,
  memory_high_mb: null,
  memory_max_mb: null,
  io_weight: null,
  seed_live_at: 60,
  seed_hysteresis: 5,
  chat_commands_enabled: true,
  rules_text: 'Не читерить.',
};

function stubFetch(permissions: string[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const json = (body: unknown) =>
        Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      if (url === '/api/v1/servers/srv-1' && (!init?.method || init.method === 'GET')) {
        return json({
          server: { status: 'stopped', display_name: 'Test', tags: ['eu'] },
          settings: SETTINGS,
        });
      }
      if (url === '/api/v1/me') return json({ permissions });
      if (url === '/api/v1/servers/srv-1/rnsquadjs') {
        return json({ server_id: 'srv-1', mode: 'legacy', cutover: false, status: null });
      }
      return Promise.reject(new Error(`unexpected fetch: ${url} ${init?.method ?? 'GET'}`));
    }),
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('SettingsPage without server:edit_settings (#217)', () => {
  it('shows the settings read-only and names the missing right', async () => {
    stubFetch(['server:view']);
    render(<SettingsPage params={Promise.resolve({ id: 'srv-1' })} />);

    expect(await screen.findByText(/Не хватает права server:edit_settings/)).toBeInTheDocument();
    expect(screen.getByLabelText('Максимум игроков')).toBeDisabled();
    expect(screen.getByLabelText('Игровой порт')).toBeDisabled();
    expect(screen.getByRole('switch', { name: /Включить игровые чат-команды/ })).toBeDisabled();
    expect(screen.getByDisplayValue('Не читерить.')).toBeDisabled();
    expect(screen.queryByRole('textbox', { name: 'Теги' })).not.toBeInTheDocument();
  });

  it('keeps every field editable for an operator holding server:edit_settings', async () => {
    stubFetch(['server:view', 'server:edit_settings']);
    render(<SettingsPage params={Promise.resolve({ id: 'srv-1' })} />);

    expect(await screen.findByLabelText('Максимум игроков')).toBeEnabled();
    expect(screen.getByRole('switch', { name: /Включить игровые чат-команды/ })).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'Теги' })).toBeInTheDocument();
    expect(screen.queryByText(/Не хватает права/)).not.toBeInTheDocument();
  });
});
