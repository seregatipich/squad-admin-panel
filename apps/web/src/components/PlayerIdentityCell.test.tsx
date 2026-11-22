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

  it('gives the copy button a 40px target on touch screens without growing the line', () => {
    render(<PlayerIdentityCell name="Волк" playerId="76561198000010001" />);
    const button = screen.getByRole('button', { name: 'Скопировать 76561198000010001' });
    expect(button).toHaveClass('pointer-coarse:size-10', 'pointer-coarse:-my-3');
  });

  it('has no id line and no copy button without an id', () => {
    render(<PlayerIdentityCell name="Волк" playerId={null} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
