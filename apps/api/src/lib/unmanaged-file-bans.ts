import {
  type BansCfgObservation,
  type DatabaseClient,
  moderationActions,
  players,
} from '@squad/db';
import { resolveBanExpiry } from '@squad/shared-config';
import { and, eq, inArray, or, sql } from 'drizzle-orm';

/** A `Bans.cfg` line, reduced to the id it bans and its unix expiry (`0` is permanent). */
export interface UnmanagedFileLine {
  /** SteamID64 or EOS id, EOS ids lower-cased. */
  id: string;
  expiryUnix: number;
}

/** A `Bans.cfg` line of a panel-hosted server that no ledger row explains. */
export interface UnmanagedFileBan {
  line: UnmanagedFileLine;
  idKind: 'steam' | 'eos';
  /** The time of the first file read that showed the line (not the moment it was written). */
  firstSeenAt: Date;
  /** The first read that missed the line; `null` while it is in the file. */
  goneAt: Date | null;
  /** `null` is permanent. */
  expiresAt: Date | null;
  /** The panel player the id belongs to; `null` when the panel has no row for it. */
  player: {
    id: string;
    name: string;
    steamId64: string | null;
    eosId: string | null;
  } | null;
}

export interface UnmanagedFileBanQuery {
  serverId: string;
  /** What `config-sync` recorded of the server's `Bans.cfg` (`loadBansCfgObservation`). */
  observation: BansCfgObservation;
  now: Date;
  /** Ids another entry of the view already reports (a ban the game logged); never listed twice. */
  coveredIds: ReadonlySet<string>;
}

/** How long a line that left the file stays in the view, so an operator can see it was removed. */
export const UNMANAGED_FILE_GONE_RETENTION_DAYS = 7;

const lineKey = (line: UnmanagedFileLine) => `${line.id}:${line.expiryUnix}`;

/**
 * Finds the lines of a panel-hosted server's `Bans.cfg` that nothing in the ledger explains: a hand
 * edit, another tool, the game's own automatic kick. Only the stored file observation and the
 * ledger are read; nothing is written to the database or to a game host.
 *
 * A line is reported when it is unexpired and either still in the file, or removed within
 * {@link UNMANAGED_FILE_GONE_RETENTION_DAYS} (`goneAt` set, so an operator sees that it was
 * removed). A ledger `ban` row of the server
 * explains a line when it belongs to the same player (or names the id as its target) and its
 * lifetime overlaps the line's: it was created before the line vanished and, if it ended (reverted
 * by an unban, or past its expiry), it ended after the line first appeared. The overlap is what
 * keeps the line a panel unban removed, or one the unban could not remove, from being reported as
 * hand-written, while a line written after the panel lifted or let expire its own ban is.
 *
 * @param db - The database client.
 * @param query - Server, file observation, reference time and the ids another entry reports.
 * @returns One entry per distinct line, in no particular order.
 */
export async function loadUnmanagedFileBans(
  db: DatabaseClient,
  query: UnmanagedFileBanQuery,
): Promise<UnmanagedFileBan[]> {
  const { serverId, observation, now, coveredIds } = query;
  const nowMs = now.getTime();
  const goneSince = nowMs - UNMANAGED_FILE_GONE_RETENTION_DAYS * 86_400_000;
  const isUnexpired = (line: UnmanagedFileLine) =>
    line.expiryUnix === 0 || line.expiryUnix * 1000 > nowMs;

  const present = new Map(
    observation.present.map((line) => [lineKey(line), { ...line, goneAt: null as Date | null }]),
  );
  const candidates = new Map(present);
  for (const line of observation.gone) {
    const key = lineKey(line);
    if (present.has(key) || line.goneAt.getTime() < goneSince) continue;
    const latest = candidates.get(key);
    if (!latest || (latest.goneAt && latest.goneAt.getTime() < line.goneAt.getTime())) {
      candidates.set(key, { ...line });
    }
  }
  const lines = [...candidates.values()].filter(
    (line) => !coveredIds.has(line.id) && isUnexpired(line),
  );
  if (lines.length === 0) return [];

  const ids = [...new Set(lines.map((line) => line.id))];
  const isSteam = (id: string) => id.length === 17;
  const steamIds = ids.filter(isSteam).map((id) => BigInt(id));
  const eosIds = ids.filter((id) => !isSteam(id));
  const playerRows = await db
    .select({
      id: players.id,
      name: players.canonicalName,
      steamId64: players.steamId64,
      eosId: players.eosId,
    })
    .from(players)
    .where(
      or(
        steamIds.length > 0 ? inArray(players.steamId64, steamIds) : undefined,
        eosIds.length > 0 ? inArray(players.eosId, eosIds) : undefined,
      ),
    );
  const playerById = new Map<string, NonNullable<UnmanagedFileBan['player']>>();
  const playerByLineId = new Map<string, NonNullable<UnmanagedFileBan['player']>>();
  for (const row of playerRows) {
    const player = {
      id: row.id,
      name: row.name,
      steamId64: row.steamId64 === null ? null : String(row.steamId64),
      eosId: row.eosId,
    };
    playerById.set(row.id, player);
    if (player.steamId64) playerByLineId.set(player.steamId64, player);
    if (player.eosId) playerByLineId.set(player.eosId, player);
  }

  const target = sql<string>`lower(${moderationActions.context} ->> 'target')`;
  const ledgerRows = await db
    .select({
      playerId: moderationActions.playerId,
      target,
      createdAt: moderationActions.createdAt,
      revertedAt: moderationActions.revertedAt,
      context: moderationActions.context,
    })
    .from(moderationActions)
    .where(
      and(
        eq(moderationActions.serverId, serverId),
        eq(moderationActions.actionType, 'ban'),
        or(
          playerById.size > 0
            ? inArray(moderationActions.playerId, [...playerById.keys()])
            : undefined,
          inArray(target, ids),
        ),
      ),
    );
  const ledgerLifetimes = ledgerRows.map((row) => ({
    playerId: row.playerId,
    target: row.target,
    start: row.createdAt.getTime(),
    end:
      row.revertedAt?.getTime() ??
      resolveBanExpiry((row.context ?? {}) as Record<string, unknown>, row.createdAt)?.getTime() ??
      Number.POSITIVE_INFINITY,
  }));

  return lines.flatMap((line) => {
    const player = playerByLineId.get(line.id) ?? null;
    const lineStart = line.seenAt.getTime();
    const lineEnd = line.goneAt?.getTime() ?? Number.POSITIVE_INFINITY;
    const explained = ledgerLifetimes.some(
      (row) =>
        (row.target === line.id || (player !== null && row.playerId === player.id)) &&
        row.start <= lineEnd &&
        row.end >= lineStart,
    );
    if (explained) return [];
    return [
      {
        line: { id: line.id, expiryUnix: line.expiryUnix },
        idKind: isSteam(line.id) ? ('steam' as const) : ('eos' as const),
        firstSeenAt: line.seenAt,
        goneAt: line.goneAt,
        expiresAt: line.expiryUnix === 0 ? null : new Date(line.expiryUnix * 1000),
        player,
      },
    ];
  });
}
