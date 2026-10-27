import { describe, expect, it } from 'vitest';
import { type CombatRecordCommand, parsePossess } from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import {
  HEALTHY_REPORT_INTERVAL_MS,
  LineFamilyCanary,
  type LineFamilyReport,
  looksLikePossessLine,
  looksLikeVehicleEnterLine,
  looksLikeVehicleExitLine,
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
 *
 * Hypothesis, not a fact: the `Asset Name` of a turret seat is the hull blueprint. No capture shows a
 * turret seat's `Asset Name` (the only real one is a helicopter exit) and squad-layer-manager labels its
 * turret enter line "constructed". The tests that feed a turret seat pin the parser's reading of that
 * hypothesis, and the `_Turret` test pins the fallback if the hypothesis is wrong.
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

  it('maps a turret blueprint in the Asset Name to its hull, should the game name the turret there', () => {
    const turretNamed = parsePossess(
      line(enter(1, 'BP_M60T_Turret_Desert', 'BP_M60T_Turret_Desert_C_2147476046', 1)),
    );
    const noToken = parsePossess(line(enter(1, 'BP_M1A2_Woodland', 'BP_M1A2_Woodland_C_1', 1)));

    expect(turretNamed).toMatchObject({ vehicle: 'BP_M60T_Desert', seat: 'BP_M60T_Desert#1' });
    expect(noToken?.vehicle).toBe('BP_M1A2_Woodland');
  });

  it('reads the actor of the FullPath of a seat line', () => {
    expect(parsePossess(line(enter(1, 'BP_MI8', 'BP_MI8_C_2146067116', 0)))?.seatActor).toBe(
      'BP_MI8_C_2146067116',
    );
    expect(parsePossess(line(HELI_EXIT))?.seatActor).toBe('BP_MI8_C_2146067116');
    expect(parsePossess(line(SOLDIER_POSSESS))?.seatActor).toBeNull();
  });

  it('drops only a `_Turret` token of the asset name, once, and never down to nothing', () => {
    // The names here are not vehicles of the client export, so the hull comes back as the raw pawn.
    const hullOf = (asset: string) => {
      const possess = parsePossess(line(enter(1, asset, 'BP_X_C_1', 1)));
      return possess?.vehicle ?? possess?.pawn ?? null;
    };

    expect(hullOf('BP_M60T_Turret_Desert')).toBe('BP_M60T_Desert');
    expect(hullOf('BP_Foo_Turret')).toBe('BP_Foo');
    expect(hullOf('BP_Turretmount_Desert')).toBe('BP_Turretmount_Desert');
    expect(hullOf('BP_A_Turret_B_Turret')).toBe('BP_A_B_Turret');
    expect(hullOf('_Turret')).toBe('_Turret');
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

    it('keeps the new vehicle when the stale exit names another vehicle of the same type and seat number', () => {
      const lines = [
        enter(1, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476056', 0),
        enter(5, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476999', 0),
        exit(5, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476056', 0),
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual(['BP_M60T_Desert']);
    });

    it('keeps the new vehicle when the stale exit names another turret of the same type and seat number', () => {
      const lines = [
        enter(1, 'BP_M60T_Desert', 'BP_M60T_Turret_Desert_C_2147476046', 1),
        enter(5, 'BP_M60T_Desert', 'BP_M60T_Turret_Desert_C_2147476999', 1),
        exit(5, 'BP_M60T_Desert', 'BP_M60T_Turret_Desert_C_2147476046', 1),
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual(['BP_M60T_Desert']);
    });

    it('honours the exit of a seat whose enter names the turret actor and the exit the hull actor', () => {
      // Two actors of one vehicle carry different instance numbers, so only lines that name the same
      // kind of actor can be compared by instance. Unverified: no capture shows both lines of one seat.
      const lines = [
        enter(1, 'BP_M60T_Desert', 'BP_M60T_Turret_Desert_C_2147476046', 1),
        exit(9, 'BP_M60T_Desert', 'BP_M60T_Desert_C_2147476056', 1),
        KILL_AS_ALICE,
      ];

      expect(attackerVehicles(lines)).toEqual([null]);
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

    // Unverified assumption until a Training capture (#224): a vehicle entry logs `OnPossess(...Entered
    // Vehicle...)` before the plain `OnUnPossess(PC=...)` of the soldier pawn, the order the docs
    // describe for exits. Without the grace, that unpossess would clear the stay at once.
    describe('plain unpossess of the soldier pawn right after the entry', () => {
      const plainUnpossess = (second: number) => `${at(second)}OnUnPossess(): PC=Alice ${IDS}`;

      it('keeps the vehicle when the plain unpossess comes within the same second as the entry', () => {
        const lines = [
          SOLDIER_POSSESS,
          enter(5, 'BP_M1A2_Woodland', 'BP_M1A2_Woodland_C_2147476056', 0),
          KILL_AS_ALICE,
          plainUnpossess(5),
          KILL_AS_ALICE,
        ];

        expect(attackerVehicles(lines)).toEqual(['BP_M1A2_Woodland', 'BP_M1A2_Woodland']);
      });

      it('keeps the vehicle when the plain unpossess comes first, as it already did', () => {
        const lines = [
          SOLDIER_POSSESS,
          plainUnpossess(5),
          enter(5, 'BP_M1A2_Woodland', 'BP_M1A2_Woodland_C_2147476056', 0),
          KILL_AS_ALICE,
        ];

        expect(attackerVehicles(lines)).toEqual(['BP_M1A2_Woodland']);
      });

      it('clears the stay on a plain unpossess that comes later than that second', () => {
        const lines = [
          enter(5, 'BP_M1A2_Woodland', 'BP_M1A2_Woodland_C_2147476056', 0),
          `[2026.09.27-11.16.06:884][260]LogSquadTrace: [DedicatedServer]OnUnPossess(): PC=Alice ${IDS}`,
          KILL_AS_ALICE,
        ];

        expect(attackerVehicles(lines)).toEqual([null]);
      });

      it('still clears the stay on a soldier possess in the same second as the entry', () => {
        const soldierPossessNow = `${at(5)}ASQPlayerController::OnPossess(): PC=Alice ${IDS} Pawn=BP_Soldier_RU_SL_Pilot_C_2146068204 FullPath=BP_Soldier_RU_SL_Pilot_C /Game/x:PersistentLevel.BP_Soldier_RU_SL_Pilot_C_2146068204`;
        const lines = [
          enter(5, 'BP_M1A2_Woodland', 'BP_M1A2_Woodland_C_2147476056', 0),
          soldierPossessNow,
          KILL_AS_ALICE,
        ];

        expect(attackerVehicles(lines)).toEqual([null]);
      });

      it('lets a later plain unpossess clear the stay after the grace one was ignored', () => {
        const lines = [
          enter(5, 'BP_M1A2_Woodland', 'BP_M1A2_Woodland_C_2147476056', 0),
          plainUnpossess(5),
          KILL_AS_ALICE,
          plainUnpossess(9),
          KILL_AS_ALICE,
        ];

        expect(attackerVehicles(lines)).toEqual(['BP_M1A2_Woodland', null]);
      });
    });
  });
});

describe('LineFamilyCanary (#181, #193)', () => {
  const feed = (
    lines: string[],
    options: { now?: () => number; onVehicle?: (command: unknown) => void } = {},
  ): LineFamilyReport[] => {
    const reports: LineFamilyReport[] = [];
    const ingestor = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      onCombat: () => undefined,
      onVehicle: options.onVehicle ?? (() => undefined),
      onLineFamily: (report) => reports.push(report),
      ...(options.now ? { now: options.now } : {}),
    });
    for (const raw of lines) ingestor.ingest(raw);
    return reports;
  };
  const repeat = (count: number, make: (index: number) => string) =>
    Array.from({ length: count }, (_, index) => make(index));

  const readableSeat = enter(1, 'BP_MI8', 'BP_MI8_C_2146067116', 0);
  const readableExit = exit(3, 'BP_MI8', 'BP_MI8_C_2146067116', 0);
  // The Asset Name format moved: the pawn-class fallback still reads the line and returns the turret actor.
  const movedSeat = `${at(2)}OnPossess(): PC=Alice ${IDS} Entered Vehicle Pawn=BP_M60T_Turret_Desert_C_1 (Vehicle = BP_M60T_Desert_C) FullPath=BP_M60T_Desert_C ${MAP}:PersistentLevel.BP_M60T_Turret_Desert_C_1 Seat Number=1`;
  const movedExit = `${at(3)}OnUnPossess(): PC=Alice ${IDS} Exited Vehicle Pawn=Alice (Vehicle=BP_M60T_Desert_C) FullPath=BP_M60T_Desert_C ${MAP}:PersistentLevel.BP_M60T_Turret_Desert_C_1 Seat Number=1`;
  // Only the Enter line moved: the reviewer's scenario of a half-broken pair.
  const brokenEnter = readableSeat.replace('(Asset Name = BP_MI8_C)', '(Blueprint = BP_MI8_C)');
  const noSeatNumberEnter = readableSeat.replace('Seat Number=0', 'SeatNum=0');
  const noSeatNumberExit = readableExit.replace('Seat Number=0', 'SeatNum=0');
  const movedPossess = `${at(2)}OnPossess(): Player=Alice ${IDS} NowSitsIn=BP_MI8`;

  it('keeps a seat line out of the possess family', () => {
    expect(looksLikePossessLine(line(readableSeat))).toBe(false);
    expect(looksLikePossessLine(line(readableExit))).toBe(false);
    expect(looksLikeVehicleEnterLine(line(readableSeat))).toBe(true);
    expect(looksLikeVehicleExitLine(line(readableSeat))).toBe(false);
    expect(looksLikeVehicleExitLine(line(readableExit))).toBe(true);
    expect(looksLikePossessLine(line(SOLDIER_POSSESS))).toBe(true);
    expect(looksLikeVehicleEnterLine(line(SOLDIER_POSSESS))).toBe(false);
  });

  describe('seat lines', () => {
    it('warns about Enter lines that break alone, however healthy the Exit lines beside them are', () => {
      const lines = repeat(50, (index) => (index % 2 === 0 ? brokenEnter : readableExit));

      expect(feed(lines)).toEqual([
        { family: 'vehicle_seat_enter', seen: 25, matched: 0 },
        { family: 'vehicle_seat_exit', seen: 25, matched: 25 },
      ]);
    });

    it('warns about Exit lines that break alone', () => {
      const lines = repeat(50, (index) => (index % 2 === 0 ? readableSeat : movedExit));

      expect(feed(lines)).toEqual([
        { family: 'vehicle_seat_enter', seen: 25, matched: 25 },
        { family: 'vehicle_seat_exit', seen: 25, matched: 0 },
      ]);
    });

    it('counts the seat lines the Asset Name rules read, not those only the pawn fallback reads', () => {
      const lines = repeat(25, (index) => (index % 5 === 0 ? movedSeat : readableSeat));

      expect(feed(lines)).toEqual([{ family: 'vehicle_seat_enter', seen: 25, matched: 20 }]);
    });

    it('reports unread seat lines among soldier possess lines (the blind spot of one possess family)', () => {
      const lines = repeat(500, (index) => (index % 10 === 0 ? movedSeat : SOLDIER_POSSESS));

      expect(feed(lines)).toEqual([
        { family: 'vehicle_seat_enter', seen: 25, matched: 0 },
        { family: 'vehicle_seat_enter', seen: 25, matched: 0 },
      ]);
    });

    it('keeps a handful of moved seat lines out of the possess count and waits for a full window of them', () => {
      const lines = repeat(500, (index) => (index < 20 ? movedSeat : SOLDIER_POSSESS));

      expect(feed(lines)).toEqual([]);
    });

    it('counts a seat line without a readable seat number as unread, Enter and Exit alike', () => {
      expect(feed(repeat(25, () => noSeatNumberEnter))).toEqual([
        { family: 'vehicle_seat_enter', seen: 25, matched: 0 },
      ]);
      expect(feed(repeat(25, () => noSeatNumberExit))).toEqual([
        { family: 'vehicle_seat_exit', seen: 25, matched: 0 },
      ]);
    });

    it('does not see a seat line that left the category, which is the limit of the canary', () => {
      const otherCategory = readableSeat.replace('LogSquadTrace', 'LogSquadVehicle');

      expect(feed(repeat(1000, () => otherCategory))).toEqual([]);
    });

    it('counts a renamed verb (`Boarded Vehicle`) only in the possess family, diluted by the soldier lines', () => {
      const boarded = readableSeat.replace('Entered Vehicle', 'Boarded Vehicle');
      const lines = repeat(500, (index) => (index < 20 ? boarded : SOLDIER_POSSESS));

      expect(feed(lines)).toEqual([{ family: 'possess', seen: 500, matched: 480 }]);
    });

    it('reads a renamed exit verb (`Left Vehicle`) as a plain unpossess, so nothing warns', () => {
      const left = readableExit.replace('Exited Vehicle', 'Left Vehicle');

      expect(feed(repeat(500, () => left))).toEqual([
        { family: 'possess', seen: 500, matched: 500 },
      ]);
    });
  });

  it('counts the possess lines that are not seat lines in their own family', () => {
    const lines = repeat(500, (index) => (index % 5 === 0 ? movedPossess : SOLDIER_POSSESS));

    expect(feed(lines)).toEqual([{ family: 'possess', seen: 500, matched: 400 }]);
  });

  describe('vehicle health lines', () => {
    const victim = 'BP_MI8_C_2146067116';
    const ids = `(Online Ids: Alice) EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}`;
    const uncrewedHealth = `${at(3)}TraceAndMessageClient(): ${victim}: 50.00 damage taken by causer BP_Hydra70_Proj2_C_2147383921 instigator ${ids} health remaining 950.00`;
    const crewedHealth = `${at(3)}TraceAndMessageClient(): Pilot Name: 960.00 damage taken by causer BP_Hydra70_Proj2_C_2147383921 instigator ${ids} health remaining -130.00`;
    const takeDamage = `${at(3)}TraceAndMessageClient(): SQVehicleSeat::TakeDamage[PointDamage] ${victim} for 960.000000 damage (type=BP_BasicHeatDamageType_C)`;
    const movedTakeDamage = takeDamage.replace('SQVehicleSeat::', 'SQVehicleSeatX::');

    it('counts the empty-vehicle health lines the detector can read', () => {
      const moved = `${at(3)}TraceAndMessageClient(): ${victim} lost 50.00 to BP_Hydra70_Proj2_C_2147383921 damage taken by causer remaining 950.00`;
      const lines = [...repeat(499, () => uncrewedHealth), moved];

      expect(feed(lines)).toEqual([{ family: 'vehicle_health', seen: 500, matched: 499 }]);
    });

    it('stays quiet about vehicles nobody sits in: no occupant is a healthy case, not an unread line', () => {
      const reports = feed(repeat(1500, () => uncrewedHealth));

      expect(reports).toEqual([{ family: 'vehicle_health', seen: 500, matched: 500 }]);
    });

    it('reports a crewed hit whose TakeDamage line moved, as the reviewer scenario of 500 lines read and nothing destroyed', () => {
      const destroyed: unknown[] = [];
      const lines = repeat(500, (index) => (index % 2 === 0 ? movedTakeDamage : crewedHealth));

      const reports = feed(lines, { onVehicle: (command) => destroyed.push(command) });

      expect(destroyed).toEqual([]);
      expect(reports).toHaveLength(10);
      expect(reports.every((r) => r.family === 'vehicle_crewed_hit' && r.matched === 0)).toBe(true);
    });

    it('reports a crewed hit whose TakeDamage line is gone altogether', () => {
      expect(feed(repeat(50, () => crewedHealth))).toEqual([
        { family: 'vehicle_crewed_hit', seen: 50, matched: 0 },
      ]);
    });

    it('counts a crewed hit as read when its health line found the actor, and the destruction follows', () => {
      const destroyed: unknown[] = [];
      const lines = repeat(100, (index) => (index % 2 === 0 ? takeDamage : crewedHealth));

      const reports = feed(lines, { onVehicle: (command) => destroyed.push(command) });

      expect(reports).toEqual([{ family: 'vehicle_crewed_hit', seen: 50, matched: 50 }]);
      expect(destroyed).toHaveLength(1);
    });

    it('does not mix empty and crewed vehicles: unresolved crewed hits do not hide behind empty ones', () => {
      const lines = repeat(550, (index) => (index < 500 ? uncrewedHealth : crewedHealth));

      expect(feed(lines)).toEqual([
        { family: 'vehicle_health', seen: 500, matched: 500 },
        { family: 'vehicle_crewed_hit', seen: 50, matched: 0 },
      ]);
    });

    it('counts a health line under the ASQVehicleSeat:: prefix but ignores other prefixes', () => {
      const seatPrefixed = uncrewedHealth.replace(
        '[DedicatedServer]',
        '[DedicatedServer]ASQVehicleSeat::',
      );
      const otherPrefix = uncrewedHealth.replace(
        '[DedicatedServer]',
        '[DedicatedServer]ASQSoldier::',
      );

      expect(feed(repeat(500, (index) => (index % 2 ? otherPrefix : seatPrefixed)))).toEqual([]);
      expect(feed(repeat(1000, (index) => (index % 2 ? otherPrefix : seatPrefixed)))).toEqual([
        { family: 'vehicle_health', seen: 500, matched: 500 },
      ]);
    });

    it('does not see a health line without the damage phrase, which is the limit of the canary', () => {
      const rephrased = uncrewedHealth.replace('damage taken by causer', 'damage received from');

      expect(feed(repeat(1000, () => rephrased))).toEqual([]);
    });

    it('sees an empty-vehicle health line that moved to another vehicle class prefix', () => {
      const reprefixed = uncrewedHealth.replace(
        '[DedicatedServer]',
        '[DedicatedServer]ASQVehicle::',
      );

      expect(feed(repeat(500, () => reprefixed))).toEqual([
        { family: 'vehicle_health', seen: 500, matched: 0 },
      ]);
    });

    describe('crewed hits whose health line no rule reads (reviewer probes)', () => {
      const stamp = (offsetMs: number) => {
        const date = new Date(Date.UTC(2026, 8, 27, 12, 0, 0, 0) + offsetMs);
        const two = (value: number) => String(value).padStart(2, '0');
        const clock = `${two(date.getUTCHours())}.${two(date.getUTCMinutes())}.${two(date.getUTCSeconds())}`;
        const millis = String(date.getUTCMilliseconds()).padStart(3, '0');
        return `[2026.09.27-${clock}:${millis}][300]LogSquadTrace: [DedicatedServer]`;
      };
      const seatHit = (offsetMs: number, actor: string, damage: number, prefix = '') =>
        `${stamp(offsetMs)}${prefix}TraceAndMessageClient(): SQVehicleSeat::TakeDamage[PointDamage] ${actor} for ${damage.toFixed(6)} damage (type=BP_BasicHeatDamageType_C)`;
      const crewedHealth = (
        offsetMs: number,
        subject: string,
        damage: number,
        options: { prefix?: string; phrase?: string } = {},
      ) =>
        `${stamp(offsetMs)}${options.prefix ?? ''}TraceAndMessageClient(): ${subject}: ${damage.toFixed(2)} damage ${options.phrase ?? 'taken by causer'} BP_Hydra70_Proj2_C_2147383921 instigator ${ids} health remaining -130.00`;
      const actorOf = (index: number) => `BP_UH60_TLF_PKM_C_${2147000000 + index}`;
      const pairs = (count: number, health: (offsetMs: number) => string) =>
        Array.from({ length: count }, (_, index) => [
          seatHit(index * 2000, actorOf(index), 960),
          health(index * 2000),
        ]).flat();
      const warnings = (reports: LineFamilyReport[], family: string) =>
        reports.filter((report) => report.family === family && report.matched < report.seen);

      it('reports 2000 crewed pairs whose health line was reworded, with no vehicle destroyed', () => {
        const destroyed: unknown[] = [];
        const lines = pairs(2000, (offsetMs) =>
          crewedHealth(offsetMs, 'Pilot Name', 960, { phrase: 'received from' }),
        );

        const reports = feed(lines, { onVehicle: (command) => destroyed.push(command) });

        expect(destroyed).toEqual([]);
        // 1999 of the 2000 TakeDamage lines are judged: the last still waits for its health line.
        expect(warnings(reports, 'vehicle_crewed_hit')).toHaveLength(39);
        expect(reports.every((report) => report.matched === 0)).toBe(true);
      });

      it('reports 2000 crewed pairs whose health line carries the ASQVehicle:: prefix', () => {
        const destroyed: unknown[] = [];
        const lines = pairs(2000, (offsetMs) =>
          crewedHealth(offsetMs, 'Pilot Name', 960, { prefix: 'ASQVehicle::' }),
        );

        const reports = feed(lines, { onVehicle: (command) => destroyed.push(command) });

        expect(destroyed).toEqual([]);
        // 1999 of the 2000 TakeDamage lines are judged: the last still waits for its health line.
        expect(warnings(reports, 'vehicle_crewed_hit')).toHaveLength(39);
        expect(warnings(reports, 'vehicle_health')).toHaveLength(4);
      });

      it('counts a read TakeDamage line as seen and as matched once a readable health line follows', () => {
        const lines = pairs(25, (offsetMs) => crewedHealth(offsetMs + 40, 'Pilot Name', 960));

        expect(feed(lines)).toEqual([{ family: 'vehicle_crewed_hit', seen: 50, matched: 50 }]);
      });

      it('does not count a TakeDamage line as matched when the next health line comes a second late', () => {
        const lines = pairs(50, (offsetMs) => crewedHealth(offsetMs + 1500, 'Pilot Name', 960));

        const reports = feed(lines);

        expect(warnings(reports, 'vehicle_crewed_hit').length).toBeGreaterThan(0);
        expect(reports[0]).toMatchObject({ family: 'vehicle_crewed_hit', matched: 0 });
      });

      it('counts a crewed hit whose health line has another damage than its TakeDamage line as half read', () => {
        const lines = Array.from({ length: 25 }, (_, index) => [
          seatHit(index * 2000, actorOf(index), 960),
          crewedHealth(index * 2000, 'Pilot Name', 100),
        ]).flat();

        expect(feed(lines)).toEqual([{ family: 'vehicle_crewed_hit', seen: 50, matched: 25 }]);
      });

      it('judges the oldest waiting TakeDamage lines as unread once more than 32 wait in one tick', () => {
        const lines = Array.from({ length: 82 }, (_, index) =>
          seatHit(0, actorOf(index), 960 + index),
        );

        expect(feed(lines)).toEqual([{ family: 'vehicle_crewed_hit', seen: 50, matched: 0 }]);
      });

      it('gives no warning for a seeded 70/30 mix of single-seat and two-seat hits', () => {
        let seed = 20261026;
        const random = () => {
          seed = (seed * 1664525 + 1013904223) % 4294967296;
          return seed / 4294967296;
        };
        const turret = (index: number) => `BP_M60T_Turret_Desert_C_${2147476000 + index}`;
        const lines: string[] = [];
        for (let index = 0; index < 3000; index += 1) {
          const offsetMs = index * 5000;
          const hull = actorOf(index);
          const damage = 100 + (index % 700);
          const roll = random();
          if (roll < 0.7) {
            lines.push(seatHit(offsetMs, hull, damage), crewedHealth(offsetMs, 'Driver', damage));
          } else {
            const turretDamage = damage * 10 + 0.5;
            lines.push(
              seatHit(offsetMs, turret(index), turretDamage),
              seatHit(offsetMs, hull, damage),
              crewedHealth(offsetMs, 'Driver', damage),
            );
            if (random() < 0.5) lines.push(crewedHealth(offsetMs, 'Gunner', turretDamage));
          }
          if (random() < 0.2) {
            lines.push(crewedHealth(offsetMs + 10, `BP_Jeep_C_${index}`, 50));
          }
        }

        const reports = feed(lines);

        expect(reports.length).toBeGreaterThan(0);
        expect(reports.filter((report) => report.matched < report.seen)).toEqual([]);
      });

      it('gives no warning when every pair is the SquadTS 2025-02-13 shape, both lines behind ASQVehicleSeat::', () => {
        const destroyed: unknown[] = [];
        const lines = pairs(60, (offsetMs) =>
          crewedHealth(offsetMs, 'Pilot Name', 960, { prefix: 'ASQVehicleSeat::' }),
        ).map((raw, index) =>
          index % 2 === 0
            ? raw.replace('[DedicatedServer]', '[DedicatedServer]ASQVehicleSeat::')
            : raw,
        );

        const reports = feed(lines, { onVehicle: (command) => destroyed.push(command) });

        expect(destroyed).toHaveLength(60);
        expect(reports).toEqual([{ family: 'vehicle_crewed_hit', seen: 50, matched: 50 }]);
      });
    });
  });

  it('ignores lines of other families and a chat message that quotes the call', () => {
    const chat = `[2026.09.27-11.16.01:000][252]LogSquad: ChatMessage: Alice: OnPossess() ${IDS} Entered Vehicle Pawn=BP_Tank`;
    const unrelated = `${at(4)}TraceAndMessageClient(): SQSoldier::TakeDamage[PointDamage] BP_MI8_C_2146067116 for 960.000000 damage (type=BP_BasicHeatDamageType_C)`;

    expect(feed(repeat(1000, (index) => (index % 2 ? chat : unrelated)))).toEqual([]);
  });

  describe('names that quote a call', () => {
    const hostileWound = `[2026.09.27-11.16.01:883][252]LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:OnPossess() OnUnPossess() Bob KillingDamage=-100.000000 from BP_PlayerController_C_1 ${IDS_OPEN} | Contoller ID: BP_PlayerController_C_1) caused by BP_PKM_C_2147403106`;
    const hostileDamage = `[2026.09.27-11.16.01:883][252]LogSquad: Player:OnUnPossess(): Bob ActualDamage=10.000000 from OnPossess() Alice ${IDS_OPEN} | Player Controller ID: BP_PlayerController_C_1)caused by BP_PKM_C_2147403106`;
    const quotingSoldier = SOLDIER_POSSESS.replace(
      'PC=Alice',
      'PC=Alice Entered Vehicle Exited Vehicle',
    );

    it('does not count a wound or damage line as a possess line because of a name', () => {
      const lines = repeat(1500, (index) => (index % 2 === 0 ? hostileWound : hostileDamage));

      expect(feed(lines)).toEqual([]);
    });

    it('does not count a soldier possess whose name says "Entered Vehicle" as a seat line', () => {
      expect(looksLikeVehicleEnterLine(line(quotingSoldier))).toBe(false);
      expect(looksLikeVehicleExitLine(line(quotingSoldier))).toBe(false);
      expect(feed(repeat(500, () => quotingSoldier))).toEqual([
        { family: 'possess', seen: 500, matched: 500 },
      ]);
    });

    it('still counts the possess call behind a moved class prefix', () => {
      const reprefixed = SOLDIER_POSSESS.replace('ASQPlayerController::', 'ASQPlayerControllerX::');

      expect(looksLikePossessLine(line(reprefixed))).toBe(true);
    });
  });

  describe('cadence', () => {
    const windows = {
      possess: 3,
      vehicle_seat_enter: 3,
      vehicle_seat_exit: 3,
      vehicle_health: 3,
      vehicle_crewed_hit: 3,
    };

    it('reports every window that has an unread line and starts the next one from zero', () => {
      const reports: LineFamilyReport[] = [];
      const canary = new LineFamilyCanary((report) => reports.push(report), windows);

      for (const matched of [true, false, true, false, false, false])
        canary.record('possess', matched);

      expect(reports).toEqual([
        { family: 'possess', seen: 3, matched: 2 },
        { family: 'possess', seen: 3, matched: 0 },
      ]);
    });

    it('reports a fully read window once per hour per family, the first one at once', () => {
      const reports: LineFamilyReport[] = [];
      let nowMs = 1_000;
      const canary = new LineFamilyCanary(
        (report) => reports.push(report),
        windows,
        () => nowMs,
      );
      const healthyWindow = (family: 'possess' | 'vehicle_seat_enter') => {
        for (let i = 0; i < 3; i += 1) canary.record(family, true);
      };

      healthyWindow('possess');
      nowMs += HEALTHY_REPORT_INTERVAL_MS - 1;
      healthyWindow('possess');
      healthyWindow('vehicle_seat_enter');
      nowMs += 1;
      healthyWindow('possess');

      expect(reports).toEqual([
        { family: 'possess', seen: 3, matched: 3 },
        { family: 'vehicle_seat_enter', seen: 3, matched: 3 },
        { family: 'possess', seen: 3, matched: 3 },
      ]);
    });

    it('reports the first healthy window after an unhealthy one at once, as a recovery', () => {
      const reports: LineFamilyReport[] = [];
      let nowMs = 1_000;
      const canary = new LineFamilyCanary(
        (report) => reports.push(report),
        windows,
        () => nowMs,
      );
      const window = (matched: boolean) => {
        for (let i = 0; i < 3; i += 1) canary.record('possess', matched);
      };

      window(true);
      nowMs += 1_000;
      window(false);
      nowMs += 1_000;
      window(true);
      nowMs += 1_000;
      window(true);
      nowMs += 1_000;
      window(false);
      nowMs += 1_000;
      window(true);

      expect(reports).toEqual([
        { family: 'possess', seen: 3, matched: 3 },
        { family: 'possess', seen: 3, matched: 0 },
        { family: 'possess', seen: 3, matched: 3, recovered: true },
        { family: 'possess', seen: 3, matched: 0 },
        { family: 'possess', seen: 3, matched: 3, recovered: true },
      ]);
    });

    it('does not mix up the recovery of one family with another', () => {
      const reports: LineFamilyReport[] = [];
      const canary = new LineFamilyCanary(
        (report) => reports.push(report),
        windows,
        () => 1_000,
      );
      for (let i = 0; i < 3; i += 1) canary.record('possess', true);
      for (let i = 0; i < 3; i += 1) canary.record('vehicle_seat_enter', false);
      for (let i = 0; i < 3; i += 1) canary.record('possess', true);

      expect(reports).toEqual([
        { family: 'possess', seen: 3, matched: 3 },
        { family: 'vehicle_seat_enter', seen: 3, matched: 0 },
      ]);
    });

    it('takes the clock of the LogIngestor, so the hourly cadence is deterministic through the wiring', () => {
      const reports: LineFamilyReport[] = [];
      let nowMs = 5_000;
      const ingestor = new LogIngestor({
        serverId: SERVER_ID,
        beaconPort: 15000,
        onCombat: () => undefined,
        onLineFamily: (report) => reports.push(report),
        now: () => nowMs,
      });
      const healthyWindow = () => {
        for (let i = 0; i < 25; i += 1) ingestor.ingest(readableSeat);
      };

      healthyWindow();
      nowMs += HEALTHY_REPORT_INTERVAL_MS - 1;
      healthyWindow();
      expect(reports).toHaveLength(1);

      nowMs += 1;
      healthyWindow();
      expect(reports).toEqual([
        { family: 'vehicle_seat_enter', seen: 25, matched: 25 },
        { family: 'vehicle_seat_enter', seen: 25, matched: 25 },
      ]);
    });
  });
});
