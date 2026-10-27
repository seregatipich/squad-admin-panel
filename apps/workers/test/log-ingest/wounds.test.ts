import { describe, expect, it } from 'vitest';
import {
  type CombatRecordCommand,
  classifyDeathCause,
  isPawnCause,
} from '../../src/log-ingest/parser/combat.js';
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

describe('classifyDeathCause', () => {
  const human = { eosId: ALICE_EOS, steamId64: ALICE_STEAM, name: 'BP_PlayerController_C_1' };
  const bot = { eosId: null, steamId64: null, name: 'SquidBotAIController_C_2145161476' };
  const named = (name: string) => ({ eosId: null, steamId64: null, name });

  it.each([
    ['a resolved human attacker', human, 'BP_AK74M', true, 'player'],
    ['a human attacker the roster does not know', human, 'BP_AK74M', false, 'unknown'],
    ['no attacker and the victim pawn as cause', null, 'BP_Soldier_RU_Medic', false, 'bleedout'],
    ['no attacker and a world cause', null, 'CPV_Burning', false, 'world'],
    ['an AI controller', bot, 'BP_Soldier_RU_Medic', false, 'ai'],
    ['a bare AI controller token', named('AIController_C_7'), 'BP_AK74M', false, 'ai'],
  ] as const)('%s', (_label, attacker, cause, resolved, expected) => {
    expect(classifyDeathCause(attacker, cause, resolved)).toBe(expected);
  });

  // The rule is the token `AIController_C_<digits>` at the end of the name; step H of the repair
  // document repeats it in SQL, and cause-kind-repair.test.ts runs both over the same names.
  it.each([
    ['a non-numeric id', 'SquidBotAIController_C_abc'],
    ['no id at all', 'SquidBotAIController_C_'],
    ['text after the id', 'SquidBotAIController_C_123_x'],
    ['a digit followed by a letter', 'SquidBotAIController_C_12x'],
    ['the word inside another token', 'Foo_AIControllerBar_C_5'],
    ['the word in the middle of the name', 'AIController_C_5_Spectator'],
    ['a player controller', 'BP_PlayerController_C_2130401015'],
  ])('keeps an unresolved attacker with %s (%s) unknown', (_label, name) => {
    expect(classifyDeathCause(named(name), 'BP_Soldier_RU_Medic', false)).toBe('unknown');
  });

  it('does not let the controller token override a resolved player', () => {
    expect(classifyDeathCause(bot, 'BP_AK74M', true)).toBe('player');
  });
});

describe('WoundTracker', () => {
  const T0 = Date.parse('2026-07-05T12:00:00.000Z');
  const attacker = { eosId: ALICE_EOS, steamId64: ALICE_STEAM, name: 'Alice' };
  const bob = {
    eosId: '0002bbbb0002bbbb0002bbbb0002bbbb',
    steamId64: '76561198000000002',
    name: 'Bob',
  };

  function combat(
    kind: 'combat_damage' | 'combat_wound' | 'combat_death' | 'combat_revive',
    offsetSeconds: number,
    weapon: string | null,
    victim = 'Victim',
    by: typeof attacker | null = attacker,
  ) {
    return {
      kind,
      ts: new Date(T0 + offsetSeconds * 1000).toISOString(),
      tick: 0,
      attacker: by,
      victim: { eosId: null, steamId64: null, name: victim },
      weapon,
      damage: 42,
      isSuicide: false,
      attackerVehicle: null,
      attackerPawn: null,
    } as const;
  }

  it('hands a death the weapon and the vehicle of the wound', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), 'BP_BTR80');

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toEqual({
      weapon: 'BP_AK74M',
      attackerVehicle: 'BP_BTR80',
      attackerPawn: null,
    });
  });

  it('hands a death the non-vehicle pawn the attacker held at the wound (#288)', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null, 'BP_PP87Mortar_Baseplate');

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toEqual({
      weapon: 'BP_AK74M',
      attackerVehicle: null,
      attackerPawn: 'BP_PP87Mortar_Baseplate',
    });
  });

  it('resolves a wound on foot to no vehicle even if the attacker mounted up since', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), 'BP_BTR80')).toEqual({
      weapon: 'BP_AK74M',
      attackerVehicle: null,
      attackerPawn: null,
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

  it('keeps the wound of the killer when another attacker wounds the victim afterwards', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M', 'Victim', attacker), 'BP_BTR80');
    tracker.observe(combat('combat_wound', 5, 'BP_M4', 'Victim', bob), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toEqual({
      weapon: 'BP_AK74M',
      attackerVehicle: 'BP_BTR80',
      attackerPawn: null,
    });
  });

  it('resolves to the other attacker when that one dealt the last hit', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M', 'Victim', attacker), null);
    tracker.observe(combat('combat_wound', 5, 'BP_M4', 'Victim', bob), null);

    expect(
      tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic', 'Victim', bob), null)
        ?.weapon,
    ).toBe('BP_M4');
  });

  it('takes the weapon of the last hit of the same attacker before the victim was downed', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_damage', 0, 'BP_M4'), null);
    tracker.observe(combat('combat_damage', 2, 'BP_Glock17'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_Glock17',
    );
  });

  it('prefers the wound that downed the victim over damage dealt to the downed victim', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_damage', 4, 'BP_Glock17'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_AK74M',
    );
  });

  it('ignores damage from anyone while the victim is downed, even from a new attacker', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M', 'Victim', attacker), null);
    tracker.observe(combat('combat_damage', 4, 'BP_Glock17', 'Victim', bob), null);

    expect(
      tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic', 'Victim', bob), null),
    ).toBeNull();
  });

  it('keeps a hit dealt before another player downed the victim', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_damage', 0, 'BP_M4', 'Victim', bob), null);
    tracker.observe(combat('combat_wound', 2, 'BP_AK74M', 'Victim', attacker), null);
    tracker.observe(combat('combat_damage', 4, 'BP_Glock17', 'Victim', bob), null);

    expect(
      tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic', 'Victim', bob), null)
        ?.weapon,
    ).toBe('BP_M4');
  });

  it('treats a wound caused by a pawn class as downing the victim too', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_Soldier_RU_Medic', 'Victim', null), null);
    tracker.observe(combat('combat_damage', 4, 'BP_Glock17'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toBeNull();
  });

  it('counts damage again once the downing wound is older than the window', () => {
    const tracker = new WoundTracker(60_000);
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_damage', 61, 'BP_Glock17'), null);

    expect(tracker.observe(combat('combat_death', 70, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_Glock17',
    );
  });

  it('ignores damage exactly at the end of the downing window', () => {
    const tracker = new WoundTracker(60_000);
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_damage', 60, 'BP_Glock17'), null);

    expect(tracker.observe(combat('combat_death', 65, 'BP_Soldier_RU_Medic'), null)).toBeNull();
  });

  it('does not treat a damage line dated before the wound as dealt to a downed victim', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 10, 'BP_AK74M'), null);
    tracker.observe(combat('combat_damage', 5, 'BP_Glock17'), null);

    expect(tracker.observe(combat('combat_death', 20, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_Glock17',
    );
  });

  it('counts damage dealt after a revive as a new hit', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_revive', 5, null), null);
    tracker.observe(combat('combat_damage', 8, 'BP_Glock17'), null);

    expect(tracker.observe(combat('combat_death', 12, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_Glock17',
    );
  });

  it('remembers a second wound of the same attacker', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_wound', 4, 'BP_M4'), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_M4',
    );
  });

  it('ignores a damage line caused by a pawn class and one without an attacker', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M'), null);
    tracker.observe(combat('combat_damage', 4, 'BP_Soldier_RU_Medic'), null);
    tracker.observe(combat('combat_damage', 5, 'BP_Glock17', 'Victim', null), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)?.weapon).toBe(
      'BP_AK74M',
    );
  });

  it('forgets every attacker of a revived victim', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M', 'Victim', attacker), null);
    tracker.observe(combat('combat_wound', 1, 'BP_M4', 'Victim', bob), null);
    tracker.observe(combat('combat_revive', 5, null), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toBeNull();
    expect(
      tracker.observe(combat('combat_death', 11, 'BP_Soldier_RU_Medic', 'Victim', bob), null),
    ).toBeNull();
  });

  it('forgets every attacker once the victim has died', () => {
    const tracker = new WoundTracker();
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M', 'Victim', attacker), null);
    tracker.observe(combat('combat_wound', 1, 'BP_M4', 'Victim', bob), null);
    tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null);

    expect(
      tracker.observe(combat('combat_death', 11, 'BP_Soldier_RU_Medic', 'Victim', bob), null),
    ).toBeNull();
  });

  it('bounds the attackers remembered per victim, the oldest first', () => {
    const tracker = new WoundTracker(300_000, 10, 1);
    tracker.observe(combat('combat_wound', 0, 'BP_AK74M', 'Victim', attacker), null);
    tracker.observe(combat('combat_wound', 1, 'BP_M4', 'Victim', bob), null);

    expect(tracker.observe(combat('combat_death', 10, 'BP_Soldier_RU_Medic'), null)).toBeNull();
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

    expect(resolved?.attackerVehicle).toBe('BP_M1A2');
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
