// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

import { RosterCards } from './RosterCards';
import type { Capabilities, RosterMember } from './roster-model';

afterEach(cleanup);

function member(overrides: Partial<RosterMember>): RosterMember {
  return {
    player_id: 'p-1',
    canonical_name: 'Артём Кедр',
    steam_id64: null,
    eos_id: null,
    member_role: 'member',
    has_priority: false,
    reserve_from_role: false,
    joined_at: '2026-11-01T12:41:00Z',
    last_seen_at: '2026-11-22T12:32:00Z',
    online_60d_seconds: 13 * 3600,
    ...overrides,
  };
}

const viewer: Capabilities = {
  canAdd: false,
  canRemoveMembers: false,
  canManageFull: false,
  canTogglePriority: false,
  isLeader: false,
};

function renderCards(onSort = vi.fn()) {
  render(
    <RosterCards
      members={[
        member({ player_id: 'p-lead', canonical_name: 'Максим Искра', member_role: 'leader' }),
        member({ player_id: 'p-2', canonical_name: 'Егор Дон', has_priority: true }),
      ]}
      caps={viewer}
      sort="role"
      order="asc"
      onSort={onSort}
      busyPlayerIds={new Set()}
      lockedPlayerIds={new Set()}
      onChangeRole={vi.fn()}
      onRemove={vi.fn()}
      onTransfer={vi.fn()}
      onTogglePriority={vi.fn()}
    />,
  );
}

describe('RosterCards', () => {
  it('renders one card per member with the role and key values, no actions without rights', () => {
    renderCards();
    expect(screen.getByRole('link', { name: 'Максим Искра' })).toHaveAttribute(
      'href',
      '/all-players/p-lead',
    );
    expect(screen.getByText('Глава')).toBeInTheDocument();
    expect(screen.getByText('приоритет: да')).toBeInTheDocument();
    expect(screen.getAllByText(/^вступил /)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^Действия:/ })).not.toBeInTheDocument();
  });

  it('sorts through the select and flips the direction with the arrow button', async () => {
    const onSort = vi.fn();
    renderCards(onSort);
    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Сортировка ростера' }), 'name');
    expect(onSort).toHaveBeenLastCalledWith('name');
    await user.click(screen.getByRole('button', { name: 'По возрастанию' }));
    expect(onSort).toHaveBeenLastCalledWith('role');
  });
});
