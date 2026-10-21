import { isBanInForce, parseBanLine } from '@squad/shared-config';

/**
 * Read-only comparison of the panel's ban ledger with a server's `Bans.cfg`. It backs the
 * `scripts/bans-drift-report.ts` dry run (see `docs/operations/bans-drift-report.md`) and never
 * writes anything: the caller supplies the ledger rows and a copy of the file.
 */

/** One `ban` row of `moderation_actions` with the identifiers of its player. */
export interface LedgerBan {
  id: string;
  playerId: string;
  createdAt: Date;
  /** `reverted_at`: set when an unban marked the ban reverted. */
  revertedAt: Date | null;
  /** `moderation_actions.context` (`ban_length`, `expires_at`, `target`, `enforced_via`). */
  context: Readonly<Record<string, unknown>>;
  steamId64: string | null;
  eosId: string | null;
}

/**
 * - `reverted_but_line_present`: the ledger says unbanned, but the file still holds a line of the
 *   player that has not expired ("unbanned on paper").
 * - `active_but_line_missing`: the ledger says banned and in force, but the file has no line of the
 *   player (removed by hand, held by another tool, or never written). A ban recorded as held by the
 *   panel's remote list (`context.enforced_via = 'remote_list'`) has no line by design and is not
 *   reported while the server still pulls the list; once it stops pulling, nothing enforces the
 *   ban and it is reported like any other.
 */
export type BanDriftKind = 'reverted_but_line_present' | 'active_but_line_missing';

/** One disagreement between the ledger and the file. */
export interface BanDriftFinding {
  kind: BanDriftKind;
  banId: string;
  playerId: string;
  /** The ids the ban was matched on (SteamID64, EOS id, recorded `context.target`), lower-cased. */
  ids: string[];
  /** The matching file lines, verbatim; empty for `active_but_line_missing`. */
  lines: string[];
}

/** The ids a ban row can appear under in `Bans.cfg`, lower-cased and de-duplicated. */
function idsOf(ban: LedgerBan): string[] {
  const target = typeof ban.context.target === 'string' ? ban.context.target : null;
  const ids = [ban.steamId64, ban.eosId, target].filter(
    (id): id is string => id !== null && id !== '',
  );
  return [...new Set(ids.map((id) => id.toLowerCase()))];
}

/**
 * Compares the account-ban ledger rows of ONE server with that server's `Bans.cfg`.
 *
 * A reverted ban whose player still has an unexpired line is a finding (once per player) unless
 * the player also has an active ban row on the server: that row owns the line. An active, in-force ban is a finding
 * when the player has no line at all and the ban is not held by the remote list of a server that
 * still pulls it. Expired lines (`<unix>` in the past) and expired bans are
 * not findings: the game no longer enforces them.
 *
 * @param bans - Every `ban` row of the server, reverted or not.
 * @param bansCfg - The server's `Bans.cfg` content.
 * @param now - The reference time.
 * @param serverPullsBanList - Whether the server is seen pulling the panel's ban list (a bound
 *   `bans` token fetched within `BAN_LIST_PULL_WINDOW_MS`, as `loadRemoteListPullState` reads it).
 *   Only then does a `remote_list` ban count as held without a file line.
 * @returns The disagreements, in the order of `bans`.
 */
export function findBanDrift(
  bans: readonly LedgerBan[],
  bansCfg: string,
  now: Date,
  serverPullsBanList: boolean,
): BanDriftFinding[] {
  const linesById = new Map<string, { raw: string; permanentOrFuture: boolean }[]>();
  for (const raw of bansCfg.split(/\r\n|\n/)) {
    const parsed = parseBanLine(raw);
    if (parsed === null) continue;
    const entry = {
      raw,
      permanentOrFuture: parsed.expiryUnix === 0 || parsed.expiryUnix * 1000 > now.getTime(),
    };
    linesById.set(parsed.id, [...(linesById.get(parsed.id) ?? []), entry]);
  }

  const playersWithActiveBan = new Set(
    bans.filter((ban) => ban.revertedAt === null).map((ban) => ban.playerId),
  );
  const revertedReported = new Set<string>();
  const findings: BanDriftFinding[] = [];
  for (const ban of bans) {
    const ids = idsOf(ban);
    const matches = ids.flatMap((id) => linesById.get(id) ?? []);
    if (ban.revertedAt !== null) {
      const live = matches.filter((line) => line.permanentOrFuture);
      // One finding per player: a player reverted several times shows the same lines each time.
      if (
        live.length > 0 &&
        !playersWithActiveBan.has(ban.playerId) &&
        !revertedReported.has(ban.playerId)
      ) {
        revertedReported.add(ban.playerId);
        findings.push({
          kind: 'reverted_but_line_present',
          banId: ban.id,
          playerId: ban.playerId,
          ids,
          lines: live.map((line) => line.raw),
        });
      }
      continue;
    }
    // A ban held only by the published list has no line in the file by design, but only while the
    // game fetches that list; a server that stopped pulling enforces it nowhere.
    const heldByRemoteList = ban.context.enforced_via === 'remote_list' && serverPullsBanList;
    if (
      matches.length === 0 &&
      !heldByRemoteList &&
      isBanInForce(ban.context, ban.createdAt, now.getTime())
    ) {
      findings.push({
        kind: 'active_but_line_missing',
        banId: ban.id,
        playerId: ban.playerId,
        ids,
        lines: [],
      });
    }
  }
  return findings;
}
