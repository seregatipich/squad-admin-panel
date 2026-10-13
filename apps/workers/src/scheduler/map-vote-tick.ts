import type { Diag } from '@squad/diag';
import { type MapVoteSelection, selectNextLayer } from '@squad/shared-config';
import type { RconOperatorCommandName } from '@squad/shared-types';

/** One server with GAME-1 (#80) map auto-selection enabled. */
export interface MapVoteServerEntry {
  serverId: string;
  selection: MapVoteSelection;
  layerCooldown: number;
  mapCooldown: number;
}

/** A candidate-pool row enriched with `layers` catalog data. */
export interface MapVoteCandidateEntry {
  layer: string;
  map: string;
  weight: number;
  enabled: boolean;
  deprecated: boolean;
}

interface MapVoteAuditEntry {
  actor: { kind: 'system'; label: 'map-vote-scheduler' };
  actionType:
    | 'server.map_vote.applied'
    | 'server.map_vote.skip_depot_update'
    | 'server.map_vote.no_candidates';
  targetType: 'server';
  targetId: string;
  context: Record<string, unknown>;
}

export interface MapVoteTickDeps {
  loadEnabledServers(): Promise<MapVoteServerEntry[]>;
  getLatestMatch(serverId: string): Promise<{ id: string } | null>;
  hasPickForMatch(matchId: string): Promise<boolean>;
  loadCandidates(serverId: string): Promise<MapVoteCandidateEntry[]>;
  /** Match history for cooldowns, newest first, including the open match. */
  loadRecentMatches(
    serverId: string,
  ): Promise<Array<{ layer: string; map: string; isSeed: boolean }>>;
  /**
   * Inserts the pick row with `ON CONFLICT (match_id) DO NOTHING RETURNING`.
   * Returns the new row id, or null when another tick already owns the match.
   */
  insertPick(pick: {
    serverId: string;
    matchId: string;
    layer: string;
    selection: MapVoteSelection;
    candidateSnapshot: MapVoteCandidateEntry[];
    rngSeed: string;
  }): Promise<string | null>;
  markPickApplied(pickId: string): Promise<void>;
  setPickFailure(pickId: string, reason: string): Promise<void>;
  isDepotUpdating(): Promise<boolean>;
  sendRconCommand(
    input: { serverId: string; command: RconOperatorCommandName; args: string[] },
    requestId: string,
  ): Promise<void>;
  writeAuditEntry(entry: MapVoteAuditEntry): Promise<void>;
  /**
   * Loads the match's pick when its RCON enqueue failed (`failure_reason =
   * 'rcon_enqueue_failed'`) and it was never applied, so the tick can retry
   * it; null otherwise. Without it a failed enqueue is never retried.
   */
  loadEnqueueFailedPick?(matchId: string): Promise<{ id: string; layer: string } | null>;
  /**
   * Per server, the match whose pick enqueue was attempted and how often, so
   * retries stop after {@link MAP_VOTE_MAX_ENQUEUE_ATTEMPTS}. Must outlive a
   * single tick: the runtime deps supply a long-lived map.
   */
  enqueueAttempts?: Map<string, { matchId: string; attempts: number }>;
  /**
   * Per server, the match whose `no_candidates` outcome is already audited, so
   * an empty pool appends one audit row per match instead of one per tick.
   * Must outlive a single tick: the runtime deps supply a long-lived map.
   */
  auditedNoCandidates?: Map<string, string>;
  diag: Pick<Diag, 'emit'>;
}

/** Enqueue attempts (the first one included) a match's pick gets before it is left failed. */
export const MAP_VOTE_MAX_ENQUEUE_ATTEMPTS = 3;

export interface MapVoteTickResult {
  applied: number;
  skippedDepotUpdate: number;
  noCandidates: number;
}

/** Deterministic RCON request id of a match's pick: worker-rcon runs it at most once. */
function mapVoteRequestId(matchId: string): string {
  return `map-vote:${matchId}`;
}

/** Result of handling one server in a tick. */
type ServerOutcome = 'applied' | 'skipped_depot_update' | 'no_candidates' | 'none';

/**
 * Re-sends the pick of `matchId` when its earlier enqueue failed, until the
 * match has had {@link MAP_VOTE_MAX_ENQUEUE_ATTEMPTS} attempts. The request id
 * is the pick's deterministic one, so a retry of an enqueue that did reach
 * the stream is dropped by worker-rcon.
 */
async function retryFailedEnqueue(
  deps: MapVoteTickDeps,
  server: MapVoteServerEntry,
  matchId: string,
  enqueueAttempts: Map<string, { matchId: string; attempts: number }>,
): Promise<ServerOutcome> {
  if (!deps.loadEnqueueFailedPick) return 'none';
  const previous = enqueueAttempts.get(server.serverId);
  // A failed pick with no record here failed in an earlier process: count that attempt.
  const attempts = previous?.matchId === matchId ? previous.attempts : 1;
  if (attempts >= MAP_VOTE_MAX_ENQUEUE_ATTEMPTS) return 'none';
  const pick = await deps.loadEnqueueFailedPick(matchId);
  if (!pick) return 'none';
  if (await deps.isDepotUpdating()) return 'skipped_depot_update';

  enqueueAttempts.set(server.serverId, { matchId, attempts: attempts + 1 });
  try {
    await deps.sendRconCommand(
      { serverId: server.serverId, command: 'AdminSetNextLayer', args: [pick.layer] },
      mapVoteRequestId(matchId),
    );
  } catch (error) {
    await deps.diag.emit({
      component: 'worker-scheduler',
      kind: 'map_vote.rcon_failed',
      severity: 'error',
      message: `map-vote pick ${pick.id} rcon enqueue retry ${attempts + 1} failed: ${String(error)}`,
      payload: { pick_id: pick.id, server_id: server.serverId, match_id: matchId },
    });
    return 'none';
  }
  await deps.markPickApplied(pick.id);
  await deps.writeAuditEntry({
    actor: { kind: 'system', label: 'map-vote-scheduler' },
    actionType: 'server.map_vote.applied',
    targetType: 'server',
    targetId: server.serverId,
    context: {
      match_id: matchId,
      pick_id: pick.id,
      layer: pick.layer,
      selection: server.selection,
      attempt: attempts + 1,
    },
  });
  return 'applied';
}

/**
 * Picks and applies the next layer for one server's latest match, or retries
 * a pick whose enqueue failed.
 */
async function runServer(
  deps: MapVoteTickDeps,
  server: MapVoteServerEntry,
  enqueueAttempts: Map<string, { matchId: string; attempts: number }>,
  auditedNoCandidates: Map<string, string>,
): Promise<ServerOutcome> {
  const match = await deps.getLatestMatch(server.serverId);
  if (!match) return 'none';
  if (await deps.hasPickForMatch(match.id)) {
    return retryFailedEnqueue(deps, server, match.id, enqueueAttempts);
  }

  const [candidates, recentMatches] = await Promise.all([
    deps.loadCandidates(server.serverId),
    deps.loadRecentMatches(server.serverId),
  ]);
  const result = selectNextLayer({
    candidates,
    recentMatches,
    settings: {
      selection: server.selection,
      layerCooldown: server.layerCooldown,
      mapCooldown: server.mapCooldown,
    },
    seed: match.id,
  });

  if (result.pick === null) {
    if (auditedNoCandidates.get(server.serverId) === match.id) return 'no_candidates';
    await deps.writeAuditEntry({
      actor: { kind: 'system', label: 'map-vote-scheduler' },
      actionType: 'server.map_vote.no_candidates',
      targetType: 'server',
      targetId: server.serverId,
      context: {
        match_id: match.id,
        reason: result.reason ?? null,
        excluded: result.excluded,
      },
    });
    auditedNoCandidates.set(server.serverId, match.id);
    return 'no_candidates';
  }

  const pickId = await deps.insertPick({
    serverId: server.serverId,
    matchId: match.id,
    layer: result.pick,
    selection: server.selection,
    candidateSnapshot: candidates,
    rngSeed: match.id,
  });
  if (pickId === null) return 'none';

  if (await deps.isDepotUpdating()) {
    await deps.setPickFailure(pickId, 'depot_update');
    await deps.writeAuditEntry({
      actor: { kind: 'system', label: 'map-vote-scheduler' },
      actionType: 'server.map_vote.skip_depot_update',
      targetType: 'server',
      targetId: server.serverId,
      context: { match_id: match.id, pick_id: pickId, layer: result.pick },
    });
    return 'skipped_depot_update';
  }

  enqueueAttempts.set(server.serverId, { matchId: match.id, attempts: 1 });
  try {
    await deps.sendRconCommand(
      { serverId: server.serverId, command: 'AdminSetNextLayer', args: [result.pick] },
      mapVoteRequestId(match.id),
    );
  } catch (error) {
    await deps.setPickFailure(pickId, 'rcon_enqueue_failed');
    await deps.diag.emit({
      component: 'worker-scheduler',
      kind: 'map_vote.rcon_failed',
      severity: 'error',
      message: `map-vote pick ${pickId} rcon enqueue failed: ${String(error)}`,
      payload: { pick_id: pickId, server_id: server.serverId, match_id: match.id },
    });
    return 'none';
  }

  await deps.markPickApplied(pickId);
  await deps.writeAuditEntry({
    actor: { kind: 'system', label: 'map-vote-scheduler' },
    actionType: 'server.map_vote.applied',
    targetType: 'server',
    targetId: server.serverId,
    context: {
      match_id: match.id,
      pick_id: pickId,
      layer: result.pick,
      selection: server.selection,
    },
  });
  return 'applied';
}

/**
 * GAME-1 (#80): applies exactly one `AdminSetNextLayer` per match on every
 * server with map auto-selection enabled. Idempotency is the unique
 * `map_vote_picks.match_id` row — the pick is claimed before the RCON enqueue
 * (with the deterministic request id `map-vote:<matchId>`), so a concurrent
 * tick that loses the insert race sends nothing. A failed enqueue is retried
 * on later ticks under the same request id until the match has had
 * {@link MAP_VOTE_MAX_ENQUEUE_ATTEMPTS} attempts. A depot update marks the
 * claimed pick failed instead of enqueueing; the pick applies at match start
 * for the following match, and manual ROT-3 actions issued later always win
 * (ADR: manual admin actions win). An empty candidate pool is audited once
 * per match.
 *
 * Servers are isolated: one server's failure is reported as
 * `map_vote.server_failed` and the remaining servers still run.
 */
export async function runMapVoteTick(deps: MapVoteTickDeps): Promise<MapVoteTickResult> {
  let applied = 0;
  let skippedDepotUpdate = 0;
  let noCandidates = 0;
  const enqueueAttempts =
    deps.enqueueAttempts ?? new Map<string, { matchId: string; attempts: number }>();
  const auditedNoCandidates = deps.auditedNoCandidates ?? new Map<string, string>();

  try {
    for (const server of await deps.loadEnabledServers()) {
      let outcome: ServerOutcome;
      try {
        outcome = await runServer(deps, server, enqueueAttempts, auditedNoCandidates);
      } catch (error) {
        await deps.diag.emit({
          component: 'worker-scheduler',
          kind: 'map_vote.server_failed',
          severity: 'error',
          message: `map-vote for server ${server.serverId} failed: ${String(error)}`,
          payload: { server_id: server.serverId, err: String(error) },
        });
        continue;
      }
      if (outcome === 'applied') applied++;
      else if (outcome === 'skipped_depot_update') skippedDepotUpdate++;
      else if (outcome === 'no_candidates') noCandidates++;
    }

    if (applied > 0 || skippedDepotUpdate > 0 || noCandidates > 0) {
      await deps.diag.emit({
        component: 'worker-scheduler',
        kind: 'map_vote.run_ok',
        severity: 'info',
        message: `applied ${applied} map-vote pick${applied === 1 ? '' : 's'}`,
        payload: {
          applied,
          skipped_depot_update: skippedDepotUpdate,
          no_candidates: noCandidates,
        },
      });
    }
    return { applied, skippedDepotUpdate, noCandidates };
  } catch (error) {
    await deps.diag.emit({
      component: 'worker-scheduler',
      kind: 'map_vote.run_failed',
      severity: 'error',
      message: `map-vote tick failed: ${String(error)}`,
      payload: { err: String(error) },
    });
    throw error;
  }
}
