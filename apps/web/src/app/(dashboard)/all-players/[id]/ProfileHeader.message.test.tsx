// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProfileHeader } from './ProfileHeader';

const BASE = {
  playerId: 'b1e2c3d4-0000-0000-0000-000000000001',
  name: 'CurrentNick',
  steamId64: '76561198000000001',
  onlineServerId: null,
  avatarUrl: null,
  stats: {
    firstSeenLabel: '20.09',
    matches: null,
    serverHoursLabel: '1ч',
    kd: null,
    winratePercent: null,
  },
  banLine: null,
  permissions: [] as string[],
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

describe('ProfileHeader «Сообщение»', () => {
  it('is hidden without the message right', () => {
    render(<ProfileHeader {...BASE} />);
    expect(screen.queryByRole('button', { name: 'Сообщение' })).toBeNull();
  });

  it('opens the addressed-message modal for this player', async () => {
    render(<ProfileHeader {...BASE} canMessage />);
    fireEvent.click(screen.getByRole('button', { name: 'Сообщение' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('CurrentNick');
  });
});
