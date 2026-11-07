// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BottomSheet } from './BottomSheet';

afterEach(cleanup);

describe('BottomSheet', () => {
  it('показывает заголовок и содержимое и закрывается кнопкой', async () => {
    const onOpenChange = vi.fn();
    render(
      <BottomSheet open onOpenChange={onOpenChange} title="Действия" description="Игрок на сервере">
        <p>Предупредить</p>
      </BottomSheet>,
    );

    expect(screen.getByText('Действия')).toBeInTheDocument();
    expect(screen.getByText('Игрок на сервере')).toBeInTheDocument();
    expect(screen.getByText('Предупредить')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('не показывает содержимое, пока лист закрыт', () => {
    render(
      <BottomSheet open={false} onOpenChange={() => undefined} title="Скрыто">
        <p>не видно</p>
      </BottomSheet>,
    );
    expect(screen.queryByText('не видно')).not.toBeInTheDocument();
  });
});
