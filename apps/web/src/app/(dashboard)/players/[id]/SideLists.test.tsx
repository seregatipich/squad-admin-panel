// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPlayerNames } from '@/lib/data/players';
import { json } from '@/test-support';
import { CoplayCard } from './SideLists';

const partner = (player_id: number, last_name: string | null) => ({
  player_id,
  last_name,
  minutes_together: 10,
  minutes_same_team: 5,
  last_together_at: '2026-12-01T00:00:00Z',
});

afterEach(() => {
  cleanup();
  clearPlayerNames();
  vi.unstubAllGlobals();
});

describe('CoplayCard', () => {
  it('looks up only the partners without a nickname, once each', async () => {
    const fetchMock = vi.fn((url: string) => {
      if (url.endsWith('/coplay')) {
        return Promise.resolve(json([partner(2, 'Alpha'), partner(3, null), partner(4, null)]));
      }
      const id = Number(/players\/(\d+)$/.exec(url)?.[1]);
      return Promise.resolve(
        json({
          id,
          last_name: null,
          steam_id: id === 3 ? '76561198000000003' : null,
          eos_id: '00ee',
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<CoplayCard playerId="1" />);
    expect(await screen.findByText('Alpha')).toBeTruthy();
    expect(await screen.findByText(/Steam 76561198000000003/)).toBeTruthy();
    expect(await screen.findByText(/EOS 00ee/)).toBeTruthy();
    const lookups = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => /players\/\d+$/.test(url));
    expect(lookups.sort()).toEqual(['/api/v1/players/3', '/api/v1/players/4']);
  });
});
