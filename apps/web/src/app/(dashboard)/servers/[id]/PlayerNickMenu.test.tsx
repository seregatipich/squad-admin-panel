// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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

/**
 * Replaces `navigator.clipboard` after `userEvent.setup()`, which installs its own clipboard stub.
 * `undefined` models an insecure context where the Clipboard API does not exist.
 */
function setClipboard(writeText: ((text: string) => Promise<void>) | undefined) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: writeText ? { writeText } : undefined,
  });
  return writeText;
}

function renderMenu(player: RosterPlayer = PLAYER) {
  const onOpenPlayer = vi.fn();
  const onPrefetch = vi.fn();
  render(<PlayerNickMenu player={player} onOpenPlayer={onOpenPlayer} onPrefetch={onPrefetch} />);
  return { onOpenPlayer, onPrefetch };
}

const nick = () => screen.getByRole('button', { name: 'Leader' });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
});

describe('PlayerNickMenu with a clipboard', () => {
  it('turns the nickname into a menu button and opens nothing until it is used', () => {
    setClipboard(vi.fn().mockResolvedValue(undefined));
    const { onOpenPlayer } = renderMenu();
    expect(nick()).toHaveAttribute('aria-haspopup', 'menu');
    expect(nick()).toHaveAttribute('aria-expanded', 'false');
    expect(onOpenPlayer).not.toHaveBeenCalled();
  });

  it('keyboard walkthrough: Enter opens, arrows and Home/End move, Escape closes and returns focus', async () => {
    const user = userEvent.setup();
    setClipboard(vi.fn().mockResolvedValue(undefined));
    renderMenu();

    nick().focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Скопировать EOS ID' })).toHaveFocus();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Скопировать Steam ID' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Открыть карточку' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Скопировать EOS ID' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('menuitem', { name: 'Открыть карточку' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: 'Скопировать EOS ID' })).toHaveFocus();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(nick()).toHaveFocus();
  });

  it('copies the EOS ID with Enter on the item, announces it and returns focus to the nickname', async () => {
    const user = userEvent.setup();
    const writeText = setClipboard(vi.fn().mockResolvedValue(undefined));
    renderMenu();

    nick().focus();
    await user.keyboard('{Enter}{Enter}');

    expect(writeText).toHaveBeenCalledWith(PLAYER.eos_id);
    expect(await screen.findByRole('status')).toHaveTextContent('EOS ID скопирован');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(nick()).toHaveFocus();
  });

  it('copies the Steam ID', async () => {
    const user = userEvent.setup();
    const writeText = setClipboard(vi.fn().mockResolvedValue(undefined));
    renderMenu();

    await user.click(nick());
    await user.click(screen.getByRole('menuitem', { name: 'Скопировать Steam ID' }));

    expect(writeText).toHaveBeenCalledWith(PLAYER.steam_id64);
    expect(await screen.findByRole('status')).toHaveTextContent('Steam ID скопирован');
  });

  it('omits «Скопировать Steam ID» for a player without a Steam ID', async () => {
    const user = userEvent.setup();
    setClipboard(vi.fn().mockResolvedValue(undefined));
    renderMenu({ ...PLAYER, steam_id64: null });

    await user.click(nick());
    expect(screen.queryByRole('menuitem', { name: 'Скопировать Steam ID' })).toBeNull();
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
  });

  it('opens the card from the menu', async () => {
    const user = userEvent.setup();
    setClipboard(vi.fn().mockResolvedValue(undefined));
    const { onOpenPlayer } = renderMenu();

    await user.click(nick());
    await user.click(screen.getByRole('menuitem', { name: 'Открыть карточку' }));

    expect(onOpenPlayer).toHaveBeenCalledWith(PLAYER);
  });

  it('says so when the browser refuses the copy', async () => {
    const user = userEvent.setup();
    setClipboard(vi.fn().mockRejectedValue(new DOMException('denied', 'NotAllowedError')));
    renderMenu();

    await user.click(nick());
    await user.click(screen.getByRole('menuitem', { name: 'Скопировать EOS ID' }));

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Не удалось скопировать'),
    );
  });

  it('prefetches the card on hover and focus like the plain nickname button did', async () => {
    const user = userEvent.setup();
    setClipboard(vi.fn().mockResolvedValue(undefined));
    const { onPrefetch } = renderMenu();

    await user.hover(nick());
    expect(onPrefetch).toHaveBeenCalled();
    onPrefetch.mockClear();
    nick().focus();
    expect(onPrefetch).toHaveBeenCalled();
  });
});

describe('PlayerNickMenu without a clipboard', () => {
  it('keeps the old behaviour: the nickname opens the card directly, no menu', async () => {
    const user = userEvent.setup();
    setClipboard(undefined);
    const { onOpenPlayer } = renderMenu();

    expect(nick()).not.toHaveAttribute('aria-haspopup');
    await user.click(nick());

    expect(onOpenPlayer).toHaveBeenCalledWith(PLAYER);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
