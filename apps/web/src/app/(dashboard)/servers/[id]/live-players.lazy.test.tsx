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

/** `GET /servers/{id}/state` with one player. */
const ROSTER = {
  server_id: 'srv-1',
  at: null,
  stale: false,
  last_event_id: null,
  match_id: null,
  info: null,
  players: [
    {
      player_id: 1001,
      steam_id: '76561198000000001',
      eos_id: 'eos-leader',
      name: 'Leader',
      team_id: 1,
      squad_id: 2,
      kit: 'USA_SL_01',
      is_squad_leader: true,
      live: null,
    },
  ],
  teams: [{ team_id: 1, faction: 'United States Army' }],
  squads: [{ team_id: 1, squad_id: 2, name: 'INF', size: 1, locked: false }],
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
    expect(await screen.findByText('карточка Leader')).toBeInTheDocument();
    expect(evaluated.quick).not.toHaveBeenCalled();
    expect(evaluated.bulk).not.toHaveBeenCalled();
    expect(evaluated.squad).not.toHaveBeenCalled();
  });
});
