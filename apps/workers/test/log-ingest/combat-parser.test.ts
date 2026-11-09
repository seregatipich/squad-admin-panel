import { describe, expect, it } from 'vitest';
import {
  buildTeamIndex,
  detectTeamkill,
  type ParsedCombat,
  parseCombat,
  parseCombatDamage,
  parseCombatDeath,
  parseCombatRevive,
  parseCombatWound,
  resolveTeam,
} from '../../src/log-ingest/parser/combat.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const BOB_EOS = '0002bbbb0002bbbb0002bbbb0002bbbb';
const CAROL_EOS = '0002cccc0002cccc0002cccc0002cccc';
const DAVE_EOS = '0002dddd0002dddd0002dddd0002dddd';
const ALICE_STEAM = '76561198000000001';
const CAROL_STEAM = '76561198000000003';
const DAVE_STEAM = '76561198000000004';

function line(raw: string): ReturnType<typeof parseLine> {
  const parsed = parseLine(raw);
  if (!parsed) throw new Error(`fixture did not parse: ${raw}`);
  return parsed;
}

const DAMAGE_LINE = `[2026.07.05-12.00.00:000][100]LogSquad: Player:VictimBob ActualDamage=54.321000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Controller ID: BP_PlayerController_C_2147481000) caused by BP_Projectile_762x54_C`;
const WOUND_LINE = `[2026.07.05-12.00.01:000][101]LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:VictimBob KillingDamage=-42.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Controller ID: BP_PlayerController_C_2147481000) caused by BP_AK74_C`;
const DEATH_LINE = `[2026.07.05-12.00.02:000][102]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Controller ID: BP_PlayerController_C_2147481000) caused by BP_AK74_C`;
const REVIVE_LINE = `[2026.07.05-12.00.03:000][103]LogSquad: MedicCarol (Online IDs: EOS: ${CAROL_EOS} steam: ${CAROL_STEAM}) has revived RevivedDave (Online IDs: EOS: ${DAVE_EOS} steam: ${DAVE_STEAM}).`;

describe('parseCombat damage/wound/death', () => {
  it('parses a damage line into attacker + victim + weapon + amount', () => {
    const parsed = parseCombatDamage(line(DAMAGE_LINE)!) as ParsedCombat;
    expect(parsed.kind).toBe('combat_damage');
    expect(parsed.victim.name).toBe('VictimBob');
    expect(parsed.attacker?.name).toBe('AttackerAlice');
    expect(parsed.attacker?.eosId).toBe(ALICE_EOS);
    expect(parsed.attacker?.steamId64).toBe(ALICE_STEAM);
    expect(parsed.weapon).toBe('BP_Projectile_762x54');
    expect(parsed.damage).toBeCloseTo(54.321);
    expect(parsed.isSuicide).toBe(false);
  });

  it('parses a wound line with negative KillingDamage', () => {
    const parsed = parseCombatWound(line(WOUND_LINE)!) as ParsedCombat;
    expect(parsed.kind).toBe('combat_wound');
    expect(parsed.victim.name).toBe('VictimBob');
    expect(parsed.attacker?.eosId).toBe(ALICE_EOS);
    expect(parsed.weapon).toBe('BP_AK74');
    expect(parsed.damage).toBeCloseTo(42);
  });

  it('parses a death line', () => {
    const parsed = parseCombatDeath(line(DEATH_LINE)!) as ParsedCombat;
    expect(parsed.kind).toBe('combat_death');
    expect(parsed.victim.name).toBe('VictimBob');
    expect(parsed.attacker?.name).toBe('AttackerAlice');
    expect(parsed.weapon).toBe('BP_AK74');
    expect(parsed.damage).toBeCloseTo(100);
  });

  it('dispatches by category through parseCombat', () => {
    expect(parseCombat(line(DAMAGE_LINE)!)?.kind).toBe('combat_damage');
    expect(parseCombat(line(WOUND_LINE)!)?.kind).toBe('combat_wound');
    expect(parseCombat(line(DEATH_LINE)!)?.kind).toBe('combat_death');
    expect(parseCombat(line(REVIVE_LINE)!)?.kind).toBe('combat_revive');
  });

  it('resolves an EOS-only attacker (no steam id in the line)', () => {
    const raw = `[2026.07.05-12.05.00:000][200]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from EosOnly (Online IDs: EOS: ${BOB_EOS}) caused by BP_M4_C`;
    const parsed = parseCombatDeath(line(raw)!) as ParsedCombat;
    expect(parsed.attacker?.eosId).toBe(BOB_EOS);
    expect(parsed.attacker?.steamId64).toBeNull();
  });
});

describe('parseCombat revive', () => {
  it('parses medic and revived with both identities', () => {
    const parsed = parseCombatRevive(line(REVIVE_LINE)!) as ParsedCombat;
    expect(parsed.kind).toBe('combat_revive');
    expect(parsed.attacker?.name).toBe('MedicCarol');
    expect(parsed.attacker?.eosId).toBe(CAROL_EOS);
    expect(parsed.victim.name).toBe('RevivedDave');
    expect(parsed.victim.eosId).toBe(DAVE_EOS);
    expect(parsed.victim.steamId64).toBe(DAVE_STEAM);
    expect(parsed.weapon).toBeNull();
    expect(parsed.damage).toBeNull();
  });
});

describe('parseCombat edge cases', () => {
  it('flags a suicide when attacker equals victim', () => {
    const raw = `[2026.07.05-12.10.00:000][300]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:LoneWolf KillingDamage=-100.000000 from LoneWolf (Online IDs: EOS: ${BOB_EOS} steam: 76561198000000009) caused by BP_Grenade_C`;
    const parsed = parseCombatDeath(line(raw)!) as ParsedCombat;
    expect(parsed.isSuicide).toBe(true);
    expect(parsed.attacker?.name).toBe('LoneWolf');
  });

  it('treats environmental damage (from nullptr) as no attacker', () => {
    const raw = `[2026.07.05-12.11.00:000][301]LogSquad: Player:VictimBob ActualDamage=15.000000 from nullptr caused by BP_FallDamage_C`;
    const parsed = parseCombatDamage(line(raw)!) as ParsedCombat;
    expect(parsed.attacker).toBeNull();
    expect(parsed.isSuicide).toBe(false);
    expect(parsed.weapon).toBe('BP_FallDamage');
    expect(parsed.damage).toBeCloseTo(15);
  });

  it('does not crash on a bot actor without online ids', () => {
    const raw = `[2026.07.05-12.12.00:000][302]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-80.000000 from BP_Soldier_INS caused by BP_RPG7_C`;
    const parsed = parseCombatDeath(line(raw)!) as ParsedCombat;
    expect(parsed.attacker?.name).toBe('BP_Soldier_INS');
    expect(parsed.attacker?.eosId).toBeNull();
    expect(parsed.attacker?.steamId64).toBeNull();
  });

  it('ignores deployable-damage trace lines', () => {
    const raw = `[2026.07.05-12.13.00:000][303]LogSquadTrace: [DedicatedServer]ASQDeployable::TakeDamage(): BP_FOBRadio_C_2 TakeDamage=250.000000 from AttackerAlice caused by BP_C4_C`;
    expect(parseCombat(line(raw)!)).toBeNull();
  });

  it('returns null for unrelated categories', () => {
    const raw = `[2026.07.05-12.14.00:000][304]LogNet: Join succeeded: SomePlayer`;
    expect(parseCombat(line(raw)!)).toBeNull();
  });
});

describe('parseCombat lines of the public real format (#195)', () => {
  // The four shapes of the public SquadTS capture
  // (https://github.com/ambroiseRabier/SquadTS/blob/be7b172d90b85e670a7a92936a5ad930113a0422/src/log-parser/use-log-parser.test.ts,
  // lines 264, 286, 414, 436) with the ids replaced: the cause is the victim's own pawn with an instance
  // id, `Die()` spells `Contoller`, `Wound()` spells `Controller`, and `nullptr` has no ids at all.
  const DIE_BY_PLAYER = `[2026.07.05-12.20.00:000][400]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:  VictimBob KillingDamage=-300.000000 from BP_PlayerController_C_2131535015 (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Contoller ID: BP_PlayerController_C_2131535015) caused by BP_Soldier_RU_Medic_C_2130417755`;
  const DIE_FROM_NULLPTR = `[2026.07.05-12.20.01:000][401]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-300.000000 from nullptr (Online IDs: INVALID | Contoller ID: None) caused by BP_Soldier_USMC_Rifleman1_C_2143572153`;
  const WOUND_BY_PLAYER = `[2026.07.05-12.20.02:000][402]LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player: VictimBob KillingDamage=199.097168 from BP_PlayerController_C_2130401015 (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Controller ID: BP_PlayerController_C_2130401015) caused by BP_Soldier_RU_Pilot_C_2130397914`;
  const WOUND_FROM_NULLPTR = `[2026.07.05-12.20.03:000][403]LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player: VictimBob KillingDamage=0.000000 from nullptr (Online IDs: INVALID | Controller ID: None) caused by BP_Soldier_INS_Rifleman1_C_2095247640`;

  it('reads the damage, the attacker and the pawn cause of a death caused by a player', () => {
    const parsed = parseCombatDeath(line(DIE_BY_PLAYER)!) as ParsedCombat;
    expect(parsed.damage).toBeCloseTo(300);
    expect(parsed.victim.name).toBe('VictimBob');
    expect(parsed.attacker?.name).toBe('BP_PlayerController_C_2131535015');
    expect(parsed.attacker?.eosId).toBe(ALICE_EOS);
    expect(parsed.attacker?.steamId64).toBe(ALICE_STEAM);
    expect(parsed.weapon).toBe('BP_Soldier_RU_Medic');
    expect(parsed.isSuicide).toBe(false);
  });

  it('reads a death from nullptr as a death without an attacker caused by the pawn', () => {
    const parsed = parseCombatDeath(line(DIE_FROM_NULLPTR)!) as ParsedCombat;
    expect(parsed.damage).toBeCloseTo(300);
    expect(parsed.attacker).toBeNull();
    expect(parsed.weapon).toBe('BP_Soldier_USMC_Rifleman1');
  });

  it('reads the damage of a wound by a player with a pawn cause', () => {
    const parsed = parseCombatWound(line(WOUND_BY_PLAYER)!) as ParsedCombat;
    expect(parsed.damage).toBeCloseTo(199.097168);
    expect(parsed.attacker?.eosId).toBe(ALICE_EOS);
    expect(parsed.weapon).toBe('BP_Soldier_RU_Pilot');
  });

  it('reads a zero-damage wound from nullptr as no attacker with a pawn cause', () => {
    const parsed = parseCombatWound(line(WOUND_FROM_NULLPTR)!) as ParsedCombat;
    expect(parsed.damage).toBe(0);
    expect(parsed.attacker).toBeNull();
    expect(parsed.weapon).toBe('BP_Soldier_INS_Rifleman1');
  });
});

describe('teamkill detection', () => {
  const roster = [
    { eos_id: ALICE_EOS, steam_id64: ALICE_STEAM, name: 'AttackerAlice', team_id: 1 },
    { eos_id: BOB_EOS, steam_id64: null, name: 'VictimBob', team_id: 1 },
    { eos_id: CAROL_EOS, steam_id64: CAROL_STEAM, name: 'MedicCarol', team_id: 2 },
  ];

  it('flags a same-team kill as a teamkill', () => {
    const index = buildTeamIndex(roster);
    const parsed = parseCombatDeath(line(DEATH_LINE)!) as ParsedCombat;
    expect(detectTeamkill(parsed, index)).toBe(true);
  });

  it('does not flag an enemy kill', () => {
    const index = buildTeamIndex([
      { eos_id: ALICE_EOS, steam_id64: ALICE_STEAM, name: 'AttackerAlice', team_id: 1 },
      { eos_id: BOB_EOS, steam_id64: null, name: 'VictimBob', team_id: 2 },
    ]);
    const parsed = parseCombatDeath(line(DEATH_LINE)!) as ParsedCombat;
    expect(detectTeamkill(parsed, index)).toBe(false);
  });

  it('does not flag a suicide as a teamkill', () => {
    const raw = `[2026.07.05-12.10.00:000][300]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from VictimBob (Online IDs: EOS: ${BOB_EOS}) caused by BP_Grenade_C`;
    const index = buildTeamIndex(roster);
    const parsed = parseCombatDeath(line(raw)!) as ParsedCombat;
    expect(detectTeamkill(parsed, index)).toBe(false);
  });

  it('does not flag when roster is missing a party', () => {
    const index = buildTeamIndex([
      { eos_id: ALICE_EOS, steam_id64: ALICE_STEAM, name: 'AttackerAlice', team_id: 1 },
    ]);
    const parsed = parseCombatDeath(line(DEATH_LINE)!) as ParsedCombat;
    expect(detectTeamkill(parsed, index)).toBe(false);
  });

  it('resolves team by name when ids are absent', () => {
    const index = buildTeamIndex(roster);
    expect(resolveTeam({ eosId: null, steamId64: null, name: 'VictimBob' }, index)).toBe(1);
  });
});
