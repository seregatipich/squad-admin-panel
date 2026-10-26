import { describe, expect, it } from 'vitest';
import type {
  CombatRecordCommand,
  VehicleRecordCommand,
} from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';

const SERVER_ID = '00000000-0000-7000-8000-000000000abc';
const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';
const BOB_EOS = '0002bbbb0002bbbb0002bbbb0002bbbb';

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

const POSSESS_VEHICLE = `[2026.07.05-12.19.00:000][390]LogSquad: OnPossess(): PC=AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}) Pawn=BP_BRDM2_Woodland_C_2147481000`;
const UNPOSSESS = `[2026.07.05-12.19.20:000][392]LogSquad: OnUnPossess(): PC=AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM})`;
const TURRET_KILL = `[2026.07.05-12.20.00:000][400]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}) caused by BP_BRDM2_Coax_C`;
const VEHICLE_KILL = `[2026.07.05-12.20.05:000][405]LogSquadTrace: [DedicatedServer]TraceAndMessageClient(): BP_T72B3_C_2147480000: 2500.00 damage taken by causer BP_Projectile_HEAT_C_2147480001 instigator (Online Ids: AttackerAlice) EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} health remaining -50.00`;
const VEHICLE_FIRE_DEATH = `[2026.07.05-12.20.10:000][410]LogSquadTrace: [DedicatedServer]TraceAndMessageClient(): BP_Kraz_6322_Logi_C_2147480020: 80.00 damage taken by causer BP_FireDamage_C_2147480021 instigator (Online Ids: nullptr) INVALID health remaining -10.00`;

describe('LogIngestor vehicle wiring', () => {
  it('fills attacker_vehicle on a player kill fired from a possessed vehicle turret', () => {
    const { ingestor, combat } = harness();
    ingestor.ingest(POSSESS_VEHICLE);
    ingestor.ingest(TURRET_KILL);
    expect(combat).toHaveLength(1);
    expect(combat[0]!.kind).toBe('combat_death');
    expect(combat[0]!.attackerVehicle).toBe('BP_BRDM2_Woodland');
  });

  it('clears attacker_vehicle once the attacker dismounts (unpossess)', () => {
    const { ingestor, combat } = harness();
    ingestor.ingest(POSSESS_VEHICLE);
    ingestor.ingest(UNPOSSESS);
    ingestor.ingest(TURRET_KILL);
    expect(combat[0]!.attackerVehicle).toBeNull();
  });

  it.each([
    [
      'the player disconnects',
      `[2026.07.05-12.19.30:000][0]LogNet: UChannel::Close: Sending CloseBunch. PC: BP_PlayerController_C_7, Owner: BP_PlayerController_C_7, UniqueId: RedpointEOS:${ALICE_EOS}`,
    ],
    [
      'a new game starts',
      '[2026.07.05-12.19.30:000][0]LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play',
    ],
    [
      'the server exits',
      '[2026.07.05-12.19.30:000][0]LogCore: FUnixPlatformMisc::RequestExit(bForce=false, ReturnCode=143)',
    ],
  ])('forgets the occupied vehicle when %s (#937)', (_name, resetLine) => {
    const { ingestor, combat } = harness();
    ingestor.ingest(POSSESS_VEHICLE);
    ingestor.ingest(resetLine);
    ingestor.ingest(TURRET_KILL);
    expect(combat[0]!.attackerVehicle).toBeNull();
  });

  it('emits a vehicle_destroyed command carrying the raw victim asset + attacker vehicle', () => {
    const { ingestor, vehicle } = harness();
    ingestor.ingest(POSSESS_VEHICLE);
    ingestor.ingest(VEHICLE_KILL);
    expect(vehicle).toHaveLength(1);
    expect(vehicle[0]!.kind).toBe('vehicle_destroyed');
    expect(vehicle[0]!.serverId).toBe(SERVER_ID);
    expect(vehicle[0]!.victimVehicle).toBe('BP_T72B3');
    expect(vehicle[0]!.attacker?.eosId).toBe(ALICE_EOS);
    expect(vehicle[0]!.attackerVehicle).toBe('BP_BRDM2_Woodland');
  });

  it('emits a destroyed vehicle with no attacker when fire or a collision finished it', () => {
    const { ingestor, vehicle, combat } = harness();
    ingestor.ingest(VEHICLE_FIRE_DEATH);
    expect(combat).toHaveLength(0);
    expect(vehicle).toHaveLength(1);
    expect(vehicle[0]!.kind).toBe('vehicle_destroyed');
    expect(vehicle[0]!.attacker).toBeNull();
    expect(vehicle[0]!.attackerVehicle).toBeNull();
    expect(vehicle[0]!.victimVehicle).toBe('BP_Kraz_6322_Logi');
  });

  it('does not treat a possess line as a combat or vehicle event', () => {
    const { ingestor, combat, vehicle } = harness();
    ingestor.ingest(POSSESS_VEHICLE);
    expect(combat).toHaveLength(0);
    expect(vehicle).toHaveLength(0);
  });

  it('keeps per-player vehicle state independent across attackers', () => {
    const { ingestor, combat } = harness();
    ingestor.ingest(POSSESS_VEHICLE);
    const bobKill = `[2026.07.05-12.21.00:000][420]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimCarol KillingDamage=-100.000000 from AttackerBob (Online IDs: EOS: ${BOB_EOS}) caused by BP_AK74_C`;
    ingestor.ingest(bobKill);
    expect(combat[0]!.attackerVehicle).toBeNull();
  });
});
