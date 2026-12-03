import { describe, expect, it } from 'vitest';
import type { EventRecord } from '@/lib/data/dto';
import { teamkillRow } from './helpers';

function died(teamkill: boolean | null, data: unknown = {}): EventRecord {
  const p = (role: 'attacker' | 'victim', steam_id: string | null, eos_id: string | null) => ({
    role,
    steam_id,
    eos_id,
    team_id: 1,
    squad_id: null,
    kit: null,
    vehicle: null,
    seat: null,
  });
  return {
    server_id: 'srv-1',
    id: 5,
    event_at: '2026-12-03T05:00:00.000Z',
    event_type: 'PLAYER_DIED',
    match_id: null,
    payload: {
      data,
      ctx: {
        match_id: null,
        steam_id: null,
        eos_id: null,
        team_id: 1,
        squad_id: null,
        participants: [p('attacker', '7656119800000001', null), p('victim', null, 'eos-2')],
        teamkill,
        by: null,
        backfill: false,
      },
    },
  };
}

describe('teamkillRow', () => {
  it('reads killer, victim and weapon of a teamkill', () => {
    expect(teamkillRow(died(true, { weapon: 'BP_AK', resolved_weapon: 'BP_SVD' }))).toEqual({
      key: 'srv-1:5',
      at: '2026-12-03T05:00:00.000Z',
      serverId: 'srv-1',
      killer: '7656119800000001',
      victim: 'eos-2',
      weapon: 'BP_SVD',
    });
  });

  it('ignores deaths that are not teamkills and other event types', () => {
    expect(teamkillRow(died(false))).toBeNull();
    expect(teamkillRow(died(null))).toBeNull();
    expect(teamkillRow({ ...died(true), event_type: 'PLAYER_WOUNDED' })).toBeNull();
  });
});
