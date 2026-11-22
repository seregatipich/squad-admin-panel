// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlashToasts } from '@/components/ui/FlashToasts';
import { PlayerIdentityCell } from './PlayerIdentityCell';

afterEach(cleanup);

describe('PlayerIdentityCell', () => {
  it('links the nickname and shows the id as a second line', () => {
    render(
      <PlayerIdentityCell name="[VDV] Волк" href="/all-players/p1" playerId="76561198000010001" />,
    );
    expect(screen.getByRole('link', { name: '[VDV] Волк' })).toHaveAttribute(
      'href',
      '/all-players/p1',
    );
    expect(screen.getByText('76561198000010001')).toHaveAttribute('data-slot', 'player-id');
  });

  it('copies the id and confirms it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(
      <>
        <PlayerIdentityCell name="Волк" playerId="76561198000010001" />
        <FlashToasts />
      </>,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Скопировать 76561198000010001' }));
    });
    expect(writeText).toHaveBeenCalledWith('76561198000010001');
    expect(screen.getByRole('button', { name: 'Скопировано' })).toBeInTheDocument();
    // Подтверждение ещё и тостом (§4b.7), а не только сменой иконки.
    expect(document.querySelector('[data-slot="flash-toast"]')).toHaveTextContent('Скопировано');
  });

  it('copies by tapping the id line itself: one 40px target on touch, the line height unchanged', () => {
    render(<PlayerIdentityCell name="Волк" playerId="76561198000010001" />);
    const button = screen.getByRole('button', { name: 'Скопировать 76561198000010001' });
    expect(button).toContainElement(screen.getByText('76561198000010001'));
    expect(button).toHaveClass('pointer-coarse:min-h-10', 'pointer-coarse:-my-3');
  });

  it('shows the EOS ID in the tooltip of the SteamID line when the screen already has it', () => {
    render(
      <PlayerIdentityCell
        name="Волк"
        playerId="76561198000010001"
        eosId="0002aaaabbbbccccddddeeeeffff0001"
      />,
    );
    expect(
      screen.getByRole('button', { name: 'Скопировать 76561198000010001' }).getAttribute('title'),
    ).toContain('EOS ID: 0002aaaabbbbccccddddeeeeffff0001');
  });

  it('cuts a long EOS id in the middle but copies it whole', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<PlayerIdentityCell name="Волк" playerId="0002aaaabbbbccccddddeeeeffff0001" />);
    expect(screen.getByText('0002a…0001')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Скопировать 0002aaaabbbbccccddddeeeeffff0001' }),
      );
    });
    expect(writeText).toHaveBeenCalledWith('0002aaaabbbbccccddddeeeeffff0001');
  });

  it('has no id line and no copy button without an id', () => {
    render(<PlayerIdentityCell name="Волк" playerId={null} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
