import {
  bannedIpRules,
  bannedNameRules,
  mediaFiles,
  mediaLinks,
  moderationActions,
  players,
  servers,
} from '@squad/db/schema';
import { isBanInForce, isValidBanLength, PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { removeBanLines } from '../lib/bans-cfg.js';
import { isFileNotFoundError } from '../lib/bridge-file-errors.js';
import { canViewIps } from '../lib/ip-visibility.js';
import { loadModerationBanStates } from '../lib/moderation-ban-state.js';
import {
  enforceModerationAction,
  markBansReverted,
  type PlayerIdentity,
  publishModerationEvent,
  requiredModerationPermission,
  requireSquadPermissionFor,
} from '../lib/moderation-enforce.js';
import { requestUser } from '../lib/request-user.js';
import { hex, sha256 } from '../lib/server-configs/common.js';
import { ConfigDiskUnreadableError, ConfigStaleBaseError } from '../lib/server-configs/write.js';
import { type ReloadOutcome, writeVersion } from './server-configs.js';

const LIMIT_MAX = 200;
const LIMIT_DEFAULT = 50;
/** Read-verify-write attempts before giving up on a racing Bans.cfg edit. */
const MAX_BANS_CFG_ATTEMPTS = 3;
/** Evidence files attachable to a single action, capped per action. */
const EVIDENCE_MAX = 10;

const playerIdParams = z.object({ playerId: z.guid() });
const actionIdParams = z.object({ id: z.guid() });

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(LIMIT_MAX).default(LIMIT_DEFAULT),
  action_type: z.string().trim().min(1).max(64).optional(),
  server_id: z.guid().optional(),
  /** `true` narrows the list to bans that are still in force (not reverted). */
  active_bans: z.literal('true').optional(),
  cursor: z.guid().optional(),
});

/** Ledger action types that ban a player: Bans.cfg lines and nick/IP rule bans. */
const BAN_ACTION_TYPES = ['ban', 'name_ban', 'ip_ban'];

/** The action types the player-card moderation summary counts. */
const SUMMARY_ACTION_TYPES = ['warn', 'kick', 'ban'] as const;
type SummaryActionType = (typeof SUMMARY_ACTION_TYPES)[number];

const actionBody = z.object({
  server_id: z.guid(),
  action_type: z.enum(['warn', 'kick', 'ban']),
  reason: z.string().trim().min(1).max(300),
  ban_length: z.string().trim().max(32).refine(isValidBanLength, 'invalid ban_length').default('0'),
  source: z.enum(['player_card', 'live_players']).default('player_card'),
  /**
   * Ids of existing, non-deleted `media_files` rows to attach as evidence to the resulting ledger
   * row. Stored as `media_links` (the canonical polymorphic evidence store), never as a column on
   * `moderation_actions`.
   */
  evidence_media_ids: z.array(z.guid()).max(EVIDENCE_MAX).default([]),
});

const revertBody = z.object({
  reason: z.string().trim().min(1).max(300),
  /**
   * Operator attestation that an enforced ban has no line the panel can remove (it was removed
   * by hand, lives on a remote list or in another tool, or never reached the file) so only the
   * ledger is reverted. Recorded in the `unban` context and the audit row.
   */
  acknowledge_ledger_only: z.boolean().optional(),
});

const actionAuthor = alias(players, 'action_author');

/** Row shape of {@link fetchActionRows}, inferred from the schema. */
type ModerationActionApiRow = Awaited<ReturnType<typeof fetchActionRows>>[number];

/** One `media_files` row attached to a moderation action, as serialized into `evidence[]`. */
interface EvidenceItem {
  id: string;
  kind: string;
  external_url: string | null;
  original_filename: string;
  mime_type: string;
  size_bytes: number;
  title: string | null;
  linked_by_player_id: string | null;
  linked_at: string;
}

function bansCfgPath(serverId: string): string {
  return `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`;
}

/** Ledger action types whose `context` carries a player IP (`pattern`, `ip`). */
const IP_ACTION_TYPES = ['ip_ban', 'ip_kick'];

/** The context as the caller may see it: IP fields are nulled without `player:view_ips`. */
function visibleContext(row: ModerationActionApiRow, showIps: boolean): Record<string, unknown> {
  const context = (row.context ?? {}) as Record<string, unknown>;
  if (showIps || !IP_ACTION_TYPES.includes(row.actionType)) return context;
  const redacted = { ...context };
  for (const key of ['pattern', 'ip']) {
    if (key in redacted) redacted[key] = null;
  }
  return redacted;
}

function serializeActionRow(
  row: ModerationActionApiRow,
  showIps: boolean,
  evidence: EvidenceItem[] = [],
) {
  return {
    id: row.id,
    action_type: row.actionType,
    reason: row.reason,
    context: visibleContext(row, showIps),
    created_at: row.createdAt.toISOString(),
    reverted_at: row.revertedAt?.toISOString() ?? null,
    in_force: BAN_ACTION_TYPES.includes(row.actionType)
      ? row.revertedAt === null &&
        isBanInForce((row.context ?? {}) as Record<string, unknown>, row.createdAt, Date.now())
      : null,
    server: row.serverId ? { id: row.serverId, name: row.serverName } : null,
    author: row.authorPlayerId
      ? { kind: 'player' as const, id: row.authorPlayerId, name: row.authorName }
      : { kind: 'system' as const, label: row.authorSystemLabel },
    evidence,
    evidence_count: evidence.length,
  };
}

/**
 * Loads the active (non-soft-deleted) media evidence attached to the given
 * moderation actions, keyed by action id. One query for the whole page — a
 * per-action lookup would be an N+1 on every history read.
 *
 * A `media_links` row pointing at a soft-deleted `media_files` row is skipped
 * rather than removed: detaching is an explicit operator action, and undeleting
 * the file must bring its evidence back.
 */
async function loadEvidenceForActions(
  app: Parameters<FastifyPluginAsync>[0],
  actionIds: string[],
): Promise<Map<string, EvidenceItem[]>> {
  const byAction = new Map<string, EvidenceItem[]>();
  if (actionIds.length === 0) return byAction;

  const rows = await app.db
    .select({
      actionId: mediaLinks.entityId,
      linkedByPlayerId: mediaLinks.linkedByPlayerId,
      linkedAt: mediaLinks.createdAt,
      id: mediaFiles.id,
      kind: mediaFiles.kind,
      externalUrl: mediaFiles.externalUrl,
      originalFilename: mediaFiles.originalFilename,
      mimeType: mediaFiles.mimeType,
      sizeBytes: mediaFiles.sizeBytes,
      title: mediaFiles.title,
    })
    .from(mediaLinks)
    .innerJoin(mediaFiles, eq(mediaFiles.id, mediaLinks.mediaId))
    .where(
      and(
        eq(mediaLinks.entityType, 'moderation_action'),
        inArray(mediaLinks.entityId, actionIds),
        isNull(mediaFiles.deletedAt),
      ),
    )
    .orderBy(mediaLinks.createdAt);

  for (const row of rows) {
    const item: EvidenceItem = {
      id: row.id,
      kind: row.kind,
      external_url: row.externalUrl,
      original_filename: row.originalFilename,
      mime_type: row.mimeType,
      size_bytes: row.sizeBytes,
      title: row.title,
      linked_by_player_id: row.linkedByPlayerId,
      linked_at: row.linkedAt.toISOString(),
    };
    const existing = byAction.get(row.actionId);
    if (existing) existing.push(item);
    else byAction.set(row.actionId, [item]);
  }
  return byAction;
}

/**
 * Moderation-action rows with their author and server names, newest first.
 * Built with the query builder so the row type follows the schema.
 */
async function fetchActionRows(
  app: Parameters<FastifyPluginAsync>[0],
  where: SQL | undefined,
  limit: number,
) {
  return app.db
    .select({
      id: moderationActions.id,
      actionType: moderationActions.actionType,
      reason: moderationActions.reason,
      context: moderationActions.context,
      createdAt: moderationActions.createdAt,
      revertedAt: moderationActions.revertedAt,
      serverId: moderationActions.serverId,
      serverName: servers.displayName,
      authorPlayerId: moderationActions.authorPlayerId,
      authorName: actionAuthor.canonicalName,
      authorSystemLabel: moderationActions.authorSystemLabel,
    })
    .from(moderationActions)
    .leftJoin(actionAuthor, eq(actionAuthor.id, moderationActions.authorPlayerId))
    .leftJoin(servers, eq(servers.id, moderationActions.serverId))
    .where(where)
    .orderBy(desc(moderationActions.createdAt), desc(moderationActions.id))
    .limit(limit);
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
 * Used by the player-card revert route below; it is the one implementation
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

/**
 * Moderation history and enforcement routes: the per-player ledger (`moderation_actions`) that
 * backs the "moderation history" block on the player card, the write path that performs
 * warn/kick/ban from the panel, and the revert path that unbans a player by removing their line(s)
 * from `Bans.cfg` and marking their ban rows reverted. Gated on `panel_access`; the write and
 * revert routes additionally require the role's live-Squad `kick`/`ban` permission.
 *
 * Evidence rides along on the write path: `evidence_media_ids` in the body becomes `media_links`
 * rows with `entity_type='moderation_action'` and comes back out on every read as
 * `evidence[]`/`evidence_count`. `moderation_actions` itself carries no evidence column.
 */
const moderationActionsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/players/:playerId/moderation-actions',
    {
      schema: { params: playerIdParams, querystring: listQuery },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req) => {
      const { playerId } = req.params;
      const {
        limit,
        action_type: actionType,
        server_id: serverId,
        active_bans: activeBans,
        cursor,
      } = req.query;

      const conditions: SQL[] = [eq(moderationActions.playerId, playerId)];
      if (actionType) conditions.push(eq(moderationActions.actionType, actionType));
      if (serverId) conditions.push(eq(moderationActions.serverId, serverId));
      if (activeBans) {
        // Expired temporary bans keep `reverted_at IS NULL`; `isBanInForce` drops them below.
        conditions.push(
          inArray(moderationActions.actionType, BAN_ACTION_TYPES),
          isNull(moderationActions.revertedAt),
        );
      }
      if (cursor) {
        conditions.push(
          sql`(${moderationActions.createdAt}, ${moderationActions.id}) < (SELECT created_at, id FROM moderation_actions WHERE id = ${cursor})`,
        );
      }

      const fetched = await fetchActionRows(app, and(...conditions), limit);
      const now = Date.now();
      const rows = activeBans
        ? fetched.filter((row) =>
            isBanInForce((row.context ?? {}) as Record<string, unknown>, row.createdAt, now),
          )
        : fetched;
      const evidenceByAction = await loadEvidenceForActions(
        app,
        rows.map((row) => row.id),
      );

      return {
        actions: rows.map((row) =>
          serializeActionRow(row, canViewIps(req), evidenceByAction.get(row.id) ?? []),
        ),
      };
    },
  );

  /**
   * The player-card «Сводка» a moderator reads first: how many warns, kicks and
   * bans the player has (all time and the last 30 days), whether a ban is in
   * force now, and the latest of those actions. Reverted rows are not counted,
   * as in the teamkill moderation summary; "banned now" is
   * {@link loadModerationBanStates}, the rule the alt warning uses.
   *
   * @returns `{ warn, kick, ban: { total, last_30d }, active_ban, last_action }`;
   *   `active_ban` is `{ permanent }` or `null`, `last_action` the latest counted row or `null`.
   */
  fast.get(
    '/api/v1/players/:playerId/moderation-summary',
    {
      schema: { params: playerIdParams },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req) => {
      const { playerId } = req.params;
      const counts = await app.db.execute<{
        action_type: SummaryActionType;
        total: number;
        last_30d: number;
      }>(sql`
        SELECT action_type,
               count(*)::int AS total,
               (count(*) FILTER (WHERE created_at > now() - interval '30 days'))::int AS last_30d
        FROM moderation_actions
        WHERE player_id = ${playerId}
          AND reverted_at IS NULL
          AND action_type IN ('warn', 'kick', 'ban')
        GROUP BY action_type
      `);
      const [last] = await app.db
        .select({
          actionType: moderationActions.actionType,
          reason: moderationActions.reason,
          createdAt: moderationActions.createdAt,
        })
        .from(moderationActions)
        .where(
          and(
            eq(moderationActions.playerId, playerId),
            isNull(moderationActions.revertedAt),
            inArray(moderationActions.actionType, [...SUMMARY_ACTION_TYPES]),
          ),
        )
        .orderBy(desc(moderationActions.createdAt), desc(moderationActions.id))
        .limit(1);
      const banState = (await loadModerationBanStates(app.db, [playerId])).get(playerId);

      const byType = new Map(counts.map((row) => [row.action_type, row]));
      const tally = (type: SummaryActionType) => ({
        total: byType.get(type)?.total ?? 0,
        last_30d: byType.get(type)?.last_30d ?? 0,
      });
      return {
        warn: tally('warn'),
        kick: tally('kick'),
        ban: tally('ban'),
        active_ban: banState ? { permanent: banState.permanent } : null,
        last_action: last
          ? {
              action_type: last.actionType,
              reason: last.reason,
              created_at: last.createdAt.toISOString(),
            }
          : null,
      };
    },
  );

  /**
   * Enforces a warn/kick/ban from the player card (or, per `source`, the
   * live-players list) through `enforceModerationAction`: an RCON command
   * via worker-rcon, then the ledger row and event publish, only once the
   * command is confirmed applied.
   */
  fast.post(
    '/api/v1/players/:playerId/moderation-actions',
    {
      schema: { params: playerIdParams, body: actionBody },
      config: { audit: { action: 'moderation.action', resource: 'player' } },
    },
    async (req, reply) => {
      const denied = requireSquadPermissionFor(req, reply, req.body.action_type);
      if (denied) return denied;

      const required = requiredModerationPermission(
        req.body.action_type,
        req.body.ban_length,
        'account',
      );
      if (!requestUser(req).permissions.permissions.has(required)) {
        return reply.code(403).send({ error: 'forbidden', required });
      }

      const [player] = await app.db
        .select({
          steamId64: players.steamId64,
          eosId: players.eosId,
          name: players.canonicalName,
        })
        .from(players)
        .where(eq(players.id, req.params.playerId))
        .limit(1);
      if (!player) return reply.code(404).send({ error: 'player_not_found' });

      const [server] = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(and(eq(servers.id, req.body.server_id), isNull(servers.deletedAt)))
        .limit(1);
      if (!server) return reply.code(404).send({ error: 'server_not_found' });

      const steamId64 = player.steamId64 !== null ? player.steamId64.toString() : null;
      const identity: PlayerIdentity = { eosId: player.eosId, steamId64, name: player.name };
      if (!identity.eosId && !identity.steamId64) {
        return reply.code(400).send({ error: 'target_identity_missing' });
      }

      // Evidence is validated *before* enforcement on purpose: a bad media id
      // must not leave a player banned in-game with no ledger row to revert.
      const evidenceIds = Array.from(new Set(req.body.evidence_media_ids));
      if (evidenceIds.length > 0) {
        const activeMedia = await app.db
          .select({ id: mediaFiles.id })
          .from(mediaFiles)
          .where(and(inArray(mediaFiles.id, evidenceIds), isNull(mediaFiles.deletedAt)));
        const activeIds = new Set(activeMedia.map((row) => row.id));
        const missing = evidenceIds.find((id) => !activeIds.has(id));
        if (missing) {
          return reply.code(400).send({ error: 'evidence_media_not_found', media_id: missing });
        }
      }

      const actor = requestUser(req);
      const result = await enforceModerationAction(app, {
        serverId: server.id,
        playerId: req.params.playerId,
        identity,
        actionType: req.body.action_type,
        reason: req.body.reason,
        banLength: req.body.ban_length,
        actorPlayerId: actor.playerId,
        actorName: actor.canonicalName,
        source: req.body.source,
      });

      if (!result.ok) {
        const { outcome } = result;
        reply.code(502);
        if (!outcome.attempted || !outcome.ok) {
          return {
            error: 'action_failed',
            reason: outcome.reason,
            detail: outcome.attempted ? outcome.detail : undefined,
          };
        }
        // Structurally excluded by enforceModerationAction's own contract (it
        // only returns `ok: false` when the outcome itself was not attempted
        // or not ok) — TypeScript can't express that across the return-type
        // boundary, so this branch stays for exhaustiveness.
        return { error: 'action_failed' };
      }

      if (evidenceIds.length > 0) {
        await app.db.insert(mediaLinks).values(
          evidenceIds.map((mediaId) => ({
            id: uuidv7(),
            mediaId,
            entityType: 'moderation_action',
            entityId: result.actionId,
            linkedByPlayerId: actor.playerId,
          })),
        );
      }

      req.auditSnapshots = {
        targetId: req.params.playerId,
        after: {
          moderation_action_id: result.actionId,
          action_type: req.body.action_type,
          reason: req.body.reason,
          ban_length: req.body.action_type === 'ban' ? req.body.ban_length : null,
          server_id: server.id,
        },
      };

      const rows = await fetchActionRows(app, eq(moderationActions.id, result.actionId), 1);
      const row = rows[0];
      if (!row) throw new Error('moderation action row missing immediately after insert');
      const evidenceByAction = await loadEvidenceForActions(app, [row.id]);

      return {
        action: serializeActionRow(row, canViewIps(req), evidenceByAction.get(row.id) ?? []),
      };
    },
  );

  /**
   * Unbans a player from the player card, delegating the whole operation to
   * {@link unbanPlayerOnServer}: `Bans.cfg` line removal, ledger revert,
   * `unban` row and event publish. Answers `409 bans_cfg_conflict` when a
   * concurrent editor kept winning the read-verify-write race.
   *
   * The 200 body carries `unbanned_in_game`: `false` when a line was removed (the game reads
   * `Bans.cfg` only at server start and at each match start, so it never means the running game
   * already dropped the ban), `null` when no file edit was made.
   */
  fast.post(
    '/api/v1/moderation-actions/:id/revert',
    {
      schema: { params: actionIdParams, body: revertBody },
      // `mod:unban` is the catalogue key for this action (an API token must
      // carry it); the live-Squad `ban` permission is checked on top of it.
      config: {
        permissions: ['mod:unban'],
        squadPermissions: ['ban'],
        audit: { action: 'moderation.revert', resource: 'player' },
      },
    },
    async (req, reply) => {
      const [target] = await app.db
        .select({
          id: moderationActions.id,
          playerId: moderationActions.playerId,
          serverId: moderationActions.serverId,
          actionType: moderationActions.actionType,
          revertedAt: moderationActions.revertedAt,
          context: moderationActions.context,
        })
        .from(moderationActions)
        .where(eq(moderationActions.id, req.params.id))
        .limit(1);
      if (!target) return reply.code(404).send({ error: 'moderation_action_not_found' });
      // The audit row is about the player (resource 'player'), not the
      // moderation_actions row named by `:id`.
      req.auditSnapshots = {
        targetId: target.playerId,
        before: { moderation_action_id: target.id },
      };
      // Rule bans (`name_ban`/`ip_ban`) never wrote a Bans.cfg line,
      // so `unbanPlayerOnServer` does not apply: reverting means deactivating
      // the rule named by `context.rule_id` plus the usual ledger marks.
      const isRuleBan = target.actionType === 'name_ban' || target.actionType === 'ip_ban';
      if (target.actionType !== 'ban' && !isRuleBan) {
        return reply.code(400).send({ error: 'not_a_ban_action' });
      }
      if (target.revertedAt) return reply.code(409).send({ error: 'already_reverted' });
      if (!target.serverId) return reply.code(409).send({ error: 'server_missing' });
      const serverId = target.serverId;

      const [player] = await app.db
        .select({ steamId64: players.steamId64, eosId: players.eosId, name: players.canonicalName })
        .from(players)
        .where(eq(players.id, target.playerId))
        .limit(1);
      if (!player) return reply.code(404).send({ error: 'player_not_found' });
      const steamId64 = player.steamId64 !== null ? player.steamId64.toString() : null;

      const actor = requestUser(req);

      const identity: PlayerIdentity = { eosId: player.eosId, steamId64, name: player.name };

      if (isRuleBan) {
        const ruleIdRaw = (target.context as Record<string, unknown> | null)?.rule_id;
        const ruleId = typeof ruleIdRaw === 'string' ? ruleIdRaw : null;
        const ruleTable = target.actionType === 'name_ban' ? bannedNameRules : bannedIpRules;
        const unbanActionId = await app.db.transaction(async (tx) => {
          const marked = await tx
            .update(moderationActions)
            .set({ revertedAt: new Date(), revertedBy: actor.playerId })
            .where(and(eq(moderationActions.id, target.id), isNull(moderationActions.revertedAt)))
            .returning({ id: moderationActions.id });
          if (marked.length === 0) return null;
          if (ruleId) {
            await tx.update(ruleTable).set({ isActive: false }).where(eq(ruleTable.id, ruleId));
          }
          const [unban] = await tx
            .insert(moderationActions)
            .values({
              playerId: target.playerId,
              serverId,
              actionType: 'unban',
              authorPlayerId: actor.playerId,
              reason: req.body.reason,
              context: {
                reverted_action_ids: [target.id],
                ban_subject: target.actionType === 'name_ban' ? 'nick' : 'ip',
                rule_id: ruleId,
              },
            })
            .returning({ id: moderationActions.id });
          return unban?.id ?? null;
        });
        if (!unbanActionId) return reply.code(409).send({ error: 'already_reverted' });

        req.auditSnapshots = {
          targetId: target.playerId,
          before: { moderation_action_id: target.id },
          after: {
            unban_action_id: unbanActionId,
            reverted_action_ids: [target.id],
            rule_id: ruleId,
            reason: req.body.reason,
          },
        };

        const rows = await fetchActionRows(app, eq(moderationActions.id, unbanActionId), 1);
        const row = rows[0];
        if (!row) throw new Error('unban moderation action row missing immediately after insert');
        return {
          action: serializeActionRow(row, canViewIps(req)),
          removed_lines: 0,
          reload: { applied: false, reason: 'not_hot_reload' },
          unbanned_in_game: null,
        };
      }

      const result = await unbanPlayerOnServer(app, {
        playerId: target.playerId,
        serverId,
        identity,
        actorPlayerId: actor.playerId,
        actorName: actor.canonicalName,
        actorIp: req.ip,
        reason: req.body.reason,
        targetActionId: target.id,
        acknowledgeLedgerOnly: req.body.acknowledge_ledger_only,
      });
      if (!result.ok) {
        reply.code(result.error === 'bans_cfg_unavailable' ? 502 : 409);
        return { error: result.error };
      }

      req.auditSnapshots = {
        targetId: target.playerId,
        before: { moderation_action_id: target.id },
        after: {
          unban_action_id: result.unbanActionId,
          reverted_action_ids: result.revertedActionIds,
          reason: req.body.reason,
          ledger_only_reason: result.ledgerOnlyReason,
          unbanned_in_game: result.unbannedInGame,
        },
      };

      const rows = await fetchActionRows(app, eq(moderationActions.id, result.unbanActionId), 1);
      const row = rows[0];
      if (!row) throw new Error('unban moderation action row missing immediately after insert');

      // A just-inserted `unban` row cannot have evidence attached yet, so the
      // serializer's empty default is exact — no evidence query is issued.
      return {
        action: serializeActionRow(row, canViewIps(req)),
        removed_lines: result.removedLines.length,
        reload: result.reload,
        unbanned_in_game: result.unbannedInGame,
        ledger_only_reason: result.ledgerOnlyReason,
      };
    },
  );
};

export default moderationActionsRoutes;
