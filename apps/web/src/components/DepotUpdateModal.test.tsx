// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DepotUpdateModal } from './DepotUpdateModal';

const STOPPED = { id: 'srv-3', display_name: 'Остановленный', status: 'stopped', player_count: 0 };

const SERVERS = [
  { id: 'srv-1', display_name: 'Первый', status: 'running', player_count: 1 },
  { id: 'srv-2', display_name: 'Второй', status: 'starting', player_count: 42 },
  STOPPED,
];

afterEach(cleanup);

describe('DepotUpdateModal', () => {
  it('keeps the dialog closed until asked to open', () => {
    render(
      <DepotUpdateModal
        open={false}
        onOpenChange={() => {}}
        servers={SERVERS}
        onStart={async () => {}}
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers only the servers that are actually running', () => {
    render(
      <DepotUpdateModal open onOpenChange={() => {}} servers={SERVERS} onStart={async () => {}} />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Обновить Squad' });
    expect(within(dialog).getByRole('checkbox', { name: 'Первый' })).toBeInTheDocument();
    expect(within(dialog).getByRole('checkbox', { name: 'Второй' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox', { name: 'Остановленный' })).toBeNull();
  });

  it('starts the update with exactly the checked servers', async () => {
    const onStart = vi.fn(async () => {});
    const onOpenChange = vi.fn();
    render(
      <DepotUpdateModal open onOpenChange={onOpenChange} servers={SERVERS} onStart={onStart} />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Второй' }));
    fireEvent.click(screen.getByRole('button', { name: 'Начать обновление' }));

    await waitFor(() => expect(onStart).toHaveBeenCalledWith(['srv-2']));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('forgets the previous selection when reopened', async () => {
    // Окно больше не размонтируется при закрытии — нативный `<dialog>` должен
    // остаться в разметке, чтобы вернуть фокус на кнопку, которая его открыла.
    // Поэтому выбор обязан сбрасываться явно: иначе галочки, поставленные и
    // передуманные час назад, уедут в запрос на остановку боевых серверов.
    const onStart = vi.fn(async () => {});
    const { rerender } = render(
      <DepotUpdateModal open onOpenChange={() => {}} servers={SERVERS} onStart={onStart} />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Первый' }));
    expect(screen.getByRole('checkbox', { name: 'Первый' })).toBeChecked();

    rerender(
      <DepotUpdateModal open={false} onOpenChange={() => {}} servers={SERVERS} onStart={onStart} />,
    );
    rerender(<DepotUpdateModal open onOpenChange={() => {}} servers={SERVERS} onStart={onStart} />);

    expect(screen.getByRole('checkbox', { name: 'Первый' })).not.toBeChecked();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Второй' }));
    fireEvent.click(screen.getByRole('button', { name: 'Начать обновление' }));
    await waitFor(() => expect(onStart).toHaveBeenCalledWith(['srv-2']));
  });

  it('explains the empty case instead of showing a bare list', () => {
    render(
      <DepotUpdateModal
        open
        onOpenChange={() => {}}
        servers={[STOPPED]}
        onStart={async () => {}}
      />,
    );
    expect(screen.getByText('Нет запущенных серверов')).toBeInTheDocument();
  });

  it('closes on Отмена', () => {
    const onOpenChange = vi.fn();
    render(
      <DepotUpdateModal
        open
        onOpenChange={onOpenChange}
        servers={SERVERS}
        onStart={async () => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  // The update stops live servers, so a refused start must be visible.
  it('shows why the update did not start when onStart rejects', async () => {
    const onStart = vi.fn(async () => {
      throw new Error('update_in_progress');
    });
    const onOpenChange = vi.fn();
    render(
      <DepotUpdateModal open onOpenChange={onOpenChange} servers={SERVERS} onStart={onStart} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Начать обновление' }));

    const alert = await within(screen.getByRole('dialog')).findByRole('alert');
    expect(alert).toHaveTextContent('Обновление не запущено');
    expect(alert).toHaveTextContent('update_in_progress');
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('cannot be closed by any exit while the update request is running', async () => {
    let finish: () => void = () => {};
    const onStart = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const onOpenChange = vi.fn();
    render(
      <DepotUpdateModal open onOpenChange={onOpenChange} servers={SERVERS} onStart={onStart} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Начать обновление' }));
    await waitFor(() => expect(onStart).toHaveBeenCalled());

    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));

    expect(onOpenChange).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('clears a previous start failure when reopened', async () => {
    const onStart = vi.fn(async () => {
      throw new Error('update_in_progress');
    });
    const props = { onOpenChange: () => {}, servers: SERVERS, onStart };
    const { rerender } = render(<DepotUpdateModal open {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Начать обновление' }));
    await within(screen.getByRole('dialog')).findByRole('alert');

    rerender(<DepotUpdateModal open={false} {...props} />);
    rerender(<DepotUpdateModal open {...props} />);
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
  });
});
