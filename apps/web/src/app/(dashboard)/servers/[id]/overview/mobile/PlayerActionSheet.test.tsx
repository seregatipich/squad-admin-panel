// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);

import type { RosterRowsProps } from '../../RosterTeams';
import type { RosterPlayer } from '../../roster-format';
import { PlayerActionSheet } from './PlayerActionSheet';

const player: RosterPlayer = {
  player_id: 'p1',
  rcon_id: 1,
  eos_id: 'eos-1',
  steam_id64: '76561198000000099',
  name: 'Алексей Волк',
  team_id: 1,
  squad_id: 2,
  is_leader: true,
  role: 'SL',
  first_seen_at: '2026-11-07T10:00:00.000Z',
};

function rowProps(overrides: Partial<RosterRowsProps> = {}): RosterRowsProps {
  return {
    serverId: 'srv',
    canChat: false,
    canSquadActions: true,
    onSquadAction: vi.fn(),
    canBulk: false,
    abilities: { warn: true, kick: true, ban: false },
    selected: new Set(),
    onToggleSelected: vi.fn(),
    onSelectGroup: vi.fn(),
    onMessageSquad: vi.fn(),
    onQuickAction: vi.fn(),
    onOpenPlayer: vi.fn(),
    marksByPlayer: new Map(),
    ...overrides,
  };
}

describe('PlayerActionSheet', () => {
  it('показывает только доступные действия и передаёт предупреждение', async () => {
    const props = rowProps();
    const onClose = vi.fn();
    render(
      <PlayerActionSheet player={player} rowProps={props} onClose={onClose} onOpenCard={vi.fn()} />,
    );

    expect(screen.getByText('Алексей Волк')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Забанить' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Предупредить' }));
    expect(props.onQuickAction).toHaveBeenCalledWith({
      action: 'warn',
      target: { playerId: 'p1', name: 'Алексей Волк' },
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('копирует Steam ID', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(
      <PlayerActionSheet
        player={player}
        rowProps={rowProps({
          canSquadActions: false,
          abilities: { warn: false, kick: false, ban: false },
        })}
        onClose={vi.fn()}
        onOpenCard={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Скопировать Steam ID' }));
    expect(writeText).toHaveBeenCalledWith('76561198000000099');
  });
});
