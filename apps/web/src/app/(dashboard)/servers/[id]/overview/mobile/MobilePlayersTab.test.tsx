// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);

import type { RosterRowsProps } from '../../RosterTeams';
import type { RosterPlayer, TeamColumn } from '../../roster-format';
import { MobilePlayersTab } from './MobilePlayersTab';

const wolf: RosterPlayer = {
  player_id: 'p1',
  rcon_id: 1,
  eos_id: 'eos-1',
  steam_id64: '76561198000000099',
  name: 'Алексей Волк',
  team_id: 1,
  squad_id: 1,
  is_leader: true,
  role: null,
  first_seen_at: '2026-11-07T10:00:00.000Z',
};

const teams: TeamColumn[] = [
  {
    team_id: 1,
    name: '1st Battalion',
    faction: 'United States Army',
    player_count: 1,
    squads: [
      {
        team_id: 1,
        squad_id: 1,
        name: 'Command',
        locked: false,
        is_command_squad: true,
        creator_eos_id: null,
        leader: wolf,
        players: [wolf],
      },
    ],
  },
  {
    team_id: 2,
    name: '3rd Motor',
    faction: 'Russian Ground Forces',
    player_count: 0,
    squads: [],
  },
];

const rowProps: RosterRowsProps = {
  serverId: 'srv',
  canChat: false,
  canSquadActions: false,
  onSquadAction: vi.fn(),
  canBulk: false,
  abilities: { warn: true, kick: false, ban: false },
  selected: new Set(),
  onToggleSelected: vi.fn(),
  onSelectGroup: vi.fn(),
  onMessageSquad: vi.fn(),
  onQuickAction: vi.fn(),
  onOpenPlayer: vi.fn(),
  marksByPlayer: new Map(),
};

describe('MobilePlayersTab', () => {
  it('фильтрует состав по нику и открывает лист игрока', async () => {
    render(
      <MobilePlayersTab teams={teams} unaffiliated={[]} rowProps={rowProps} onOpenCard={vi.fn()} />,
    );

    expect(screen.getByRole('button', { name: /Алексей Волк/ })).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск игрока' }), 'неттакого');
    expect(screen.getByText('Никого с таким ником нет')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Очистить поиск' }));
    await userEvent.click(screen.getByRole('button', { name: /Алексей Волк/ }));
    expect(screen.getByRole('button', { name: 'Предупредить' })).toBeInTheDocument();
  });
});
