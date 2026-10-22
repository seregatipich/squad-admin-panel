import {
  type BansCfgObservation,
  type DatabaseClient,
  moderationActions,
  players,
} from '@squad/db';
import { banLineExpiryDate, resolveBanExpiry } from '@squad/shared-config';
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm';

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
  /** Most entries returned; the newest by first read win. The rest are only counted. */
  limit: number;
  /** What `config-sync` recorded of the server's `Bans.cfg` (`loadBansCfgObservation`). */
  observation: BansCfgObservation;
  now: Date;
  /** Ids another entry of the view already reports (a ban the game logged); never listed twice. */
  coveredIds: ReadonlySet<string>;
}

/** The unmanaged lines of one server's file that a single view lists; the rest are only counted. */
export const UNMANAGED_FILE_BANS_LIMIT = 500;

/** How long a line that left the file stays in the view, so an operator can see it was removed. */
export const UNMANAGED_FILE_GONE_RETENTION_DAYS = 7;

/** Largest gap between two expiries (ledger, game log, file line) that still counts as the same one. */
export const EXPIRY_TOLERANCE_MS = 5_000;

/** Ids per query: a statement binds at most 65,535 parameters, and a ledger query binds two lists. */
const LOOKUP_CHUNK_SIZE = 5_000;

/** The unmanaged lines of a server's file: at most `limit` of them, and how many there are. */
export interface UnmanagedFileBans {
  bans: UnmanagedFileBan[];
  /** Every unmanaged line, before the limit. */
  total: number;
}

function chunked<T>(items: readonly T[]): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += LOOKUP_CHUNK_SIZE) {
    chunks.push(items.slice(start, start + LOOKUP_CHUNK_SIZE));
  }
  return chunks;
}

/** When a ledger `ban` row held: from creation to its revert or expiry, and the expiry it carries. */
interface Lifetime {
  start: number;
  end: number;
  /** The row's own expiry, ignoring a revert; infinite when permanent. */
  expiry: number;
}

const lineKey = (line: UnmanagedFileLine) => `${line.id}:${line.expiryUnix}`;

/**
 * Finds the lines of a panel-hosted server's `Bans.cfg` that nothing in the ledger explains: a hand
 * edit, another tool, the game's own automatic kick. Only the stored file observation and the
 * ledger are read; nothing is written to the database or to a game host.
 *
 * A line is reported when it is unexpired and either still in the file, or removed within
 * {@link UNMANAGED_FILE_GONE_RETENTION_DAYS} (`goneAt` set, so an operator sees that it was
 * removed). A ledger `ban` row of the server
 * explains a line when it belongs to the same player (or names the id as its target), its
 * lifetime overlaps the line's, and the line does not outlast it. The lifetime overlap: it was
 * created before the line vanished and, if it ended (reverted by an unban, or past its expiry), it
 * ended after the line first appeared. It is what keeps the line a panel unban removed, or one the
 * unban could not remove, from being reported as hand-written, while a line written after the panel
 * lifted or let expire its own ban is. The expiry rule keeps a longer hand-written line (a
 * permanent one next to a one-day ledger ban) from hiding behind the shorter ban: the line is
 * explained only when it expires no later than the ledger's expiry plus {@link EXPIRY_TOLERANCE_MS}
 * (a permanent ledger ban covers any line). A line whose expiry no date can hold counts as
 * permanent ({@link banLineExpiryDate}).
 *
 * Ids are looked up in chunks, so a file of any size stays within the bind-parameter limit of one
 * statement; the result is cut to `query.limit` entries, newest first read first.
 *
 * @param db - The database client.
 * @param query - Server, limit, file observation, reference time and the ids another entry reports.
 * @returns The newest `limit` unmanaged lines and the count of all of them.
 */
export async function loadUnmanagedFileBans(
  db: DatabaseClient,
  query: UnmanagedFileBanQuery,
): Promise<UnmanagedFileBans> {
  const { serverId, limit, observation, now, coveredIds } = query;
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
  if (lines.length === 0) return { bans: [], total: 0 };

  const ids = [...new Set(lines.map((line) => line.id))];
  const isSteam = (id: string) => id.length === 17;
  const steamIds = ids.filter(isSteam).map((id) => BigInt(id));
  const eosIds = ids.filter((id) => !isSteam(id));
  const playerById = new Map<string, NonNullable<UnmanagedFileBan['player']>>();
  const playerByLineId = new Map<string, NonNullable<UnmanagedFileBan['player']>>();
  const playerColumns = {
    id: players.id,
    name: players.canonicalName,
    steamId64: players.steamId64,
    eosId: players.eosId,
  };
  const rememberPlayers = (
    rows: { id: string; name: string; steamId64: bigint | null; eosId: string | null }[],
  ) => {
    for (const row of rows) {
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
  };
  for (const chunk of chunked(steamIds)) {
    rememberPlayers(
      await db.select(playerColumns).from(players).where(inArray(players.steamId64, chunk)),
    );
  }
  for (const chunk of chunked(eosIds)) {
    rememberPlayers(
      await db.select(playerColumns).from(players).where(inArray(players.eosId, chunk)),
    );
  }

  const target = sql<string>`lower(${moderationActions.context} ->> 'target')`;
  const ledgerColumns = {
    playerId: moderationActions.playerId,
    target,
    createdAt: moderationActions.createdAt,
    revertedAt: moderationActions.revertedAt,
    context: moderationActions.context,
  };
  const serverBans = and(
    eq(moderationActions.serverId, serverId),
    eq(moderationActions.actionType, 'ban'),
  );
  const selectLedgerRows = (condition: SQL | undefined) =>
    db.select(ledgerColumns).from(moderationActions).where(and(serverBans, condition));
  const ledgerRows: Awaited<ReturnType<typeof selectLedgerRows>> = [];
  for (const chunk of chunked([...playerById.keys()])) {
    ledgerRows.push(...(await selectLedgerRows(inArray(moderationActions.playerId, chunk))));
  }
  for (const chunk of chunked(ids)) {
    ledgerRows.push(...(await selectLedgerRows(inArray(target, chunk))));
  }

  // Lifetimes indexed by what a line matches them through, so a file of tens of thousands of lines
  // is not compared with every ledger row.
  const lifetimesByKey = new Map<string, Lifetime[]>();
  for (const row of ledgerRows) {
    const expiry = resolveBanExpiry((row.context ?? {}) as Record<string, unknown>, row.createdAt);
    const lifetime = {
      start: row.createdAt.getTime(),
      end: row.revertedAt?.getTime() ?? expiry?.getTime() ?? Number.POSITIVE_INFINITY,
      expiry: expiry?.getTime() ?? Number.POSITIVE_INFINITY,
    };
    for (const key of [`id:${row.target}`, `player:${row.playerId}`]) {
      const sameKey = lifetimesByKey.get(key);
      if (sameKey) sameKey.push(lifetime);
      else lifetimesByKey.set(key, [lifetime]);
    }
  }

  const unmanaged = lines.flatMap((line): UnmanagedFileBan[] => {
    const player = playerByLineId.get(line.id) ?? null;
    const lineStart = line.seenAt.getTime();
    const lineEnd = line.goneAt?.getTime() ?? Number.POSITIVE_INFINITY;
    const expiresAt = banLineExpiryDate(line.expiryUnix);
    const lineExpiry = expiresAt?.getTime() ?? Number.POSITIVE_INFINITY;
    const candidates = [
      ...(lifetimesByKey.get(`id:${line.id}`) ?? []),
      ...(player ? (lifetimesByKey.get(`player:${player.id}`) ?? []) : []),
    ];
    const explained = candidates.some(
      (row) =>
        row.start <= lineEnd &&
        row.end >= lineStart &&
        lineExpiry <= row.expiry + EXPIRY_TOLERANCE_MS,
    );
    if (explained) return [];
    return [
      {
        line: { id: line.id, expiryUnix: line.expiryUnix },
        idKind: isSteam(line.id) ? 'steam' : 'eos',
        firstSeenAt: line.seenAt,
        goneAt: line.goneAt,
        expiresAt,
        player,
      },
    ];
  });
  unmanaged.sort(
    (a, b) =>
      b.firstSeenAt.getTime() - a.firstSeenAt.getTime() || a.line.id.localeCompare(b.line.id),
  );
  return { bans: unmanaged.slice(0, limit), total: unmanaged.length };
}
