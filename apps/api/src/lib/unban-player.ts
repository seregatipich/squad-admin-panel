import { moderationActions, servers } from '@squad/db/schema';
import { isBanInForce, PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { removeBanLines } from './bans-cfg.js';
import { isFileNotFoundError } from './bridge-file-errors.js';
import {
  markBansReverted,
  type PlayerIdentity,
  publishModerationEvent,
} from './moderation-enforce.js';
import { hex, sha256 } from './server-configs/common.js';
import {
  ConfigDiskUnreadableError,
  ConfigStaleBaseError,
  type ReloadOutcome,
  writeVersion,
} from './server-configs/write.js';

/** Read-verify-write attempts before giving up on a racing Bans.cfg edit. */
const MAX_BANS_CFG_ATTEMPTS = 3;

function bansCfgPath(serverId: string): string {
  return `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`;
}

/** Input for {@link unbanPlayerOnServer}. */
export interface UnbanPlayerParams {
  playerId: string;
  serverId: string;
  identity: PlayerIdentity;
  actorPlayerId: string;
  actorName: string;
  /** The requesting client's IP, threaded into the `Bans.cfg` config version. */
  actorIp: string | null;
  /** Free-form reason recorded on the `unban` ledger row and the config version. */
  reason: string;
  /**
   * The specific ban row the unban is invoked from. When another unban has
   * already reverted it, nothing is recorded and `already_reverted` is
   * returned.
   */
  targetActionId: string;
  /**
   * Explicit operator attestation allowing a ledger-only revert of an enforced ban whose line
   * cannot be removed from `Bans.cfg` (see {@link unbanPlayerOnServer}).
   */
  acknowledgeLedgerOnly?: boolean;
}

/** Why an unban reverted the ledger without removing a `Bans.cfg` line. */
export type LedgerOnlyReason = 'expired' | 'acknowledged' | 'remote_list';

/** Outcome of {@link unbanPlayerOnServer}. */
export type UnbanPlayerResult =
  | {
      ok: false;
      error:
        | 'bans_cfg_conflict'
        | 'bans_cfg_unavailable'
        | 'already_reverted'
        | 'ban_line_not_found'
        | 'external_server_unban_unsupported';
    }
  | {
      ok: true;
      unbanActionId: string;
      revertedActionIds: string[];
      removedLines: string[];
      reload: ReloadOutcome;
      /**
       * Whether the running game already enforces the file without the line: `false` when a line
       * was removed, because the game reads `Bans.cfg` only at server start and at each match
       * start and `AdminReloadServerConfig` does not re-read it, so it keeps the ban in memory
       * until then. `null` when no file edit was made (a ledger-only revert), where the panel
       * cannot tell. Never `true`: the panel has no signal that the game dropped the ban.
       */
      unbannedInGame: boolean | null;
      /** Set when no `Bans.cfg` line was removed and the ledger alone was reverted. */
      ledgerOnlyReason: LedgerOnlyReason | null;
    };

/** What a player's active (not reverted) account bans on one server say about their `Bans.cfg` lines. */
interface ActiveBanState {
  /**
   * Whether one of the bans is still enforced by the game: permanent, or temporary and not yet
   * expired. An expired temporary ban no longer needs any file edit.
   *
   * The expiry is `context.expires_at` when the row records it, otherwise it is derived from
   * `context.ban_length` and the row's creation time (older rows have no `expires_at`).
   */
  enforced: boolean;
  /**
   * Whether an enforced ban lives in `Bans.cfg` (issued with `AdminBan`, or before the ledger
   * recorded `enforced_via`). `false` while `enforced` is `true` means every enforced ban is held
   * only by the panel's published list, so there is no line to remove.
   */
  enforcedViaFile: boolean;
  /**
   * The identifiers the bans were issued against (`context.target`). The player row may have
   * gained or changed an id since, so these are matched against `Bans.cfg` besides the current
   * ids. A row without the key contributes nothing.
   */
  targets: string[];
}

/**
 * Reads the player's active (not reverted) `ban` rows on `serverId` and summarises them as an
 * {@link ActiveBanState}.
 */
async function loadActiveBanState(
  app: FastifyInstance,
  playerId: string,
  serverId: string,
): Promise<ActiveBanState> {
  const rows = await app.db
    .select({ context: moderationActions.context, createdAt: moderationActions.createdAt })
    .from(moderationActions)
    .where(
      and(
        eq(moderationActions.playerId, playerId),
        eq(moderationActions.serverId, serverId),
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
      ),
    );
  const now = Date.now();
  const bans = rows.map((row) => ({
    context: (row.context ?? {}) as Record<string, unknown>,
    createdAt: row.createdAt,
  }));
  const enforcedBans = bans.filter(({ context, createdAt }) =>
    isBanInForce(context, createdAt, now),
  );
  const enforced = enforcedBans.length > 0;
  const enforcedViaFile = enforcedBans.some(
    ({ context }) => context.enforced_via !== 'remote_list',
  );
  const targets = bans.flatMap(({ context }) =>
    typeof context.target === 'string' && context.target !== '' ? [context.target] : [],
  );
  return { enforced, enforcedViaFile, targets };
}

/**
 * Reads a server's `Bans.cfg` through the bridge.
 *
 * @returns The file content, `''` when the file does not exist, or null when
 *   the read failed for any other reason and the content is unknown.
 */
async function readBansCfg(app: FastifyInstance, path: string): Promise<string | null> {
  try {
    return (await app.bridge.fileRead({ path })).content;
  } catch (err) {
    if (isFileNotFoundError(err)) return '';
    app.log.warn({ err, path }, 'Bans.cfg read failed; unban aborted');
    return null;
  }
}

/**
 * Unbans a player on one server: removes their `Banned:` line(s) from that
 * server's `Bans.cfg` (read-verify-write, retried up to
 * {@link MAX_BANS_CFG_ATTEMPTS} times against a racing concurrent edit before
 * giving up; the write carries the digest of the content read, so a line the game
 * appended in between is never overwritten), marks every active ban row for that player+server reverted,
 * inserts an `unban` ledger row and publishes its event envelope.
 *
 * The player's SteamID64 and EOS id are both matched: the panel bans by EOS id
 * first, so the game's own line is `Banned:<EOS>:...`. So is the identifier each
 * active ban row recorded as its `context.target`, which also finds a line
 * written under an id the player row no longer carries.
 *
 * A file with no matching line, or no `Bans.cfg` at all, is left untouched
 * (no write is attempted). What happens next depends on whether the ban is
 * still in force (permanent, or temporary and not yet expired): an expired ban
 * needs no file edit and the ledger is reverted (`ledgerOnlyReason`
 * `expired`); an enforced ban is refused with `ban_line_not_found` and the
 * ledger is untouched, because the ban may be held elsewhere (remote list, other
 * tool) or the line may use an id the panel does not know. The operator can
 * attest that with `acknowledgeLedgerOnly`, which reverts the ledger alone and
 * records `ledger_only_reason: acknowledged` and `ledger_only_ack_by` on the
 * `unban` row. A player with no id at all (neither a current id nor a recorded
 * `context.target`) gives nothing to look for in the file, so an enforced ban is refused with
 * `ban_line_not_found` the same way, without reading it; `acknowledgeLedgerOnly` reverts the
 * ledger alone, and an expired ban is reverted without it.
 *
 * A ban issued while the server pulled the panel's ban list (`context.enforced_via =
 * 'remote_list'`, see `enforceModerationAction`) has no line in `Bans.cfg`: when every ban in
 * force is of that kind, no file is read or written, external server or not, and the ledger is
 * reverted with `ledgerOnlyReason` `remote_list`. The entry leaves the published list at once
 * and the game drops it at its next match start.
 *
 * An external server's `Bans.cfg` is not reachable from the panel (the bridge
 * only serves files of panel-hosted servers), so an enforced ban there cannot
 * be lifted: the unban is refused with `external_server_unban_unsupported` and
 * the ledger is untouched, instead of reporting a revert the game never saw.
 * The same `acknowledgeLedgerOnly` attestation ("the operator removed the line
 * by hand") reverts the ledger. Bans that already expired need no file edit and
 * are reverted in the ledger.
 *
 * Any other `Bans.cfg` read failure (bridge down, timeout, socket error),
 * including the read that verifies a write, aborts with
 * `bans_cfg_unavailable` before the ledger is touched: an unreadable file is
 * not an empty one, and reverting the ledger then would leave the player
 * banned in game while the panel reports them unbanned.
 *
 * Used by the player-card revert route in `routes/moderation-actions.ts`; it is the one implementation
 * of this `Bans.cfg` surgery.
 *
 * @param app - The Fastify instance (`app.db`, `app.redis`, `app.bridge`).
 * @param params - The player, server, actor and reason for the unban.
 * @returns `{ ok: false, error: 'external_server_unban_unsupported' }` for an
 *   enforced ban on an external server, `{ ok: false, error: 'ban_line_not_found' }` when an
 *   enforced ban on a panel-hosted server has no line in `Bans.cfg`, `{ ok: false, error: 'bans_cfg_conflict' }` when a concurrent
 *   editor kept winning the read-verify-write race, or
 *   `{ ok: false, error: 'bans_cfg_unavailable' }` when `Bans.cfg` could not
 *   be read. Either way the ledger is unchanged and no event is published,
 *   but a write made by an earlier attempt stays in the file and in
 *   `config_versions`; a later request then finds no line and is refused
 *   with `ban_line_not_found` unless it carries the acknowledgement. `{ ok: false, error: 'already_reverted' }` when another unban
 *   reverted `targetActionId` first (no unban row or event is recorded).
 *   Otherwise the ids of the new `unban` row and every reverted ban row.
 */
export async function unbanPlayerOnServer(
  app: FastifyInstance,
  params: UnbanPlayerParams,
): Promise<UnbanPlayerResult> {
  const { serverId, identity } = params;

  let removed: string[] = [];
  let reload: ReloadOutcome = { applied: false, reason: 'not_hot_reload' };
  let ledgerOnlyReason: LedgerOnlyReason | null = null;
  const acknowledged = params.acknowledgeLedgerOnly === true;

  const [server] = await app.db
    .select({ runtime: servers.runtime })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1);
  const external = server?.runtime === 'external';
  const { enforced, enforcedViaFile, targets } = await loadActiveBanState(
    app,
    params.playerId,
    serverId,
  );
  const heldOnlyByRemoteList = enforced && !enforcedViaFile;
  const playerIds = [
    ...new Set(
      [identity.steamId64, identity.eosId, ...targets].filter(
        (id): id is string => id !== null && id !== '',
      ),
    ),
  ];
  if (heldOnlyByRemoteList) {
    ledgerOnlyReason = 'remote_list';
  } else if (external) {
    if (enforced && !acknowledged) return { ok: false, error: 'external_server_unban_unsupported' };
    ledgerOnlyReason = enforced ? 'acknowledged' : 'expired';
  }

  const enforcedByFile = enforced && !external && !heldOnlyByRemoteList;
  if (enforcedByFile && playerIds.length === 0) {
    // No id to look for in the file does not mean no line: the ban is refused like any enforced
    // ban whose line is missing, and only the operator's attestation reverts the ledger alone.
    if (!acknowledged) return { ok: false, error: 'ban_line_not_found' };
    ledgerOnlyReason = 'acknowledged';
  }

  if (playerIds.length > 0 && !external && !heldOnlyByRemoteList) {
    const path = bansCfgPath(serverId);
    let conflict = true;
    for (let attempt = 1; attempt <= MAX_BANS_CFG_ATTEMPTS; attempt++) {
      const current = await readBansCfg(app, path);
      if (current === null) return { ok: false, error: 'bans_cfg_unavailable' };
      const result = removeBanLines(current, playerIds);
      if (result.removed.length === 0) {
        // An earlier attempt of this call already took the line out and its verify read then
        // differed (the game or an editor wrote after it). This read shows no line left, so
        // the unban is done; it is not a ban that was never in the file.
        if (removed.length > 0) {
          conflict = false;
          break;
        }
        if (enforced && !acknowledged) return { ok: false, error: 'ban_line_not_found' };
        ledgerOnlyReason = enforced ? 'acknowledged' : 'expired';
        conflict = false;
        break;
      }

      // The game appends to Bans.cfg on every ban and ignores the panel's lock. The base digest
      // makes the write refuse when the file changed after the read above, instead of
      // overwriting the game's line; the loop then reads the new content and tries again.
      let writeResult: Awaited<ReturnType<typeof writeVersion>>;
      try {
        writeResult = await writeVersion(
          app,
          serverId,
          'Bans.cfg',
          result.content,
          `Unban ${playerIds.join(', ')}: ${params.reason}`,
          params.actorPlayerId,
          params.actorIp,
          { baseSha256: hex(sha256(current)) ?? undefined },
        );
      } catch (err) {
        if (err instanceof ConfigStaleBaseError) continue;
        if (err instanceof ConfigDiskUnreadableError)
          return { ok: false, error: 'bans_cfg_unavailable' };
        throw err;
      }

      // The verify read must equal what was written: that leaves no line for any of the
      // player's ids, and also catches an editor (or the game) re-adding one.
      removed = [...removed, ...result.removed];
      if ('reload' in writeResult && writeResult.reload) reload = writeResult.reload;
      const verify = await readBansCfg(app, path);
      if (verify === null) return { ok: false, error: 'bans_cfg_unavailable' };
      if (verify === result.content) {
        conflict = false;
        break;
      }
    }
    if (conflict) return { ok: false, error: 'bans_cfg_conflict' };
  }

  const revertedActionIds = await markBansReverted(app, {
    playerId: params.playerId,
    serverId,
    actorPlayerId: params.actorPlayerId,
  });
  // A concurrent unban already claimed the target row: it owns the ledger
  // row and the event, so this call records neither.
  if (!revertedActionIds.includes(params.targetActionId)) {
    return { ok: false, error: 'already_reverted' };
  }

  const [inserted] = await app.db
    .insert(moderationActions)
    .values({
      playerId: params.playerId,
      serverId,
      actionType: 'unban',
      authorPlayerId: params.actorPlayerId,
      reason: params.reason,
      context: {
        removed_ban_lines: removed,
        reverted_action_ids: revertedActionIds,
        ...(ledgerOnlyReason ? { ledger_only_reason: ledgerOnlyReason } : {}),
        ...(ledgerOnlyReason === 'acknowledged'
          ? { ledger_only_ack_by: params.actorPlayerId }
          : {}),
      },
    })
    .returning({ id: moderationActions.id });
  if (!inserted) throw new Error('unban moderation action insert returned no row');

  await publishModerationEvent(app, {
    actionId: inserted.id,
    actionType: 'unban',
    actorPlayerId: params.actorPlayerId,
    actorName: params.actorName,
    playerId: params.playerId,
    player: identity,
    serverId,
    reason: params.reason,
    duration: null,
  });

  return {
    ok: true,
    unbanActionId: inserted.id,
    revertedActionIds,
    removedLines: removed,
    reload,
    unbannedInGame: removed.length > 0 ? false : null,
    ledgerOnlyReason,
  };
}
