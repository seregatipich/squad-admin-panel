import { describe, expect, it } from 'vitest';
import type { CombatRecordCommand } from '../../src/log-ingest/parser/combat.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';

const SERVER_ID = '00000000-0000-7000-8000-000000000abc';
const ALICE_EOS = '0002aaaa0002aaaa0002aaaa0002aaaa';
const ALICE_STEAM = '76561198000000001';

function ingestorWithCombat() {
  const commands: CombatRecordCommand[] = [];
  const ingestor = new LogIngestor({
    serverId: SERVER_ID,
    beaconPort: 15000,
    onCombat: (command) => commands.push(command),
  });
  return { ingestor, commands };
}

describe('LogIngestor combat wiring', () => {
  it('dispatches a death line to onCombat with the server id attached', () => {
    const { ingestor, commands } = ingestorWithCombat();
    ingestor.ingest(
      `[2026.07.05-12.00.02:000][102]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM}) caused by BP_AK74_C`,
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]!.serverId).toBe(SERVER_ID);
    expect(commands[0]!.kind).toBe('combat_death');
    expect(commands[0]!.attacker?.eosId).toBe(ALICE_EOS);
  });

  it('dispatches a revive line to onCombat', () => {
    const { ingestor, commands } = ingestorWithCombat();
    ingestor.ingest(
      `[2026.07.05-12.00.03:000][103]LogSquad: MedicCarol (Online IDs: EOS: 0002cccc0002cccc0002cccc0002cccc steam: 76561198000000003) has revived RevivedDave (Online IDs: EOS: 0002dddd0002dddd0002dddd0002dddd steam: 76561198000000004).`,
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]!.kind).toBe('combat_revive');
  });

  it('leaves onCombat untouched for non-combat lines', () => {
    const { ingestor, commands } = ingestorWithCombat();
    ingestor.ingest('[2026.07.05-12.14.00:000][304]LogNet: Join succeeded: SomePlayer');
    expect(commands).toHaveLength(0);
  });

  it('does not throw when no onCombat handler is registered', () => {
    const ingestor = new LogIngestor({ serverId: SERVER_ID, beaconPort: 15000 });
    expect(() =>
      ingestor.ingest(
        `[2026.07.05-12.00.02:000][102]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice (Online IDs: EOS: ${ALICE_EOS}) caused by BP_AK74_C`,
      ),
    ).not.toThrow();
  });
});

describe('LogIngestor kits of the attacker and the victim', () => {
  const ids = `(Online IDs: EOS: ${ALICE_EOS} steam: ${ALICE_STEAM})`;
  const alicePossess = (pawn: string) =>
    `[2026.07.05-12.00.00:000][100]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=AttackerAlice ${ids} Pawn=${pawn}_C_2146068204 FullPath=${pawn}_C /Game/x:PersistentLevel.${pawn}_C_2146068204`;
  const bobPossess = `[2026.07.05-12.00.00:500][100]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=VictimBob (Online IDs: EOS: 0002bbbb0002bbbb0002bbbb0002bbbb steam: 76561198000000002) Pawn=BP_Soldier_RU_LAT_C_2146068205 FullPath=BP_Soldier_RU_LAT_C /Game/x:PersistentLevel.BP_Soldier_RU_LAT_C_2146068205`;
  const death = `[2026.07.05-12.00.02:000][102]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:VictimBob KillingDamage=-100.000000 from AttackerAlice ${ids} caused by BP_AK74_C`;
  const newGame =
    '[2026.07.05-12.00.01:000][101]LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play (max tick rate 50) at 2026.07.05';

  it('passes the soldier pawn each side last spawned as, the victim matched by name', () => {
    const { ingestor, commands } = ingestorWithCombat();
    ingestor.ingest(alicePossess('BP_Soldier_RU_Rifleman'));
    ingestor.ingest(alicePossess('BP_Soldier_RU_Medic'));
    ingestor.ingest(bobPossess);
    ingestor.ingest(death);
    expect(commands[0]).toMatchObject({
      attackerSoldier: 'BP_Soldier_RU_Medic',
      victimSoldier: 'BP_Soldier_RU_LAT',
    });
  });

  it('passes null for a player with no possess line seen', () => {
    const { ingestor, commands } = ingestorWithCombat();
    ingestor.ingest(death);
    expect(commands[0]).toMatchObject({ attackerSoldier: null, victimSoldier: null });
  });

  it('keeps the soldier when the player enters a vehicle seat', () => {
    const { ingestor, commands } = ingestorWithCombat();
    ingestor.ingest(alicePossess('BP_Soldier_RU_Crewman'));
    ingestor.ingest(
      `[2026.07.05-12.00.01:000][101]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=AttackerAlice ${ids} Entered Vehicle Pawn=BP_T72B3_Turret_C_1 (Asset Name = BP_T72B3) Seat Number=1`,
    );
    ingestor.ingest(death);
    expect(commands[0]?.attackerSoldier).toBe('BP_Soldier_RU_Crewman');
  });

  it('forgets every soldier at a new game', () => {
    const { ingestor, commands } = ingestorWithCombat();
    ingestor.ingest(alicePossess('BP_Soldier_RU_Medic'));
    ingestor.ingest(bobPossess);
    ingestor.ingest(newGame);
    ingestor.ingest(death);
    expect(commands.at(-1)).toMatchObject({ attackerSoldier: null, victimSoldier: null });
  });
});
