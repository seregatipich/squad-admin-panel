import { describe, expect, it } from 'vitest';
import { type CombatRecordCommand, parsePossess } from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import {
  LineFamilyCanary,
  type LineFamilyReport,
} from '../../src/log-ingest/parser/line-families.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

/**
 * Regression for #181: a player in a vehicle seat was never recorded because the possess rule read
 * only the repository's own fixture shape, and the vehicle id was the seat pawn (a turret actor that
 * no catalog or client export names).
 *
 * The lines have the structure of the public captures of the game log, with names and ids replaced:
 * - SquadTS `heli-crash-broadcast.test.ts` (2025-02-13): the soldier possess with the `FullPath=` tail
 *   and the `Exited Vehicle` line, which comes after it;
 * - squad-layer-manager `destruction.models.test.ts` (2026-09-27): `Exited Vehicle` of a production
 *   log, and the `Entered Vehicle` line built in the same format (turret seat after
 *   `BP_M60T_Turret_Desert`). Hull names are blueprints of the client export (`vehicles.tsv`, build
 *   26005399): `BP_UH60_TLF_PKM`, `BP_MI8`, `BP_M60T_Desert`.
 * None of them is a capture from the owner's servers (#224).
 */

const SERVER_ID = '00000000-0000-7000-8000-000000000abc';
const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';
const IDS_OPEN = `(Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}`;
const IDS = `${IDS_OPEN})`;
const MAP =
  '/Game/Maps/Jensens_Range/Gameplay_Layers/Jensens_Range_WPMC-TLF.Jensens_Range_WPMC-TLF';

const at = (second: number) =>
  `[2026.09.27-11.16.${String(second).padStart(2, '0')}:883][252]LogSquadTrace: [DedicatedServer]`;

const enter = (second: number, hull: string, pawn: string, seat: number) =>
  `${at(second)}OnPossess(): PC=Alice ${IDS} Entered Vehicle Pawn=${pawn} (Asset Name = ${hull}_C) FullPath=${hull}_C ${MAP}:PersistentLevel.${pawn} Seat Number=${seat}`;

const exit = (second: number, hull: string, pawn: string, seat: number) =>
  `${at(second)}OnUnPossess(): PC=Alice ${IDS} Exited Vehicle Pawn=Alice (Asset Name=${hull}_C) FullPath=${hull}_C ${MAP}:PersistentLevel.${pawn} Seat Number=${seat}`;

const SOLDIER_POSSESS = `[2025.02.13-19.13.17:867][363]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=Alice ${IDS} Pawn=BP_Soldier_RU_SL_Pilot_C_2146068204 FullPath=BP_Soldier_RU_SL_Pilot_C /Game/Maps/Manicouagan/Gameplay_Layers/Manicouagan_Invasion_v1.Manicouagan_Invasion_v1:PersistentLevel.BP_Soldier_RU_SL_Pilot_C_2146068204`;
const HELI_EXIT = `[2025.02.13-19.13.17:867][363]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnUnPossess(): PC=Alice ${IDS} Exited Vehicle Pawn=Alice (Asset Name=BP_MI8_C) FullPath=BP_MI8_C /Game/Maps/Manicouagan/Gameplay_Layers/Manicouagan_Invasion_v1.Manicouagan_Invasion_v1:PersistentLevel.BP_MI8_C_2146067116 Seat Number=0`;

const KILL_AS_ALICE = `[2026.09.27-11.20.00:000][400]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from BP_PlayerController_C_1 ${IDS_OPEN} | Contoller ID: BP_PlayerController_C_1) caused by BP_PKM_C_2147403106`;

function line(raw: string): NonNullable<ReturnType<typeof parseLine>> {
  const parsed = parseLine(raw);
  if (!parsed) throw new Error(`fixture did not parse: ${raw}`);
  return parsed;
}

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

describe('Entered Vehicle / Exited Vehicle lines (#181)', () => {
  it('takes the hull blueprint of the asset name, not the pawn of the seat', () => {
    const driver = parsePossess(
      line(enter(1, 'BP_UH60_TLF_PKM', 'BP_UH60_TLF_PKM_C_2147386709', 0)),
    );
    const gunner = parsePossess(
      line(enter(2, 'BP_M60T_Desert', 'BP_M60T_Turret_Desert_C_2147476046', 1)),
    );

    expect(driver).toMatchObject({ vehicle: 'BP_UH60_TLF_PKM', seat: 'BP_UH60_TLF_PKM#0' });
    expect(gunner).toMatchObject({ vehicle: 'BP_M60T_Desert', seat: 'BP_M60T_Desert#1' });
    expect(driver?.identity).toMatchObject({ eosId: ALICE_EOS, steamId64: ALICE_STEAM });
  });

  it('reads the exit of the public capture, written with `Asset Name=` and a name as the pawn', () => {
    expect(parsePossess(line(HELI_EXIT))).toMatchObject({ vehicle: null, seat: 'BP_MI8#0' });
  });

  it('reads the soldier possess with its FullPath tail as no vehicle', () => {
    expect(parsePossess(line(SOLDIER_POSSESS))).toMatchObject({ vehicle: null, seat: null });
  });

  it('reads the enter line of a bare [DedicatedServer] prefix and of the ASQPlayerController one', () => {
    const bare = enter(1, 'BP_MI8', 'BP_MI8_C_2146067116', 0);
    const prefixed = bare.replace('OnPossess()', 'ASQPlayerController::OnPossess()');

    expect(parsePossess(line(bare))?.vehicle).toBe('BP_MI8');
    expect(parsePossess(line(prefixed))?.vehicle).toBe('BP_MI8');
  });

  describe('through LogIngestor', () => {
    it('credits the gunner of a turret seat to the hull', () => {
      const lines = [
        enter(1, 'BP_M60T_Desert', 'BP_M60T_Turret_Desert_C_2147476046', 1),
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual(['BP_M60T_Desert']);
    });

    it('keeps the vehicle when the exit of the old seat follows the entry into the new one', () => {
      const lines = [
        enter(1, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476056', 0),
        enter(5, 'BP_M60T_Desert', 'BP_M60T_Turret_Desert_C_2147476046', 1),
        exit(5, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476056', 0),
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual(['BP_M60T_Desert']);
    });

    it('keeps the new vehicle when the exit of the old vehicle follows, even with the same seat number', () => {
      const lines = [
        enter(1, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476056', 0),
        enter(5, 'BP_M1117', 'BP_M1117_C_2144372144', 0),
        exit(5, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476056', 0),
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual(['BP_M1117']);
    });

    it('ends the stay on the exit of the seat held', () => {
      const lines = [
        enter(1, 'BP_MI8', 'BP_MI8_C_2146067116', 0),
        exit(9, 'BP_MI8', 'BP_MI8_C_2146067116', 0),
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual([null]);
    });

    it('ends the stay when the soldier possess comes before the exit, as in the public capture', () => {
      const lines = [
        enter(1, 'BP_MI8', 'BP_MI8_C_2146067116', 0),
        SOLDIER_POSSESS,
        HELI_EXIT,
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual([null]);
    });

    it('still ends the stay on a plain unpossess', () => {
      const unpossess = `${at(9)}OnUnPossess(): PC=Alice ${IDS}`;
      const lines = [enter(1, 'BP_MI8', 'BP_MI8_C_2146067116', 0), unpossess, KILL_AS_ALICE];

      expect(attackerVehicles(lines)).toEqual([null]);
    });
  });
});

describe('LineFamilyCanary (#181, #193)', () => {
  const feed = (lines: string[]): LineFamilyReport[] => {
    const reports: LineFamilyReport[] = [];
    const ingestor = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      onCombat: () => undefined,
      onVehicle: () => undefined,
      onLineFamily: (report) => reports.push(report),
    });
    for (const raw of lines) ingestor.ingest(raw);
    return reports;
  };

  it('counts the possess lines a rule read and those it did not over a window', () => {
    const readable = enter(1, 'BP_MI8', 'BP_MI8_C_2146067116', 0);
    const moved = `${at(2)}OnPossess(): Player=Alice ${IDS} NowSitsIn=BP_MI8`;
    const lines = Array.from({ length: 500 }, (_, i) => (i % 5 === 0 ? moved : readable));

    expect(feed(lines)).toEqual([{ family: 'possess', seen: 500, matched: 400 }]);
  });

  it('counts the vehicle health lines the detector can read', () => {
    const health = `${at(3)}TraceAndMessageClient(): BP_MI8_C_2146067116: 50.00 damage taken by causer BP_Hydra70_Proj2_C_2147383921 instigator (Online Ids: nullptr) INVALID health remaining 950.00`;
    const moved = `${at(3)}TraceAndMessageClient(): BP_MI8_C_2146067116 lost 50.00 to BP_Hydra70_Proj2_C_2147383921 damage taken by causer remaining 950.00`;
    const lines = [...Array.from({ length: 499 }, () => health), moved];

    expect(feed(lines)).toEqual([{ family: 'vehicle_health', seen: 500, matched: 499 }]);
  });

  it('ignores lines of other families and a chat message that quotes the call', () => {
    const chat = `[2026.09.27-11.16.01:000][252]LogSquad: ChatMessage: Alice: OnPossess() ${IDS} Pawn=BP_Tank`;
    const unrelated = `${at(4)}TraceAndMessageClient(): SQVehicleSeat::TakeDamage[PointDamage] BP_MI8_C_2146067116 for 960.000000 damage (type=BP_BasicHeatDamageType_C)`;

    expect(feed(Array.from({ length: 1000 }, (_, i) => (i % 2 ? chat : unrelated)))).toEqual([]);
  });

  it('reports a window of the size given to the canary and starts the next one from zero', () => {
    const reports: LineFamilyReport[] = [];
    const canary = new LineFamilyCanary((report) => reports.push(report), 3);

    for (const matched of [true, false, true, false, false, false])
      canary.record('possess', matched);

    expect(reports).toEqual([
      { family: 'possess', seen: 3, matched: 2 },
      { family: 'possess', seen: 3, matched: 0 },
    ]);
  });
});
