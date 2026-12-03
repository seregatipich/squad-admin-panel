// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlayerActions } from './player-card-actions';
import { SELF_ACTION_HINT } from './quick-abilities';
import type { RosterPlayer } from './roster-format';

const PLAYER: RosterPlayer = {
  player_id: '1001',
  rcon_id: 1,
  eos_id: 'eos-1',
  steam_id64: '76561198000000001',
  name: 'Leader',
  team_id: 1,
  squad_id: 2,
  is_leader: false,
  role: null,
  first_seen_at: null,
};

afterEach(cleanup);

function renderActions(player: RosterPlayer, onQuickAction = vi.fn()) {
  render(
    <PlayerActions
      player={player}
      serverId="srv-1"
      abilities={{ warn: true, kick: true, ban: true }}
      canChat
      canBanNick
      canSquadActions={false}
      showUnban={false}
      onSquadAction={undefined}
      onQuickAction={onQuickAction}
      onMessage={() => {}}
      onUnban={() => {}}
    />,
  );
  return onQuickAction;
}

const names = ['Предупредить', 'Кикнуть', 'Забанить', 'Забанить по нику'] as const;

describe('PlayerActions on the operator’s own card', () => {
  it('disables warn, kick, ban and nick ban with the hint, but keeps the message', () => {
    const onQuick = renderActions({ ...PLAYER, is_self: true });
    for (const name of names) {
      const button = screen.getByRole('button', { name });
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(button.getAttribute('title')).toBe(SELF_ACTION_HINT);
      fireEvent.click(button);
    }
    expect(onQuick).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Сообщение' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('keeps every action enabled on another player', () => {
    const onQuick = renderActions(PLAYER);
    for (const name of names) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Кикнуть' }));
    expect(onQuick).toHaveBeenCalledWith(expect.objectContaining({ action: 'kick' }));
  });
});
