// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PlayerRef } from './PlayerRef';

afterEach(cleanup);

/** Props go through an object: Biome flags a literal `id` attribute on a JSX element. */
function renderRef(props: Parameters<typeof PlayerRef>[0]) {
  return render(<PlayerRef {...props} />);
}

describe('PlayerRef', () => {
  it('links a known player to the profile under the display name', () => {
    renderRef({ id: '12345678-aaaa', name: 'Рэмбо' });

    expect(screen.getByRole('link', { name: 'Рэмбо' })).toHaveAttribute(
      'href',
      '/all-players/12345678-aaaa',
    );
  });

  it('shows a short id when the player has no name', () => {
    renderRef({ id: '12345678-aaaa-bbbb', name: null });

    expect(screen.getByRole('link')).toHaveTextContent('12345678…');
  });

  it('shows the raw value, not a link, for a player the panel has no record of', () => {
    renderRef({ id: null, name: null, fallbackRaw: '76561198000000001' });

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('76561198000000001')).toBeInTheDocument();
  });

  it('shows a dash when there is nothing at all', () => {
    renderRef({ id: null, name: null });

    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
