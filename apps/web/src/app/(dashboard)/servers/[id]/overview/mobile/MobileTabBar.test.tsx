// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(cleanup);

import { MobileTabBar } from './MobileTabBar';

describe('MobileTabBar', () => {
  it('прячет логи и чат, когда их нет, и показывает счётчики', async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <MobileTabBar
        tab="players"
        onChange={onChange}
        playerCount={12}
        unread={3}
        showChat={false}
        showLogs={false}
      />,
    );
    expect(screen.queryByRole('button', { name: /Логи/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Чат/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Игроки/ })).toHaveTextContent('12');

    rerender(
      <MobileTabBar
        tab="players"
        onChange={onChange}
        playerCount={12}
        unread={3}
        showChat
        showLogs
      />,
    );
    expect(screen.getByRole('button', { name: /Чат/ })).toHaveTextContent('3');
    await userEvent.click(screen.getByRole('button', { name: /Карта/ }));
    expect(onChange).toHaveBeenCalledWith('map');
  });
});
