import { describe, expect, it } from 'vitest';
import {
  type CombatRecordCommand,
  parsePossess,
  type VehicleRecordCommand,
} from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';

/**
 * Regression for #288: the possess rule stored every pawn that is not a soldier as the vehicle the
 * player sits in, so a mortar base plate, a tripod machine gun or a pawn the client export does not
 * name as a vehicle reached `attacker_vehicle`. A pawn is a vehicle only when the client export
 * (`vehicles.tsv`, build 26005399) names it as a vehicle blueprint or a turret pawn; any other
 * non-soldier pawn stays out of `attacker_vehicle` and is kept raw as `attackerPawn`.
 *
 * The deployable pawn name is the one the dev stand's log carries (12 such classes, 237 stored rows).
 */

const SERVER_ID = '00000000-0000-7000-8000-000000000abc';
const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';
const IDS = `(Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM})`;

const at = (second: number) =>
  `[2026.07.05-12.19.${String(second).padStart(2, '0')}:000][390]LogSquadTrace: [DedicatedServer]`;

const possess = (second: number, pawn: string) =>
  `${at(second)}OnPossess(): PC=AttackerAlice ${IDS} Pawn=${pawn} FullPath=${pawn} /Game/Maps/Harju.Harju:PersistentLevel.${pawn}`;

const enterVehicle = (second: number, hull: string, pawn: string) =>
  `${at(second)}OnPossess(): PC=AttackerAlice ${IDS} Entered Vehicle Pawn=${pawn} (Asset Name = ${hull}_C) FullPath=${hull}_C /Game/Maps/Harju.Harju:PersistentLevel.${pawn} Seat Number=0`;

const unpossess = (second: number) => `${at(second)}OnUnPossess(): PC=AttackerAlice ${IDS}`;

const DEPLOYABLE_PAWN =
  'SQDeployableChildActor_GEN_VARIABLE_BP_PP87Mortar_Baseplate_C_CAT_C_2147481000';
const kill = (second: number) =>
  `${at(second)}ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice ${IDS} caused by BP_PKM_C_2147403106`;
const vehicleKill = (second: number) =>
  `${at(second)}TraceAndMessageClient(): BP_T72B3_C_2147480000: 2500.00 damage taken by causer BP_Projectile_HEAT_C_2147480001 instigator (Online Ids: AttackerAlice) EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} health remaining -50.00`;

function harness() {
  const combat: CombatRecordCommand[] = [];
  const vehicle: VehicleRecordCommand[] = [];
  const ingestor = new LogIngestor({
    serverId: SERVER_ID,
    beaconPort: 15000,
    onCombat: (command) => combat.push(command),
    onVehicle: (command) => vehicle.push(command),
  });
  return { ingestor, combat, vehicle };
}

describe('a pawn that is not a vehicle of the client export (#288)', () => {
  it.each([
    ['a deployable', DEPLOYABLE_PAWN, DEPLOYABLE_PAWN.replace(/_C_\d+$/, '')],
    ['an emplacement', 'BP_EmplacedDshk_Tripod_C_2147481001', 'BP_EmplacedDshk_Tripod'],
    ['a pawn the export does not list', 'BP_ZU23Vehicle_Base_C_2147481002', 'BP_ZU23Vehicle_Base'],
  ])('%s possess does not become the attacker vehicle', (_name, pawn, storedPawn) => {
    const { ingestor, combat } = harness();
    ingestor.ingest(possess(1, pawn));
    ingestor.ingest(kill(5));

    expect(combat).toHaveLength(1);
    expect(combat[0]!.attackerVehicle).toBeNull();
    expect(combat[0]!.attackerPawn).toBe(storedPawn);
  });

  it('keeps the raw pawn on a vehicle_destroyed command too', () => {
    const { ingestor, vehicle } = harness();
    ingestor.ingest(possess(1, DEPLOYABLE_PAWN));
    ingestor.ingest(vehicleKill(5));

    expect(vehicle).toHaveLength(1);
    expect(vehicle[0]!.attackerVehicle).toBeNull();
    expect(vehicle[0]!.attackerPawn).toContain('SQDeployableChildActor_');
  });

  it('forgets the pawn when the player takes a soldier pawn again', () => {
    const { ingestor, combat } = harness();
    ingestor.ingest(possess(1, DEPLOYABLE_PAWN));
    ingestor.ingest(possess(3, 'BP_Soldier_RU_Rifleman_C_2147481003'));
    ingestor.ingest(kill(5));

    expect(combat[0]!.attackerVehicle).toBeNull();
    expect(combat[0]!.attackerPawn).toBeNull();
  });

  it('forgets the pawn on the plain unpossess that ends the stay', () => {
    const { ingestor, combat } = harness();
    ingestor.ingest(possess(1, DEPLOYABLE_PAWN));
    ingestor.ingest(unpossess(10));
    ingestor.ingest(kill(15));

    expect(combat[0]!.attackerPawn).toBeNull();
  });

  it('does not take an Entered Vehicle hull the export does not name as a vehicle', () => {
    const { ingestor, combat } = harness();
    ingestor.ingest(
      enterVehicle(1, 'BP_EmplacedDshk_Tripod', 'BP_EmplacedDshk_Tripod_C_2147481001'),
    );
    ingestor.ingest(kill(5));

    expect(combat[0]!.attackerVehicle).toBeNull();
    expect(combat[0]!.attackerPawn).toBe('BP_EmplacedDshk_Tripod');
  });

  it('reads the pawn on the parsed possess line', () => {
    const line = parseLine(possess(1, DEPLOYABLE_PAWN));
    if (!line) throw new Error('fixture did not parse');

    expect(parsePossess(line)).toMatchObject({
      vehicle: null,
      pawn: expect.stringContaining('SQDeployable'),
    });
  });
});

describe('a pawn that is a vehicle of the client export still sets the attacker vehicle (#288)', () => {
  it.each([
    ['a hull', 'BP_BTR80_RUS_C_2147481000', 'BP_BTR80_RUS'],
    ['a paired turret pawn', 'BP_M1A2_Turret_Woodland_C_2147403105', 'BP_M1A2_Turret_Woodland'],
    ['an unpaired turret pawn', 'BP_Tigr_Kord_Turret_C_2147403106', 'BP_Tigr_Kord_Turret'],
  ])('%s possess', (_name, pawn, storedVehicle) => {
    const { ingestor, combat } = harness();
    ingestor.ingest(possess(1, pawn));
    ingestor.ingest(kill(5));

    expect(combat[0]!.attackerVehicle).toBe(storedVehicle);
    expect(combat[0]!.attackerPawn).toBeNull();
  });

  it('an Entered Vehicle hull of the export', () => {
    const { ingestor, combat } = harness();
    ingestor.ingest(enterVehicle(1, 'BP_M1A2_Woodland', 'BP_M1A2_Turret_Woodland_C_2147403105'));
    ingestor.ingest(kill(5));

    expect(combat[0]!.attackerVehicle).toBe('BP_M1A2_Woodland');
    expect(combat[0]!.attackerPawn).toBeNull();
  });
});
