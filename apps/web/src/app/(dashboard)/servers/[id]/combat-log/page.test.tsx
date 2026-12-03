import { describe, expect, it, vi } from 'vitest';

const redirect = vi.hoisted(() =>
  vi.fn((to: string): never => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
);
vi.mock('next/navigation', () => ({ redirect }));

import CombatLogPage from '../../../combat-log/page';
import ServerCombatLogPage from './page';

const KINDS = 'kinds=PLAYER_DAMAGED,PLAYER_WOUNDED,PLAYER_DIED,PLAYER_REVIVED';

describe('combat log pages', () => {
  it('send /combat-log to the events journal narrowed to combat types', () => {
    expect(() => CombatLogPage()).toThrow(`NEXT_REDIRECT /events?${KINDS}`);
  });

  it('send a server combat log to that server journal', async () => {
    await expect(ServerCombatLogPage({ params: Promise.resolve({ id: 'abc' }) })).rejects.toThrow(
      `NEXT_REDIRECT /servers/abc/events?${KINDS}`,
    );
  });
});
