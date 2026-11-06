import { describe, expect, it } from 'vitest';
import { createPrimableIngestor } from '../../src/log-ingest/ingestor-wiring.js';

/**
 * Priming a resumed tail replays lines a previous process already counted. The line-family canary
 * must not count them again: otherwise the replay fills a window, its muted report still uses up the
 * hourly proof-of-life report, and the first live window after a restart reports nothing.
 */
const IDS = '(Online IDs: EOS: 0002aaaa0002aaaa0002aaaa0002aaaa steam: 76561198000000001)';
const soldierPossess = (n: number) =>
  `[2025.02.13-19.13.17:867][${n}]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=Alice ${IDS} Pawn=BP_Soldier_RU_SL_Pilot_C_${n} FullPath=BP_Soldier_RU_SL_Pilot_C /Game/Maps/Manicouagan/Gameplay_Layers/Manicouagan_Invasion_v1.Manicouagan_Invasion_v1:PersistentLevel.BP_Soldier_RU_SL_Pilot_C_${n}`;

/** Feeds `primed` lines through `prime`, then `live` lines through `ingest`; returns the canary reports. */
function lineFamilyReports(primed: number, live: number): unknown[] {
  const emitted: Array<{ kind: string; payload: unknown }> = [];
  const diag = { emit: async (event: { kind: string; payload: unknown }) => emitted.push(event) };
  const { ingestor, prime } = createPrimableIngestor(diag as never, {
    serverId: '00000000-0000-7000-8000-000000000abc',
    beaconPort: 15000,
    // The parser reads possess lines only when something consumes combat lines, as the worker does.
    onCombat: () => undefined,
  });
  for (let n = 0; n < primed; n++) prime(soldierPossess(n));
  for (let n = 0; n < live; n++) ingestor.ingest(soldierPossess(primed + n));
  return emitted.filter((event) => event.kind === 'parser.line_family').map((e) => e.payload);
}

describe('line-family canary while priming', () => {
  it('reports the first live window after 500 primed lines exactly as without priming', () => {
    const withoutPriming = lineFamilyReports(0, 500);

    expect(withoutPriming).toEqual([{ family: 'possess', seen: 500, matched: 500 }]);
    expect(lineFamilyReports(500, 500)).toEqual(withoutPriming);
  });

  it('counts no primed line towards a window', () => {
    expect(lineFamilyReports(499, 1)).toEqual([]);
  });
});
