import { type DatabaseClient, matches } from '@squad/db';
import { parseRconStatusCache, rconStatusKey } from '@squad/shared-types';
import { and, desc, eq, gt, isNull, lt, lte, min, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import {
  deriveGameMode,
  deriveIsSeed,
  deriveMap,
  type MatchCommand,
  type MatchWinner,
} from '../parser/match.js';

export const DEFAULT_SEED_ONLINE_THRESHOLD = 20;

export interface MatchRedis {
  get(key: string): Promise<string | null>;
}

export interface OpenMatchParams {
  serverId: string;
  startedAt: string;
  layer: string | null;
  onlineCount: number | null;
  seedThreshold: number;
}

/**
 * Inserts the row of a round that started at `params.startedAt`. A round older than one the server
 * already has is a replay (every re-attach re-reads the last lines of the log): it is stored
 * already closed, at the start of the next known round, because the database allows one open round
 * per server and the live one is the newer. A row with the same start is left alone.
 *
 * @param db - panel database
 * @param params - the round to store
 * @returns the new row's id and whether a row was inserted (`false` when the start already exists)
 */
export async function openMatch(
  db: DatabaseClient,
  params: OpenMatchParams,
): Promise<{ matchId: string | null; inserted: boolean }> {
  const gameMode = deriveGameMode(params.layer);
  const map = deriveMap(params.layer);
  const isSeed = deriveIsSeed({
    gameMode,
    onlineCount: params.onlineCount,
    seedThreshold: params.seedThreshold,
  });
  const startedAt = new Date(params.startedAt);

  const [successor] = await db
    .select({ startedAt: min(matches.startedAt) })
    .from(matches)
    .where(and(eq(matches.serverId, params.serverId), gt(matches.startedAt, startedAt)));
  const endedAt = successor?.startedAt ?? null;

  const rows = await db
    .insert(matches)
    .values({
      id: uuidv7(),
      serverId: params.serverId,
      layer: params.layer,
      map,
      gameMode,
      isSeed,
      startedAt,
      ...(endedAt
        ? {
            endedAt,
            endReason: 'server_restarted',
            durationSeconds: Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000),
          }
        : {}),
    })
    .onConflictDoNothing({ target: [matches.serverId, matches.startedAt] })
    .returning({ id: matches.id });

  return { matchId: rows[0]?.id ?? null, inserted: rows.length > 0 };
}

export interface CloseMatchParams {
  serverId: string;
  startedAt: string;
  endedAt: string;
  team1Faction: string | null;
  team2Faction: string | null;
  team1Tickets: number | null;
  team2Tickets: number | null;
  winner: MatchWinner | null;
  /** Layer classname seen at round start; fills the row's layer, map and game mode when still empty. */
  layer?: string | null;
}

export async function closeMatch(
  db: DatabaseClient,
  params: CloseMatchParams,
): Promise<{ closed: boolean }> {
  const startedAt = new Date(params.startedAt);
  const endedAt = new Date(params.endedAt);
  const durationSeconds = Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);

  const rows = await db
    .update(matches)
    .set({
      endedAt,
      team1Faction: params.team1Faction,
      team2Faction: params.team2Faction,
      team1Tickets: params.team1Tickets,
      team2Tickets: params.team2Tickets,
      winner: params.winner,
      endReason: 'ended',
      durationSeconds,
      ...(params.layer
        ? {
            layer: sql`coalesce(${matches.layer}, ${params.layer}::text)`,
            map: sql`coalesce(${matches.map}, ${deriveMap(params.layer)}::text)`,
            gameMode: sql`coalesce(${matches.gameMode}, ${deriveGameMode(params.layer)}::text)`,
          }
        : {}),
    })
    .where(
      and(
        eq(matches.serverId, params.serverId),
        eq(matches.startedAt, startedAt),
        isNull(matches.endedAt),
      ),
    )
    .returning({ id: matches.id });

  return { closed: rows.length > 0 };
}

export interface CloseServerDownParams {
  serverId: string;
  /** Start of the round to close; `null` closes the newest open round that began at or before `endedAt`. */
  startedAt: string | null;
  endedAt: string;
  endReason: 'ended' | 'server_crashed' | 'server_restarted';
}

export async function closeServerDown(
  db: DatabaseClient,
  params: CloseServerDownParams,
): Promise<{ closed: boolean }> {
  const endedAt = new Date(params.endedAt);

  if (params.startedAt) {
    const startedAt = new Date(params.startedAt);
    const durationSeconds = Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);
    const rows = await db
      .update(matches)
      .set({ endedAt, winner: null, endReason: params.endReason, durationSeconds })
      .where(
        and(
          eq(matches.serverId, params.serverId),
          eq(matches.startedAt, startedAt),
          isNull(matches.endedAt),
        ),
      )
      .returning({ id: matches.id });
    return { closed: rows.length > 0 };
  }

  // The ingestor lost the round's start (re-attached mid-round), so only the
  // database knows which row is open. Never close a round that began after the
  // end line: every re-attach replays the last lines of the log, including the
  // previous round's end, while the current round is already open (#186).
  const [open] = await db
    .select({ id: matches.id })
    .from(matches)
    .where(
      and(
        eq(matches.serverId, params.serverId),
        isNull(matches.endedAt),
        lte(matches.startedAt, endedAt),
      ),
    )
    .orderBy(desc(matches.startedAt))
    .limit(1);
  if (!open) return { closed: false };
  const rows = await db
    .update(matches)
    .set({
      endedAt,
      winner: null,
      endReason: params.endReason,
      durationSeconds: sql`floor(extract(epoch from (${endedAt.toISOString()}::timestamptz - ${matches.startedAt})))::int`,
    })
    .where(and(eq(matches.id, open.id), isNull(matches.endedAt)))
    .returning({ id: matches.id });
  return { closed: rows.length > 0 };
}

/**
 * Closes the matches of a server that were opened before `before` and never
 * closed. The assembler only knows the match it saw start, so after a worker
 * restart mid-round nothing would ever close that round's row; opening the next
 * match is the first moment it is known to be over. Matches opened at or after
 * `before` are untouched, so a replayed `open` of an older round cannot close
 * the live one.
 *
 * @param db - panel database
 * @param params.before - start of the match being opened; only strictly older open matches are closed
 * @param params.endedAt - the end recorded for them (the new match's start, the earliest proof they ended)
 * @returns how many stale matches were closed
 */
async function closeStaleMatches(
  db: DatabaseClient,
  params: { serverId: string; before: string; endedAt: string },
): Promise<{ closed: number }> {
  const rows = await db
    .update(matches)
    .set({
      endedAt: new Date(params.endedAt),
      winner: null,
      endReason: 'server_restarted',
      durationSeconds: sql`floor(extract(epoch from (${params.endedAt}::timestamptz - ${matches.startedAt})))::int`,
    })
    .where(
      and(
        eq(matches.serverId, params.serverId),
        isNull(matches.endedAt),
        lt(matches.startedAt, new Date(params.before)),
      ),
    )
    .returning({ id: matches.id });
  return { closed: rows.length };
}

export async function handleMatchCommand(
  db: DatabaseClient,
  redis: MatchRedis | null,
  command: MatchCommand,
  options: {
    seedThreshold: number;
    /** Called when an `open` was dropped because a round with the same start already exists. */
    onOpenConflict?: (command: Extract<MatchCommand, { kind: 'open' }>) => void;
  },
): Promise<void> {
  if (command.kind === 'open') {
    await closeStaleMatches(db, {
      serverId: command.serverId,
      before: command.startedAt,
      endedAt: command.startedAt,
    });
    const statusValue = redis ? await redis.get(rconStatusKey(command.serverId)) : null;
    const { inserted } = await openMatch(db, {
      serverId: command.serverId,
      startedAt: command.startedAt,
      layer: command.layer,
      onlineCount: parseRconStatusCache(statusValue)?.player_count ?? null,
      seedThreshold: options.seedThreshold,
    });
    if (!inserted) options.onOpenConflict?.(command);
    return;
  }

  if (command.kind === 'close') {
    await closeMatch(db, {
      serverId: command.serverId,
      startedAt: command.startedAt,
      endedAt: command.endedAt,
      team1Faction: command.team1Faction,
      team2Faction: command.team2Faction,
      team1Tickets: command.team1Tickets,
      team2Tickets: command.team2Tickets,
      winner: command.winner,
      layer: command.layer ?? null,
    });
    return;
  }

  await closeServerDown(db, {
    serverId: command.serverId,
    startedAt: command.startedAt,
    endedAt: command.endedAt,
    endReason: command.endReason,
  });
}
