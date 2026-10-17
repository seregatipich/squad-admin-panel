import { BAN_LENGTH_PATTERN, formatBanLine } from '@squad/shared-config';

/**
 * Pure helpers for outbound banlist federation: turning
 * `moderation_actions` ban rows into the public `squad_cfg`/`json` banlist
 * views served by `GET /api/v1/public/banlist`. Kept free of DB/Fastify
 * concerns so they can be unit-tested directly.
 */

export type BanlistPublishScope = 'all_active' | 'permanent_only';

/**
 * Milliseconds per `AdminBan` duration unit. Exported so the SQL prefilter in
 * `routes/public-banlist.ts` computes expiry with exactly the same table.
 */
export const BAN_LENGTH_UNIT_MILLISECONDS: Readonly<Record<string, number>> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
  // Calendar-approximate, matching the RCON worker's "M"/"y" convention.
  M: 2_592_000_000,
  y: 31_536_000_000,
};

/**
 * Resolves a Squad `AdminBan` duration string (see `buildAdminBanCommand` in
 * `apps/workers/src/rcon/commands.ts`) to an absolute expiry `Date`, or
 * `null` for a permanent ban.
 *
 * Grammar: a bare number of days, or a number followed by a unit suffix
 * (`s`/`m`/`h`/`d`/`w`/`M`/`y`); `0` (with or without a unit) means
 * permanent. A missing, empty, or malformed value, and a duration too long
 * to represent as a `Date`, is also treated as permanent — this matches `AdminBan`'s own `'0'` default and errs on the
 * side of not under-publishing an enforcement action.
 */
export function parseBanLengthToExpiry(
  banLength: string | null | undefined,
  issuedAt: Date,
): Date | null {
  const trimmed = (banLength ?? '').trim();
  if (trimmed.length === 0) return null;

  const match = BAN_LENGTH_PATTERN.exec(trimmed);
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount === 0) return null;

  const unit = match[2] ?? 'd';
  const unitMs = BAN_LENGTH_UNIT_MILLISECONDS[unit] ?? BAN_LENGTH_UNIT_MILLISECONDS.d ?? 86_400_000;
  const expiry = new Date(issuedAt.getTime() + amount * unitMs);
  // A duration past the Date range (e.g. '300000y') yields an Invalid Date, which
  // `expiresAt > now` reads as "already expired"; treat it as permanent.
  if (Number.isNaN(expiry.getTime())) return null;
  return expiry;
}

/** A single `moderation_actions` ban row as read from the database. */
export interface ModerationBanRow {
  /** Groups rows that target the same player for dedup purposes. */
  playerId: string;
  steamId64: string | null;
  eosId: string | null;
  nickname: string | null;
  reason: string | null;
  /** `context.ban_length` from the moderation_actions row. */
  banLength: string | null;
  issuedAt: Date;
  revertedAt: Date | null;
  admin: string | null;
}

/** One player's entry in the published banlist, in either output format. */
export interface BanlistEntry {
  steamId64: string | null;
  eosId: string | null;
  nickname: string | null;
  reason: string | null;
  issuedAt: Date;
  /** `null` means permanent. */
  expiresAt: Date | null;
  admin: string | null;
}

function toEntry(row: ModerationBanRow): BanlistEntry & { expiresAtMs: number | null } {
  const expiresAt = parseBanLengthToExpiry(row.banLength, row.issuedAt);
  return {
    steamId64: row.steamId64,
    eosId: row.eosId,
    nickname: row.nickname,
    reason: row.reason,
    issuedAt: row.issuedAt,
    expiresAt,
    admin: row.admin,
    expiresAtMs: expiresAt ? expiresAt.getTime() : null,
  };
}

/**
 * Builds the deduplicated, filtered list of ban entries to publish.
 *
 * - Reverted bans (`revertedAt` set) are dropped.
 * - Expired temporary bans (`expiresAt <= now`) are dropped.
 * - `scope === 'permanent_only'` additionally drops every temporary ban.
 * - Multiple ban rows for the same player are deduplicated, keeping the
 *   permanent one if any exists, otherwise the one with the latest expiry;
 *   ties go to the most recently issued row.
 * - The result is ordered by `playerId`, independent of the input row order,
 *   so identical ban sets always serialize to identical bodies (and ETags).
 */
export function buildBanlistEntries(
  rows: readonly ModerationBanRow[],
  scope: BanlistPublishScope,
  now: Date,
): BanlistEntry[] {
  const nowMs = now.getTime();
  const byPlayer = new Map<string, ModerationBanRow[]>();

  for (const row of rows) {
    if (row.revertedAt != null) continue;
    const existing = byPlayer.get(row.playerId);
    if (existing) existing.push(row);
    else byPlayer.set(row.playerId, [row]);
  }

  const out: BanlistEntry[] = [];
  const playerIds = [...byPlayer.keys()].sort();
  for (const playerId of playerIds) {
    const playerRows = byPlayer.get(playerId) ?? [];
    const candidates = [...playerRows]
      .sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime())
      .map(toEntry)
      .filter((entry) => entry.expiresAtMs === null || entry.expiresAtMs > nowMs)
      .filter((entry) => scope !== 'permanent_only' || entry.expiresAtMs === null);

    if (candidates.length === 0) continue;

    const permanent = candidates.find((entry) => entry.expiresAtMs === null);
    const chosen =
      permanent ??
      candidates.reduce((latest, entry) =>
        (entry.expiresAtMs ?? 0) > (latest.expiresAtMs ?? 0) ? entry : latest,
      );

    const { expiresAtMs: _expiresAtMs, ...entry } = chosen;
    out.push(entry);
  }

  return out;
}

/**
 * Formats entries as a Squad `Bans.cfg`-style body: one line per entry (`formatBanLine` from
 * `@squad/shared-config`), `Banned:<id>:<unix-expiry>` (`0` for permanent) followed by an optional
 * `// <reason>` trailer. Consumed by `parseSquadBansCfg` on the subscribing side
 * (`apps/workers/src/ban-sync/adapters/squad-bans-cfg.ts`).
 *
 * The id is the SteamID64 when the player has one, which keeps older Steam-only subscribers
 * working, and the EOS id otherwise. Never both: a subscriber would store two `external_bans` rows
 * for one ban and enforce it twice. Entries with neither id are skipped.
 */
export function formatSquadBansCfg(entries: readonly BanlistEntry[]): string {
  const lines: string[] = [];
  for (const entry of entries) {
    const id = entry.steamId64 || entry.eosId;
    if (!id) continue;
    const expiryUnix = entry.expiresAt ? Math.floor(entry.expiresAt.getTime() / 1000) : 0;
    lines.push(formatBanLine({ id, expiryUnix, reason: entry.reason }));
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

function singleLine(value: string | null): string {
  if (!value) return '';
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Formats entries as the body of a remote ban list a Squad server pulls
 * through `RemoteBanListHosts.cfg`: one `<SteamID64>:<unix-expiry> //reason`
 * line per ban (`0` for permanent), the bare shape of Offworld's own global
 * list (`gamefiles.offworldindustries.net/squad/bans/global-bans.cfg`, which
 * the game loads on every server). Unlike {@link formatSquadBansCfg} there is
 * no `Banned:` prefix, because the game's remote-list reader is only known to
 * accept the bare form. Entries without a SteamID64 cannot be written in it
 * and are counted in a trailing comment instead of being dropped silently.
 *
 * @param entries - Active bans, as returned by {@link buildBanlistEntries}.
 * @returns The list body with CRLF line endings, as Squad writes its own files.
 */
export function formatRemoteBanList(entries: readonly BanlistEntry[]): string {
  const lines: string[] = [];
  let withoutSteamId = 0;
  for (const entry of entries) {
    if (!entry.steamId64) {
      withoutSteamId += 1;
      continue;
    }
    const unixExpiry = entry.expiresAt ? Math.floor(entry.expiresAt.getTime() / 1000) : 0;
    const reason = singleLine(entry.reason);
    lines.push(
      reason ? `${entry.steamId64}:${unixExpiry} //${reason}` : `${entry.steamId64}:${unixExpiry}`,
    );
  }
  if (withoutSteamId > 0) {
    lines.push(
      `// ${withoutSteamId} ban(s) without a SteamID64 are not representable in this list`,
    );
  }
  return lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '';
}
