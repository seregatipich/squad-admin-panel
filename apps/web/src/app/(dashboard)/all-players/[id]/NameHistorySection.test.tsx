// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NameHistorySection } from './NameHistorySection';
import type { NameHistory } from './player-detail';

afterEach(cleanup);

const NAMES: NameHistory[] = [
  {
    name: 'Рэмбо',
    name_normalized: 'рэмбо',
    first_seen_at: '2026-01-01T00:00:00.000Z',
    last_seen_at: '2026-07-01T00:00:00.000Z',
    observation_count: 14,
  },
  {
    name: 'OldNick',
    name_normalized: 'oldnick',
    first_seen_at: '2025-05-01T00:00:00.000Z',
    last_seen_at: '2025-12-01T00:00:00.000Z',
    observation_count: 3,
  },
];

describe('NameHistorySection', () => {
  it('says the player has only the main name when no others were seen', () => {
    render(<NameHistorySection names={[]} canBan={false} onBanName={vi.fn()} />);

    expect(screen.getByText('Только основной ник')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('lists every name with its observation count', () => {
    render(<NameHistorySection names={NAMES} canBan={false} onBanName={vi.fn()} />);

    const table = screen.getByRole('table', { name: 'История ников игрока' });
    expect(table).toHaveTextContent('Рэмбо');
    expect(table).toHaveTextContent('OldNick');
    expect(screen.getAllByRole('row')).toHaveLength(3);
    expect(screen.getByText('14')).toBeInTheDocument();
  });

  it('offers no ban action to a viewer who cannot ban', () => {
    render(<NameHistorySection names={NAMES} canBan={false} onBanName={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Забанить ник' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Действие' })).not.toBeInTheDocument();
  });

  it('lets a ban-capable viewer ban the exact name of the row', () => {
    const onBanName = vi.fn();
    render(<NameHistorySection names={NAMES} canBan onBanName={onBanName} />);

    const buttons = screen.getAllByRole('button', { name: 'Забанить ник' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1] as HTMLElement);

    expect(onBanName).toHaveBeenCalledWith('OldNick');
  });
});
