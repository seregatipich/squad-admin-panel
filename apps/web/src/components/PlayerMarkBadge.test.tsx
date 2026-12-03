// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PlayerMarkBadge } from './PlayerMarkBadge';

afterEach(cleanup);

describe('PlayerMarkBadge', () => {
  it('shows the type title with an icon and the comment as the hint', () => {
    const { container } = render(
      <PlayerMarkBadge code="aimbot" title="Aimbot" hint="стреляет сквозь дым" />,
    );
    expect(screen.getByText('Aimbot')).toBeInTheDocument();
    expect(screen.getByTitle('стреляет сквозь дым')).toBeInTheDocument();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('renders an unknown type as its code instead of crashing', () => {
    const { container } = render(<PlayerMarkBadge code="future_cheat" />);
    expect(screen.getByText('future_cheat')).toBeInTheDocument();
    expect(screen.getByTitle('future_cheat')).toBeInTheDocument();
    expect(container.querySelector('svg')).not.toBeNull();
  });
});
