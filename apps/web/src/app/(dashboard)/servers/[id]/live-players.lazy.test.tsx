// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const evaluated = vi.hoisted(() => ({
  card: vi.fn(),
  quick: vi.fn(),
  bulk: vi.fn(),
  squad: vi.fn(),
}));

vi.mock('@/lib/use-live-bus', () => ({
  useLiveSubscription: () => undefined,
  useLiveBusState: () => 'open',
}));
vi.mock('./PlayerActionCard', () => {
  evaluated.card();
  return {
    PlayerActionCard: ({ player }: { player: { name: string } | null }) =>
      player ? <p>{`карточка ${player.name}`}</p> : null,
  };
});
vi.mock('./QuickModerationDialog', () => {
  evaluated.quick();
  return { QuickModerationDialog: () => null, quickAbilities: () => ({}) };
});
vi.mock('@/components/BulkModerationModal', () => {
  evaluated.bulk();
  return { BulkModerationModal: () => null };
});
vi.mock('@/components/SquadMessageModal', () => {
  evaluated.squad();
  return { SquadMessageModal: () => null };
});

import { LivePlayers } from './live-players';

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
});

const ROSTER = {
  polled_at: '2026-07-09T10:00:00.000Z',
  players: [
    {
      player_id: '019e2000-0000-7000-8000-0000000000aa',
      rcon_id: 0,
      eos_id: 'eos-leader',
      steam_id64: '76561198000000001',
      name: 'Leader',
      team_id: 1,
      squad_id: 2,
      is_leader: true,
      role: 'USA_SL_01',
      first_seen_at: '2026-07-09T09:55:00.000Z',
    },
  ],
  teams: [{ team_id: 1, name: 'United States Army' }],
  squads: [
    { team_id: 1, squad_id: 2, name: 'INF', size: 1, locked: false, is_command_squad: false },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('LivePlayers heavy dialogs', () => {
  it('loads none of the closed dialogs with the roster; the card starts loading on hover and opens from the nickname menu', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(ROSTER))),
    );
    render(<LivePlayers serverId="srv-1" />);
    const name = await screen.findByRole('button', { name: 'Leader' });

    expect(evaluated.card).not.toHaveBeenCalled();
    expect(evaluated.quick).not.toHaveBeenCalled();
    expect(evaluated.bulk).not.toHaveBeenCalled();
    expect(evaluated.squad).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.pointerEnter(name);
    });
    expect(evaluated.card).toHaveBeenCalledTimes(1);

    fireEvent.click(name);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Открыть карточку' }));
    expect(await screen.findByText('карточка Leader')).toBeInTheDocument();
    expect(evaluated.quick).not.toHaveBeenCalled();
    expect(evaluated.bulk).not.toHaveBeenCalled();
    expect(evaluated.squad).not.toHaveBeenCalled();
  });
});
