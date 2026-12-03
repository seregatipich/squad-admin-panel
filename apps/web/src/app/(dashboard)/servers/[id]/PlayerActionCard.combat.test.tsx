// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPlayerNames } from '@/lib/data/players';
import { json } from '@/test-support';
import { renderCard, stubApi } from './player-card-test-support';

afterEach(() => {
  cleanup();
  clearPlayerNames();
  vi.unstubAllGlobals();
});

describe('PlayerActionCard — боевые вкладки на /players/{id}/combat', () => {
  it('режет ленту /players/{id}/combat по вкладкам: фраги, смерти, тимкиллы', async () => {
    const row = (
      id: number,
      attacker: number | null,
      victim: number | null,
      teamkill: boolean,
    ) => ({
      server_id: 'srv-1',
      event_id: id,
      at: '2026-12-03T05:00:00.000Z',
      match_id: null,
      kind: 'death',
      attacker_id: attacker,
      victim_id: victim,
      weapon: 'BP_SVD',
      resolved_weapon: null,
      damage: 100,
      cause_kind: attacker === null ? 'bleedout' : 'player',
      teamkill,
    });
    stubApi([
      [
        '/combat?',
        () =>
          json({
            items: [
              row(1, 1001, 2002, false),
              row(2, 1001, 3003, true),
              row(3, 4004, 1001, false),
              row(4, null, 1001, false),
            ],
            next_cursor: null,
          }),
      ],
      ['/players/3003', () => json({ code: 'not_found' }, 404)],
      [
        '/players/2002',
        () => json({ id: 2002, last_name: 'Жертва', steam_id: null, eos_id: null }),
      ],
    ]);
    await renderCard({ permissions: ['player:view', 'events:view'], combat: true });

    fireEvent.click(screen.getByRole('tab', { name: 'Фраги' }));
    expect(await screen.findByText(/жертва Жертва/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);

    fireEvent.click(screen.getByRole('tab', { name: 'Тимкиллы' }));
    expect(await screen.findByText(/жертва #3003/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Смерти' }));
    expect(await screen.findByText('истёк кровью', { exact: false })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });
});
