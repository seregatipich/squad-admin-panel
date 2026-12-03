// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SELF_ACTION_HINT } from '../../servers/[id]/quick-abilities';
import { ProfileHeader } from './ProfileHeader';

const BASE = {
  playerId: '42',
  name: 'Me',
  steamId64: '76561198000000042',
  onlineServerId: null,
  avatarUrl: null,
  stats: { firstSeenLabel: '20.09', matches: null, serverHoursLabel: '1ч', kd: null },
  banLine: null,
  permissions: ['mod:warn', 'mod:kick', 'mod:ban_temp'] as string[],
  canBanNick: false,
  canUnban: false,
  onModerationChanged: () => {},
};

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', { headers: { 'content-type': 'application/json' } })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const actions = ['Предупредить', 'Кикнуть', 'Забанить'] as const;

describe('ProfileHeader on the operator’s own profile', () => {
  it('disables warn, kick and ban with the hint', () => {
    render(<ProfileHeader {...BASE} selfPlayerId="42" />);
    for (const name of actions) {
      const button = screen.getByRole('button', { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      expect(button.title).toBe(SELF_ACTION_HINT);
    }
  });

  it('keeps them enabled on someone else', () => {
    render(<ProfileHeader {...BASE} selfPlayerId="7" />);
    for (const name of actions) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it('keeps them enabled when the caller is not a player', () => {
    render(<ProfileHeader {...BASE} selfPlayerId={null} />);
    expect((screen.getByRole('button', { name: 'Кикнуть' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});
