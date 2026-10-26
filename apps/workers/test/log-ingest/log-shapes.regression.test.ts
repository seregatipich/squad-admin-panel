import { describe, expect, it } from 'vitest';
import {
  type CombatRecordCommand,
  type ParsedCombat,
  parseCombat,
  parseCombatDamage,
  parsePossess,
} from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

/**
 * Regression tests for line shapes that the repository fixtures never used but the community
 * parsers read: the `ActualDamage` line (#190) and the `OnPossess` / `OnUnPossess` family (#181).
 * Sources: SquadJS `player-damaged.js`, `player-possess.js`; `squad-logs` `playerPossess.ts`,
 * `vehicleSeat.ts`. These are NOT captures from the owner's servers; see the issues.
 */

const SERVER_ID = '00000000-0000-7000-8000-000000000abc';
const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';

function line(raw: string): NonNullable<ReturnType<typeof parseLine>> {
  const parsed = parseLine(raw);
  if (!parsed) throw new Error(`fixture did not parse: ${raw}`);
  return parsed;
}

const IDS = `(Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}`;

describe('ActualDamage line with no space before `caused by` (#190)', () => {
  const COMMUNITY = `[2026.07.05-12.00.00:000][100]LogSquad: Player:VictimBob ActualDamage=54.321000 from AttackerAlice ${IDS} | Player Controller ID: BP_PlayerController_C_2147481000)caused by BP_Projectile_762x54_C_2147481111`;
  const SPACED = `[2026.07.05-12.00.00:000][100]LogSquad: Player:VictimBob ActualDamage=54.321000 from AttackerAlice ${IDS} | Controller ID: BP_PlayerController_C_2147481000) caused by BP_Projectile_762x54_C`;

  it('parses attacker, ids, weapon and damage', () => {
    const parsed = parseCombatDamage(line(COMMUNITY)) as ParsedCombat;
    expect(parsed.kind).toBe('combat_damage');
    expect(parsed.victim.name).toBe('VictimBob');
    expect(parsed.attacker).toMatchObject({
      name: 'AttackerAlice',
      eosId: ALICE_EOS,
      steamId64: ALICE_STEAM,
    });
    expect(parsed.weapon).toBe('BP_Projectile_762x54');
    expect(parsed.damage).toBeCloseTo(54.321);
  });

  it('keeps parsing the spaced shape of the old fixtures', () => {
    expect(parseCombatDamage(line(SPACED))?.weapon).toBe('BP_Projectile_762x54');
  });

  it('is dispatched by parseCombat', () => {
    expect(parseCombat(line(COMMUNITY))?.kind).toBe('combat_damage');
  });

  it('reads damage from nullptr as no attacker', () => {
    const raw =
      '[2026.07.05-12.00.00:000][100]LogSquad: Player:VictimBob ActualDamage=12.000000 from nullptr caused by BP_FallDamage_C';
    expect(parseCombatDamage(line(raw))?.attacker).toBeNull();
  });

  it('never lets an id block end up in the attacker name', () => {
    expect(parseCombatDamage(line(COMMUNITY))?.attacker?.name).not.toContain('Online IDs');
    const unreadableIds = `[2026.07.05-12.00.00:000][100]LogSquad: Player:VictimBob ActualDamage=5.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} (steam) | Player Controller ID: X)caused by BP_AK74_C`;
    expect(parseCombatDamage(line(unreadableIds))).toBeNull();
  });
});

describe('OnPossess / OnUnPossess on the LogSquadTrace shapes (#181)', () => {
  const PREFIX = '[2026.07.05-12.19.00:000][390]LogSquadTrace: [DedicatedServer]';
  const POSSESS_CLASS = `${PREFIX}ASQPlayerController::OnPossess(): PC=AttackerAlice ${IDS}) Pawn=BP_BTR80_RUS_C_2147481000`;
  const POSSESS_BARE = `${PREFIX}OnPossess(): PC=AttackerAlice ${IDS}) Pawn=BP_M1A2_Turret_Woodland_C_2147403105`;
  const POSSESS_SOLDIER = `${PREFIX}ASQPlayerController::OnPossess(): PC=AttackerAlice ${IDS}) Pawn=BP_Soldier_RU_Rifleman_C_2147481002`;
  const ENTERED = `${PREFIX}ASQPlayerController::OnPossess(): PC=AttackerAlice ${IDS}) Entered Vehicle Pawn=BP_M1A2_Turret_Woodland_C_2147403105 (Asset Name = BP_M1A2_Woodland) Seat Number=1`;
  const EXITED = `${PREFIX}ASQPlayerController::OnUnPossess(): PC=AttackerAlice ${IDS}) Exited Vehicle Pawn=BP_M1A2_Turret_Woodland_C_2147403105 (Asset Name = BP_M1A2_Woodland) Seat Number=1`;
  const UNPOSSESS = `${PREFIX}ASQPlayerController::OnUnPossess(): PC=AttackerAlice ${IDS})`;

  it.each([
    ['ASQPlayerController::OnPossess', POSSESS_CLASS, 'BP_BTR80_RUS'],
    ['OnPossess without the class prefix', POSSESS_BARE, 'BP_M1A2_Turret_Woodland'],
    [
      'Entered Vehicle: the hull of the asset name, not the turret pawn',
      ENTERED,
      'BP_M1A2_Woodland',
    ],
  ])('reads the vehicle pawn from %s', (_name, raw, vehicle) => {
    const parsed = parsePossess(line(raw));
    expect(parsed?.vehicle).toBe(vehicle);
    expect(parsed?.identity).toMatchObject({
      name: 'AttackerAlice',
      eosId: ALICE_EOS,
      steamId64: ALICE_STEAM,
    });
  });

  it('reports no vehicle for a soldier pawn', () => {
    expect(parsePossess(line(POSSESS_SOLDIER))?.vehicle).toBeNull();
  });

  it.each([
    ['a plain unpossess', UNPOSSESS],
    ['Exited Vehicle with the seat suffix', EXITED],
  ])('reports no vehicle for %s', (_name, raw) => {
    const parsed = parsePossess(line(raw));
    expect(parsed?.vehicle).toBeNull();
    expect(parsed?.identity.eosId).toBe(ALICE_EOS);
  });

  it('does not read a possess-looking chat line', () => {
    const chat = `[2026.07.05-12.19.00:000][390]LogSquad: ChatMessage: Alice: OnPossess(): PC=x ${IDS}) Pawn=BP_Tank`;
    expect(parsePossess(line(chat))).toBeNull();
  });

  describe('through LogIngestor', () => {
    const SEAT_DRIVER = `${PREFIX}ASQPlayerController::OnPossess(): PC=AttackerAlice ${IDS}) Entered Vehicle Pawn=BP_M1A2_Driver_C_2147403100 (Asset Name = BP_M1A2) Seat Number=0`;
    const LEAVE_DRIVER = `${PREFIX}ASQPlayerController::OnUnPossess(): PC=AttackerAlice ${IDS}) Exited Vehicle Pawn=BP_M1A2_Driver_C_2147403100 (Asset Name = BP_M1A2) Seat Number=0`;
    const KILL = `[2026.07.05-12.20.00:000][400]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice ${IDS} | Contoller ID: BP_PlayerController_C_1) caused by BP_M1A2_Coax_C_2147403106`;

    function attackerVehicles(lines: string[]): Array<string | null> {
      const commands: CombatRecordCommand[] = [];
      const ingestor = new LogIngestor({
        serverId: SERVER_ID,
        beaconPort: 15000,
        onCombat: (command) => commands.push(command),
      });
      for (const raw of lines) ingestor.ingest(raw);
      return commands.map((command) => command.attackerVehicle);
    }

    it('credits a kill to the vehicle entered through a class-prefixed possess line', () => {
      expect(attackerVehicles([POSSESS_CLASS, KILL])).toEqual(['BP_BTR80_RUS']);
    });

    it('credits a kill after a seat change and stops after the player leaves', () => {
      expect(attackerVehicles([SEAT_DRIVER, LEAVE_DRIVER, ENTERED, KILL, EXITED, KILL])).toEqual([
        'BP_M1A2_Woodland',
        null,
      ]);
    });

    it('stops crediting the vehicle after a dismount via a soldier possess', () => {
      expect(attackerVehicles([POSSESS_CLASS, POSSESS_SOLDIER, KILL])).toEqual([null]);
    });
  });
});
