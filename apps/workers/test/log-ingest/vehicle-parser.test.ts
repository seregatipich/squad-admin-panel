import { describe, expect, it } from 'vitest';
import { identityKey, parsePossess } from '../../src/log-ingest/parser/combat.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';

function line(raw: string): ReturnType<typeof parseLine> {
  const parsed = parseLine(raw);
  if (!parsed) throw new Error(`fixture did not parse: ${raw}`);
  return parsed;
}

const POSSESS_VEHICLE_LINE = `[2026.07.05-12.19.00:000][390]LogSquad: OnPossess(): PC=AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}) Pawn=BP_BRDM2_Woodland_C_2147481000`;
const POSSESS_SOLDIER_LINE = `[2026.07.05-12.19.10:000][391]LogSquad: OnPossess(): PC=AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}) Pawn=BP_Soldier_RU_Rifleman_C_2147481002`;
const UNPOSSESS_LINE = `[2026.07.05-12.19.20:000][392]LogSquad: OnUnPossess(): PC=AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM})`;

describe('parsePossess', () => {
  it('records the vehicle asset when a player possesses a vehicle pawn', () => {
    const parsed = parsePossess(line(POSSESS_VEHICLE_LINE)!);
    expect(parsed?.vehicle).toBe('BP_BRDM2_Woodland');
    expect(parsed?.identity.eosId).toBe(ALICE_EOS);
  });

  it('reports a null vehicle when a player possesses a soldier pawn (dismount)', () => {
    const parsed = parsePossess(line(POSSESS_SOLDIER_LINE)!);
    expect(parsed?.vehicle).toBeNull();
  });

  it('reports a null vehicle on unpossess', () => {
    const parsed = parsePossess(line(UNPOSSESS_LINE)!);
    expect(parsed?.vehicle).toBeNull();
    expect(parsed?.identity.eosId).toBe(ALICE_EOS);
  });

  it('returns null for non-possess lines', () => {
    expect(
      parsePossess(
        line(
          '[2026.07.05-12.20.01:000][401]LogSquad: Player:VictimBob ActualDamage=5.000000 from nullptr caused by BP_FireDamage_C',
        )!,
      ),
    ).toBeNull();
  });
});

describe('identityKey', () => {
  it('prefers eos, then steam, then normalized name', () => {
    expect(identityKey({ eosId: ALICE_EOS, steamId64: ALICE_STEAM, name: 'Alice' })).toBe(
      `eos:${ALICE_EOS}`,
    );
    expect(identityKey({ eosId: null, steamId64: ALICE_STEAM, name: 'Alice' })).toBe(
      `steam:${ALICE_STEAM}`,
    );
    expect(identityKey({ eosId: null, steamId64: null, name: 'Alice Bravo' })).toBe(
      'name:alice bravo',
    );
  });
});
