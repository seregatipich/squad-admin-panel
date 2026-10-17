import { PlayerIdCache } from '@squad/chat-ingest';
import { type DatabaseClient, matches } from '@squad/db';
import { and, desc, eq, lte } from 'drizzle-orm';
import { buildTeamIndex, type RosterTeamMember, type TeamIndex } from '../parser/combat.js';

/** How long a server's `rcon:roster` snapshot is reused; worker-rcon rewrites it about every 2 s. */
const DEFAULT_ROSTER_TTL_MS = 1_500;
/** How long the open match of a server is reused unless a match event invalidates it sooner. */
const DEFAULT_MATCH_TTL_MS = 5_000;

/** The reader of `rcon:roster:{serverId}` the roster lookup needs. */
export interface RosterRedis {
  get(key: string): Promise<string | null>;
}

/** A server's live roster and the team lookup built from it. */
export interface LiveRoster {
  members: RosterTeamMember[];
  teamIndex: TeamIndex;
}

export interface CombatLookupOptions {
  /** Roster reuse window in milliseconds; `0` reads Redis on every line. Default 1.5 s. */
  rosterTtlMs?: number;
  /** Open-match reuse window in milliseconds; `0` queries on every line. Default 5 s. */
  matchTtlMs?: number;
  /** Player identity cache shared with other ingest paths (chat); a private one by default. */
  playerIds?: PlayerIdCache;
  /** Clock, injectable for tests. */
  now?: () => number;
}

interface CachedRoster extends LiveRoster {
  expiresAt: number;
}

interface CachedMatch {
  /** The open match, or `null` when none covered the line that was looked up. */
  matchId: string | null;
  /** Lines at or after this instant get `matchId`: the match start, or the looked-up line for `null`. */
  validFrom: Date;
  expiresAt: number;
}

/**
 * Short-lived caches behind the per-line combat lookups. A damage line used
 * to cost a Redis GET plus JSON.parse of the ~25 KB roster, up to six player
 * queries and a match query before its inserts; with these the work is paid
 * once per roster refresh, once per player per minute and once per match.
 *
 * - **Roster**: reused for {@link CombatLookupOptions.rosterTtlMs}. A join or
 *   squad change is seen that much later than before, which only delays the
 *   teamkill flag and the ids of a victim the log names without any.
 * - **Players**: {@link PlayerIdCache} (EOS/Steam id to `players.id`, 60 s).
 *   A name that resolves to no player is never cached.
 * - **Match**: an *open* match, or the absence of any, is cached, and only for
 *   events not older than the match start (or than the line that found no
 *   match). A match that already ended is never cached. The ingest drops the
 *   entry on every match event ({@link invalidateMatch}), so a new match is
 *   picked up at once.
 */
export class CombatLookups {
  readonly playerIds: PlayerIdCache;
  private readonly rosters = new Map<string, CachedRoster>();
  private readonly openMatches = new Map<string, CachedMatch>();
  private readonly rosterTtlMs: number;
  private readonly matchTtlMs: number;
  private readonly now: () => number;

  constructor(options: CombatLookupOptions = {}) {
    this.rosterTtlMs = options.rosterTtlMs ?? DEFAULT_ROSTER_TTL_MS;
    this.matchTtlMs = options.matchTtlMs ?? DEFAULT_MATCH_TTL_MS;
    this.now = options.now ?? Date.now;
    this.playerIds = options.playerIds ?? new PlayerIdCache({ now: this.now });
  }

  /**
   * The live roster of a server from `rcon:roster:{serverId}`; empty when the
   * snapshot is absent or unreadable. An unreadable read (Redis down) is not
   * cached, so the next line retries.
   *
   * @param redis - Reader of the roster key; `null` when Redis is unavailable.
   * @param serverId - `servers.id` the line belongs to.
   */
  async roster(redis: RosterRedis | null, serverId: string): Promise<LiveRoster> {
    const cached = this.rosters.get(serverId);
    if (cached && cached.expiresAt > this.now()) return cached;
    const members = await readRoster(redis, serverId);
    if (members === null) return { members: [], teamIndex: buildTeamIndex([]) };
    const roster = {
      members,
      teamIndex: buildTeamIndex(members),
      expiresAt: this.now() + this.rosterTtlMs,
    };
    this.rosters.set(serverId, roster);
    return roster;
  }

  /**
   * The match a line at `occurredAt` belongs to: the newest match of the server
   * that started at or before it, provided it had not ended by then; `null` when
   * that match had already ended (a gap between rounds). It never falls through
   * to an older match, so a round whose end was lost (an open row left behind)
   * cannot capture lines that belong to a later round or to no round (#186).
   *
   * @param db - Database client.
   * @param serverId - `servers.id` the line belongs to.
   * @param occurredAt - Time of the log line.
   */
  async matchId(db: DatabaseClient, serverId: string, occurredAt: Date): Promise<string | null> {
    const cached = this.openMatches.get(serverId);
    if (cached && cached.expiresAt > this.now() && occurredAt >= cached.validFrom) {
      return cached.matchId;
    }
    const [newest] = await db
      .select({ id: matches.id, startedAt: matches.startedAt, endedAt: matches.endedAt })
      .from(matches)
      .where(and(eq(matches.serverId, serverId), lte(matches.startedAt, occurredAt)))
      .orderBy(desc(matches.startedAt))
      .limit(1);
    const match =
      newest && (newest.endedAt === null || newest.endedAt >= occurredAt) ? newest : null;
    if (!match || match.endedAt === null) {
      this.openMatches.set(serverId, {
        matchId: match?.id ?? null,
        validFrom: match?.startedAt ?? occurredAt,
        expiresAt: this.now() + this.matchTtlMs,
      });
    } else {
      this.openMatches.delete(serverId);
    }
    return match?.id ?? null;
  }

  /** Forgets the cached open match of a server; call when a match starts or ends. */
  invalidateMatch(serverId: string): void {
    this.openMatches.delete(serverId);
  }
}

/** Reads the roster players of a server; `[]` when the key is absent, `null` when the read failed. */
async function readRoster(
  redis: RosterRedis | null,
  serverId: string,
): Promise<RosterTeamMember[] | null> {
  if (!redis) return [];
  try {
    const raw = await redis.get(`rcon:roster:${serverId}`);
    if (!raw) return [];
    const snapshot = JSON.parse(raw) as { players?: RosterTeamMember[] };
    return Array.isArray(snapshot.players) ? snapshot.players : [];
  } catch {
    return null;
  }
}
