// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { quickAbilities } from './QuickModerationDialog';
import type { RosterPlayer } from './roster-format';
import { PlayerRosterActionsMenu } from './roster-player-actions';

afterEach(cleanup);

const PLAYER: RosterPlayer = {
  player_id: 'p-1',
  rcon_id: 0,
  eos_id: 'eos-1',
  steam_id64: '76561198000000001',
  name: 'Alpha',
  team_id: 1,
  squad_id: 1,
  is_leader: false,
  role: null,
  first_seen_at: null,
};

function Harness({
  onQuickAction,
  self = false,
}: {
  onQuickAction: (request: import('./QuickModerationDialog').QuickRequest) => void;
  self?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <PlayerRosterActionsMenu
      player={self ? { ...PLAYER, is_self: true } : PLAYER}
      serverId="srv-1"
      serverName={undefined}
      canChat={false}
      abilities={quickAbilities(['mod:warn', 'mod:kick'])}
      onQuickAction={onQuickAction}
      open={open}
      onOpenChange={setOpen}
    />
  );
}

describe('PlayerRosterActionsMenu', () => {
  it('lists moderation actions in the overflow menu', () => {
    const onQuick = vi.fn();
    render(<Harness onQuickAction={onQuick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Действия: Alpha' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Кикнуть' }));
    expect(onQuick).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'kick', target: { playerId: 'p-1', name: 'Alpha' } }),
    );
  });

  it('disables kick and warn on the operator own row with a hint', () => {
    const onQuick = vi.fn();
    render(<Harness onQuickAction={onQuick} self />);
    fireEvent.click(screen.getByRole('button', { name: 'Действия: Alpha' }));
    for (const name of [/Кикнуть/, /Предупредить/]) {
      const item = screen.getByRole('menuitem', { name });
      expect(item).toBeDisabled();
      expect(item).toHaveTextContent('Нельзя применить к себе');
      fireEvent.click(item);
    }
    expect(onQuick).not.toHaveBeenCalled();
  });
});
