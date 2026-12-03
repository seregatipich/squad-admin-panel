// @vitest-environment happy-dom
import type { AssignmentView } from '@squad/api-client';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Me } from '@/lib/session-model';
import { MeProfile } from './MeProfile';

afterEach(cleanup);

const BASE: Me = {
  player_id: '42',
  steam_id64: '76561198000000042',
  canonical_name: 'Сергей Кровлин',
  avatar_url: null,
  permissions: [],
  squad_permissions: [],
  kind: 'session',
  session: {
    id: '0193f1a2-0000-7000-8000-000000000001',
    login_at: '2026-12-03T06:00:00Z',
    dangerous_until: '2026-12-03T06:15:00Z',
  },
  roles: [],
};

const VIP: AssignmentView = {
  id: 7,
  player_id: 42,
  steam_id: null,
  eos_id: null,
  player_name: null,
  role_id: 9,
  role_name: 'QueuePriority',
  role_kind: 'special',
  rank: null,
  server_id: null,
  expires_at: null,
  active: true,
  granted_by_player_id: null,
  granted_by_service_account_id: null,
  comment: null,
  created_at: '2026-12-01T00:00:00Z',
};

describe('MeProfile', () => {
  it('shows the profile with initials, SteamID and the session', () => {
    render(<MeProfile me={BASE} />);
    expect(screen.getByRole('heading', { name: 'Сергей Кровлин' })).toBeInTheDocument();
    expect(screen.getByText('СК')).toBeInTheDocument();
    expect(screen.getAllByText('76561198000000042').length).toBeGreaterThan(0);
    expect(screen.getByText('Вход выполнен')).toBeInTheDocument();
  });

  it('without permissions or roles offers the first-run setup, never an error', () => {
    render(<MeProfile me={BASE} />);
    expect(screen.getByText('Панель ещё не настроена?')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Назначить владельца' })).toHaveAttribute(
      'href',
      '/setup',
    );
    expect(screen.getByText('Ролей нет')).toBeInTheDocument();
    expect(screen.queryByText(/Не удалось/)).toBeNull();
  });

  it('lists roles in force and hides the setup hint once there is access', () => {
    render(<MeProfile me={{ ...BASE, permissions: ['servers:read'], roles: [VIP] }} />);
    expect(screen.getByText('QueuePriority')).toBeInTheDocument();
    expect(screen.getByText('Особая роль')).toBeInTheDocument();
    expect(screen.getByText('Все серверы · бессрочно')).toBeInTheDocument();
    expect(screen.queryByText('Панель ещё не настроена?')).toBeNull();
  });
});
