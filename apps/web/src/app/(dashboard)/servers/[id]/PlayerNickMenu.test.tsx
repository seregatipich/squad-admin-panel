// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlayerNickMenu } from './PlayerNickMenu';
import type { RosterPlayer } from './roster-format';

const PLAYER: RosterPlayer = {
  player_id: 'p-1',
  rcon_id: 3,
  eos_id: '0002abcdef0123456789abcdef012345',
  steam_id64: '76561198000000001',
  name: 'Leader',
  team_id: 1,
  squad_id: 2,
  is_leader: true,
  role: 'USA_SL_01',
  first_seen_at: null,
};

function renderMenu(player: RosterPlayer = PLAYER) {
  const onOpenPlayer = vi.fn();
  const onPrefetch = vi.fn();
  render(<PlayerNickMenu player={player} onOpenPlayer={onOpenPlayer} onPrefetch={onPrefetch} />);
  return { onOpenPlayer, onPrefetch };
}

const nick = () => screen.getByRole('button', { name: 'Leader' });

afterEach(cleanup);

describe('PlayerNickMenu', () => {
  it('opens the card on click and never shows a menu', async () => {
    const user = userEvent.setup();
    const { onOpenPlayer } = renderMenu();

    expect(nick()).not.toHaveAttribute('aria-haspopup');
    await user.click(nick());
    expect(onOpenPlayer).toHaveBeenCalledWith(PLAYER);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('does not open a menu on context menu', () => {
    renderMenu();
    nick().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('prefetches the card on hover and focus', async () => {
    const user = userEvent.setup();
    const { onPrefetch } = renderMenu();

    await user.hover(nick());
    expect(onPrefetch).toHaveBeenCalled();
    onPrefetch.mockClear();
    nick().focus();
    expect(onPrefetch).toHaveBeenCalled();
  });
});
