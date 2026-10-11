// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MinimalDock } from './minimal-dock';

afterEach(cleanup);

describe('MinimalDock', () => {
  it('renders nothing without items', () => {
    const { container } = render(<MinimalDock items={[]} ariaLabel="Быстрые переходы" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders links and buttons by their accessible names inside a named landmark', () => {
    const onClick = vi.fn();
    render(
      <MinimalDock
        ariaLabel="Быстрые переходы"
        items={[
          { id: 'servers', label: 'Серверы', href: '/servers', icon: <span /> },
          { id: 'search', label: 'Поиск', onClick, icon: <span /> },
        ]}
      />,
    );

    expect(screen.getByRole('navigation', { name: 'Быстрые переходы' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Серверы' })).toHaveAttribute('href', '/servers');
    fireEvent.click(screen.getByRole('button', { name: 'Поиск' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('reveals a tile caption on keyboard focus and hides it on blur', () => {
    render(
      <MinimalDock
        ariaLabel="Быстрые переходы"
        items={[{ id: 'servers', label: 'Серверы', href: '/servers', icon: <span /> }]}
      />,
    );

    const link = screen.getByRole('link', { name: 'Серверы' });
    const caption = screen.getByText('Серверы', { selector: 'span[aria-hidden="true"]' });
    expect(caption).toHaveClass('opacity-0');
    fireEvent.focus(link);
    expect(caption).toHaveClass('opacity-100');
    fireEvent.blur(link);
    expect(caption).toHaveClass('opacity-0');
  });

  it('marks the active tile as the current page', () => {
    render(
      <MinimalDock
        ariaLabel="Быстрые переходы"
        items={[
          { id: 'a', label: 'Дашборд', href: '/dashboard', icon: <span />, active: true },
          { id: 'b', label: 'Серверы', href: '/servers', icon: <span /> },
        ]}
      />,
    );

    expect(screen.getByRole('link', { name: 'Дашборд' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Серверы' })).not.toHaveAttribute('aria-current');
  });
});
