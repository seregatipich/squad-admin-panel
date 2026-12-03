// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SELF_ACTION_HINT } from './quick-abilities';
import { PlayerSelectBox } from './RosterTeams';
import type { RosterPlayer } from './roster-format';

const PLAYER: RosterPlayer = {
  player_id: '1001',
  rcon_id: 1,
  eos_id: 'eos-1',
  steam_id64: null,
  name: 'Leader',
  team_id: 1,
  squad_id: 2,
  is_leader: false,
  role: null,
  first_seen_at: null,
};

afterEach(cleanup);

describe('PlayerSelectBox', () => {
  it('cannot select the operator’s own row', () => {
    render(
      <PlayerSelectBox
        player={{ ...PLAYER, is_self: true }}
        checked={false}
        onToggleSelected={() => {}}
      />,
    );
    const box = screen.getByRole('checkbox') as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.getAttribute('title')).toBe(SELF_ACTION_HINT);
  });

  it('selects another player', () => {
    render(<PlayerSelectBox player={PLAYER} checked={false} onToggleSelected={() => {}} />);
    expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(false);
  });
});
