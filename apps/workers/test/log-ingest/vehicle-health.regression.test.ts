import { describe, expect, it } from 'vitest';
import type { ParsedVehicleEvent } from '../../src/log-ingest/parser/combat.js';
import { parseLine } from '../../src/log-ingest/parser/patterns.js';
import { VehicleDestroyDetector } from '../../src/log-ingest/parser/vehicle-health.js';

/**
 * Regression for #193: the vehicle rules matched only invented lines, so `victim_vehicle` was never
 * filled. The lines below have the shapes public Squad log captures show (squad-layer-manager
 * `destruction.models.test.ts` from 2026-09-27, SquadTS `heli-crash-broadcast.test.ts` from
 * 2025-02-13); names and ids are placeholders. They are not captures from the owner's servers.
 */

const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';
const BOB_EOS = '0002bbbb0002bbbb0002bbbb0002bbbb';
const BOB_STEAM = '76561198000000002';
const HELI = 'BP_UH60_TLF_PKM_C_2147000001';
const ROCKET = 'BP_Hydra70_Proj2_C_2147000002';

let tickCounter = 100;
function at(second: number): string {
  tickCounter += 1;
  return `[2026.09.27-12.00.${String(second).padStart(2, '0')}:000][${tickCounter}]LogSquadTrace: [DedicatedServer]`;
}

const seatHit = (second: number, actor: string, damage: string) =>
  `${at(second)}TraceAndMessageClient(): SQVehicleSeat::TakeDamage[PointDamage] ${actor} for ${damage} damage (type=BP_BasicHeatDamageType_C)`;

const instigator = (name: string, eos: string, steam: string) =>
  `(Online Ids: ${name}) EOS: ${eos} steam: ${steam}`;

const crewedHit = (
  second: number,
  occupant: string,
  damage: string,
  health: string,
  who = instigator('Alice', ALICE_EOS, ALICE_STEAM),
  causer = ROCKET,
) =>
  `${at(second)}TraceAndMessageClient(): ${occupant}: ${damage} damage taken by causer ${causer} instigator ${who} health remaining ${health}`;

const emptyHit = (
  second: number,
  actor: string,
  damage: string,
  health: string,
  who = instigator('Alice', ALICE_EOS, ALICE_STEAM),
) => crewedHit(second, actor, damage, health, who);

function run(lines: string[], detector = new VehicleDestroyDetector()): ParsedVehicleEvent[] {
  const events: ParsedVehicleEvent[] = [];
  for (const raw of lines) {
    const parsed = parseLine(raw);
    if (!parsed) throw new Error(`fixture did not parse: ${raw}`);
    const event = detector.observe(parsed);
    if (event) events.push(event);
  }
  return events;
}

describe('VehicleDestroyDetector (#193)', () => {
  it('reports the crewed helicopter of the public capture once, with the instigator and the causer', () => {
    const events = run([
      seatHit(1, HELI, '960.000000'),
      crewedHit(1, 'Pilot Name', '960.00', '-130.00'),
    ]);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: 'vehicle_destroyed',
      victimVehicle: 'BP_UH60_TLF_PKM',
      weapon: 'BP_Hydra70_Proj2',
      damage: 960,
      attackerVehicle: null,
      attacker: { eosId: ALICE_EOS, steamId64: ALICE_STEAM, name: 'Alice' },
    });
  });

  it('does not report the wreck taking further damage', () => {
    const events = run([
      seatHit(1, HELI, '960.000000'),
      crewedHit(1, 'Pilot Name', '960.00', '-130.00'),
      emptyHit(2, HELI, '50.00', '-180.00'),
    ]);

    expect(events).toHaveLength(1);
  });

  it('reports an empty vehicle that is destroyed by one hit', () => {
    const events = run([emptyHit(1, HELI, '2500.00', '-50.00')]);

    expect(events).toHaveLength(1);
    expect(events[0]?.victimVehicle).toBe('BP_UH60_TLF_PKM');
  });

  it('reports a vehicle only at the hit that crosses zero, however many hits lead up to it', () => {
    const events = run([
      emptyHit(1, HELI, '400.00', '600.00'),
      emptyHit(2, HELI, '400.00', '200.00'),
      emptyHit(3, HELI, '400.00', '-200.00'),
      emptyHit(4, HELI, '400.00', '-600.00'),
    ]);

    expect(events.map((event) => event.ts)).toEqual([events[0]?.ts]);
    expect(events).toHaveLength(1);
    expect(events[0]?.ts).toContain('12:00:03');
  });

  it('credits the last player who hit the vehicle when fire or a collision finishes it', () => {
    const events = run([
      emptyHit(1, HELI, '500.00', '500.00', instigator('Bob', BOB_EOS, BOB_STEAM)),
      emptyHit(2, HELI, '600.00', '-100.00', '(Online Ids: nullptr) INVALID'),
    ]);

    expect(events).toHaveLength(1);
    expect(events[0]?.attacker).toMatchObject({ eosId: BOB_EOS, name: 'Bob' });
  });

  it('reports no attacker when only the environment ever hit the vehicle', () => {
    const events = run([emptyHit(1, HELI, '1000.00', '-10.00', '(Online Ids: nullptr) INVALID')]);

    expect(events).toHaveLength(1);
    expect(events[0]?.attacker).toBeNull();
  });

  it('reads the ASQVehicleSeat:: prefix of the line captured from a test server', () => {
    const prefixed = (subject: string) =>
      `${at(5)}ASQVehicleSeat::TraceAndMessageClient(): ${subject}: 1000.00 damage taken by causer Occupant instigator ${instigator('Occupant', ALICE_EOS, ALICE_STEAM)} health remaining -155.75`;

    expect(run([prefixed(HELI)])).toHaveLength(1);
    // A player name as subject with no seat hit before it names no vehicle, so nothing is attributed.
    expect(run([prefixed('Occupant')])).toEqual([]);
  });

  it('reads the SquadTS 2025-02-13 pair, whose TakeDamage line also carries the ASQVehicleSeat:: prefix', () => {
    const seatPrefixedHit = seatHit(1, HELI, '960.000000').replace(
      '[DedicatedServer]',
      '[DedicatedServer]ASQVehicleSeat::',
    );
    const seatPrefixedHealth = crewedHit(1, 'Pilot Name', '960.00', '-130.00').replace(
      '[DedicatedServer]',
      '[DedicatedServer]ASQVehicleSeat::',
    );

    const events = run([seatPrefixedHit, seatPrefixedHealth]);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ victimVehicle: 'BP_UH60_TLF_PKM', damage: 960 });
  });

  it('ignores a crewed hit whose seat hit is missing, stale or has another damage', () => {
    expect(run([crewedHit(1, 'Pilot Name', '960.00', '-130.00')])).toEqual([]);
    expect(
      run([seatHit(1, HELI, '960.000000'), crewedHit(5, 'Pilot Name', '960.00', '-130.00')]),
    ).toEqual([]);
    expect(
      run([seatHit(1, HELI, '100.000000'), crewedHit(1, 'Pilot Name', '960.00', '-130.00')]),
    ).toEqual([]);
  });

  it('finds the hull among the seat hits of one tick, whichever order they come in', () => {
    const hull = 'BP_M60T_Desert_C_2147476056';
    const turret = 'BP_M60T_Turret_Desert_C_2147476046';
    const hullFirst = [
      seatHit(1, hull, '750.910339'),
      seatHit(1, turret, '7509.103027'),
      crewedHit(1, 'Driver Name', '750.91', '-313.74'),
    ];
    const turretFirst = [
      seatHit(1, turret, '7509.103027'),
      seatHit(1, hull, '750.910339'),
      crewedHit(1, 'Driver Name', '750.91', '-313.74'),
    ];

    expect(run(hullFirst).map((event) => event.victimVehicle)).toEqual(['BP_M60T_Desert']);
    expect(run(turretFirst).map((event) => event.victimVehicle)).toEqual(['BP_M60T_Desert']);
  });

  it('does not read the TakeDamage() line a burning wreck prints', () => {
    // Production line of squad-layer-manager `destruction.models.test.ts` (2026-09-28): wrecks are
    // actors of their own and log through TakeDamage(), not TraceAndMessageClient().
    const wreck = `${at(1)}TakeDamage(): Loach_Destroyed_CAS_C_2147364155: 250.00 damage taken by causer BP_Mortarround4_C_2147330919 instigator nullptr health remaining 0.00`;

    expect(run([wreck])).toEqual([]);
  });

  it('does not report a vehicle after clear() when the next hit shows it was already a wreck', () => {
    const detector = new VehicleDestroyDetector();
    run([emptyHit(1, HELI, '2500.00', '-50.00')], detector);
    detector.clear();

    expect(run([emptyHit(2, HELI, '50.00', '-100.00')], detector)).toEqual([]);
  });

  it('counts two vehicles of the same class separately', () => {
    const other = 'BP_UH60_TLF_PKM_C_2147000009';
    const events = run([
      emptyHit(1, HELI, '2500.00', '-50.00'),
      emptyHit(2, other, '2500.00', '-50.00'),
    ]);

    expect(events).toHaveLength(2);
  });

  it('ignores lines of other families', () => {
    expect(
      run([
        `${at(1)}ASQSoldier::Die(): Player:Bob KillingDamage=-100.000000 from nullptr (Online IDs: INVALID | Contoller ID: None) caused by BP_Soldier_RU_Rifleman_C_1`,
      ]),
    ).toEqual([]);
  });
});
