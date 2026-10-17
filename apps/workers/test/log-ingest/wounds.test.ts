import { describe, expect, it } from 'vitest';
import { type CombatRecordCommand, isPawnCause } from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import { WoundTracker } from '../../src/log-ingest/parser/wounds.js';

const SERVER_ID = '00000000-0000-7000-8000-000000000abc';
const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';
const PLAIN_IDS = `(Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM})`;
const IDS = `(Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM} | Contoller ID: BP_PlayerController_C_1)`;

describe('isPawnCause', () => {
  it.each([
    ['BP_Soldier_RU_Medic', true],
    ['BP_Soldiers_WPMC_LAT_01', true],
    ['BP_AK74M', false],
    ['BP_Projectile_30mm_HE_Green', false],
    ['CPV_Burning', false],
    [null, false],
  ])('%s -> %s', (cause, expected) => {
    expect(isPawnCause(cause)).toBe(expected);
  });
});

describe('WoundTracker', () => {
  const T0 = Date.parse('2026-07-05T12:00:00.000Z');
  const attacker = { eosId: ALICE_EOS, steamId64: ALICE_STEAM, name: 'Alice' };

  function combat(
    kind: 'combat_wound' | 'combat_death' | 'combat_revive',
    offsetSeconds: number,
    weapon: string | null,
    victim = 'Victim',
  ) {
    return {
      kind,
      ts: new Date(T0 + offsetSeconds * 1000).toISOString(),
      tick: 0,
      attacker,
      victim: { eosId: null, steamId64: null, name: victim },
      weapon,
      damage: 42,
      isSuicide: false,
      attackerVehicle: null,
    } as const;
  }

  it('hands a death the weapon and the vehicle of the wound', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), 'BP_BTR80');

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toEqual({
      weapon: 'BP_AK74M',
      attackerVehicle: 'BP_BTR80',
    });
  });

  it('resolves a wound on foot to no vehicle even if the attacker mounted up since', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), 'BP_BTR80')).toEqual({
      weapon: 'BP_AK74M',
      attackerVehicle: null,
    });
  });

  it('uses each wound once: a second death of the same victim has nothing to resolve', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null);

    expect(tracker.observe(combat('combat_death', 20, 'BP_Soldier_RU_Medic'), null)).toBeNull();
  });

  it('forgets a wound after the window', () => {
    const tracker = new WoundTracker(60_000);
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);

    expect(tracker.observe(combat('combat_death', 61, 'BP_Soldier_RU_Medic'), null)).toBeNull();
  });

  it('ignores a death that is dated before the wound', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 10, 'BP_AK74M'), null);

    expect(tracker.observe(combat('combat_death', 0, 'BP_Soldier_RU_Medic'), null)).toBeNull();
  });

  it('forgets a revived victim', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_revive', 5, null), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toBeNull();
  });

  it('keeps an earlier weapon wound when a later wound is caused by a pawn class', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_wound', 5, 'BP_Soldier_RU_Medic'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_AK74M',
    );
  });

  it('does not touch a death caused by a weapon', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_M67Frag'), null)).toBeNull();
  });

  it('is bounded: the oldest victim is forgotten first', () => {
    const tracker = new WoundTracker(300_000, 2);
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M', 'One'), null);
    tracker.observe(combat('combat_wound', 1, 'BP_AK74M', 'Two'), null);
    tracker.observe(combat('combat_wound', 2, 'BP_AK74M', 'Three'), null);

    expect(
      tracker.observe(combat('combat_death', 5, 'BP_Soldier_RU_Medic', 'One'), null),
    ).toBeNull();
    expect(
      tracker.observe(combat('combat_death', 5, 'BP_Soldier_RU_Medic', 'Three'), null),
    ).not.toBeNull();
  });

  it('forgets everything on clear', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.clear();

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toBeNull();
  });
});

describe('LogIngestor wound-to-death resolution', () => {
  const prefix = (second: number) =>
    `[2026.07.05-12.00.${String(second).padStart(2, '0')}:000][${second}]LogSquadTrace: [DedicatedServer]`;
  const wound = (second: number) =>
    `${prefix(second)}ASQSoldier::Wound(): Player:Victim KillingDamage=-42.000000 from Alice ${IDS} caused by BP_M1A2_Coax_C_2140000001`;
  const death = (second: number) =>
    `${prefix(second)}ASQSoldier::Die(): Player:Victim KillingDamage=-300.000000 from Alice ${IDS} caused by BP_Soldier_RU_Medic_C_2130417755`;
  const enter = `[2026.07.05-12.00.00:000][0]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=Alice ${PLAIN_IDS} Entered Vehicle Pawn=BP_M1A2_Turret_C_1 (Asset Name = BP_M1A2) Seat Number=1`;
  const exit = `[2026.07.05-12.00.20:000][0]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnUnPossess(): PC=Alice ${PLAIN_IDS} Exited Vehicle Pawn=BP_M1A2_Turret_C_1 (Asset Name = BP_M1A2) Seat Number=1`;
  const mount = (second: number) =>
    `[2026.07.05-12.00.${String(second).padStart(2, '0')}:000][0]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=Alice ${PLAIN_IDS} Entered Vehicle Pawn=BP_M1A2_Turret_C_1 (Asset Name = BP_M1A2) Seat Number=1`;

  function commandsFor(lines: string[]): CombatRecordCommand[] {
    const commands: CombatRecordCommand[] = [];
    const ingestor = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      onCombat: (command) => commands.push(command),
    });
    for (const line of lines) ingestor.ingest(line);
    return commands;
  }

  it('keeps the raw cause in weapon and carries the resolved weapon next to it', () => {
    const [, resolved] = commandsFor([wound(1), death(11)]);

    expect(resolved?.weapon).toBe('BP_Soldier_RU_Medic');
    expect(resolved?.resolvedWeapon).toBe('BP_M1A2_Coax');
  });

  it('gives the death the vehicle held at wound time after the attacker dismounted', () => {
    const [, resolved] = commandsFor([enter, wound(5), exit, death(30)]);

    expect(resolved?.attackerVehicle).toBe('BP_M1A2_Turret');
  });

  it('gives the death no vehicle when the attacker mounted up after the wound', () => {
    const [, resolved] = commandsFor([wound(5), mount(10), death(30)]);

    expect(resolved?.attackerVehicle).toBeNull();
  });

  it('resolves nothing across a new world', () => {
    const newWorld =
      '[2026.07.05-12.00.08:000][0]LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play';
    const [, unresolved] = commandsFor([wound(5), newWorld, death(30)]);

    expect(unresolved?.resolvedWeapon).toBeUndefined();
  });

  it('does not depend on the unrelated lines between a wound and its death', () => {
    const damage = `[2026.07.05-12.00.06:000][6]LogSquad: Player:Other ActualDamage=5.000000 from Alice ${IDS}caused by BP_AK74M_C`;
    const resolvedOf = (lines: string[]) =>
      commandsFor(lines).find((command) => command.kind === 'combat_death')?.resolvedWeapon;

    expect(resolvedOf([wound(1), damage, damage, death(11)])).toBe(
      resolvedOf([wound(1), death(11)]),
    );
  });
});
