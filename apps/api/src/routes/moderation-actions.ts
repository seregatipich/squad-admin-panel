import {
  bannedIpRules,
  bannedNameRules,
  mediaFiles,
  mediaLinks,
  moderationActions,
  players,
  servers,
} from '@squad/db/schema';
import { isValidBanLength, PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { and, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { removeBanLines } from '../lib/bans-cfg.js';
import { isFileNotFoundError } from '../lib/bridge-file-errors.js';
import {
  enforceModerationAction,
  markBansReverted,
  type PlayerIdentity,
  publishModerationEvent,
} from '../lib/moderation-enforce.js';
import { panelGuard } from '../lib/panel-guard.js';
import { type ReloadOutcome, writeVersion } from './server-configs.js';

const LIMIT_MAX = 200;
const LIMIT_DEFAULT = 50;
/** Read-verify-write attempts before giving up on a racing Bans.cfg edit. */
const MAX_BANS_CFG_ATTEMPTS = 3;
/** Evidence files attachable to a single action, mirroring `reports.ts`'s per-report cap. */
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

const actionBody = z.object({
  server_id: z.guid(),
  action_type: z.enum(['warn', 'kick', 'ban']),
  reason: z.string().trim().min(1).max(300),
  ban_length: z.string().trim().max(32).refine(isValidBanLength, 'invalid ban_length').default('0'),
  source: z.enum(['player_card', 'live_players']).default('player_card'),
  /**
   * Evidence (MOD-3, #60): ids of existing, non-deleted `media_files` rows to
   * attach to the resulting ledger row. Stored as `media_links` — the
   * canonical polymorphic evidence store (VIDEO-2, #158) — never as a column
   * on `moderation_actions`.
   */
  evidence_media_ids: z.array(z.guid()).max(EVIDENCE_MAX).default([]),
});

const revertBody = z.object({
  reason: z.string().trim().min(1).max(300),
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

/**
 * Guards a warn/kick/ban/unban write route. Mirrors `external-bans.ts`'s
 * `localBanGuard`: warn/kick require the role's live-Squad `kick`
 * permission, ban/unban require `ban` — the same squad permission that
 * gates the catalog keys in `derivePanelPermissions` (`rbac.ts`), checked
 * again here since the route, not just the catalog, is the actual
 * enforcement point.
 */
function moderationWriteGuard(
  req: FastifyRequest,
  reply: FastifyReply,
  actionType: 'warn' | 'kick' | 'ban',
): { error: string; required?: string } | null {
  const denied = panelGuard(req, reply);
  if (denied) return denied;
  const required = actionType === 'ban' ? 'ban' : 'kick';
  if (!req.user?.permissions.squadPermissions.has(required)) {
    reply.code(403);
    return { error: 'forbidden', required };
  }
  return null;
}

function serializeActionRow(row: ModerationActionApiRow, evidence: EvidenceItem[] = []) {
  return {
    id: row.id,
    action_type: row.actionType,
    reason: row.reason,
    context: row.context ?? {},
    report_id: row.reportId,
    created_at: row.createdAt.toISOString(),
    reverted_at: row.revertedAt ? row.revertedAt.toISOString() : null,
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
 * moderation actions, keyed by action id. One query for the whole page, in the
 * shape of `reports.ts`'s `loadEvidenceForReports` — a per-action lookup would
 * be an N+1 on every history read.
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
      reportId: moderationActions.reportId,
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
  /** Extra `context` jsonb keys for the `unban` row (e.g. `appeal_id`). */
  extraContext?: Record<string, unknown>;
}

/** Outcome of {@link unbanPlayerOnServer}. */
export type UnbanPlayerResult =
  | { ok: false; error: 'bans_cfg_conflict' | 'bans_cfg_unavailable' | 'already_reverted' }
  | {
      ok: true;
      unbanActionId: string;
      revertedActionIds: string[];
      removedLines: string[];
      reload: ReloadOutcome;
    };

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
 * giving up), marks every active ban row for that player+server reverted,
 * inserts an `unban` ledger row and publishes its EVT-1 envelope.
 *
 * A file with no matching line, or no `Bans.cfg` at all, is left untouched —
 * no write is attempted — but the ledger is still updated, since the
 * database, not the file, is the source of truth for whether a player is
 * banned. A player with no SteamID64 has no representable `Bans.cfg` line at
 * all, so only the ledger is updated.
 *
 * Any other `Bans.cfg` read failure (bridge down, timeout, socket error),
 * including the read that verifies a write, aborts with
 * `bans_cfg_unavailable` before the ledger is touched: an unreadable file is
 * not an empty one, and reverting the ledger then would leave the player
 * banned in game while the panel reports them unbanned (#40, #206).
 *
 * Shared by the player-card revert route below and the appeal-approval path
 * (MOD-5, `appeals.ts`) — an approved appeal *is* an unban, and there must be
 * exactly one implementation of this `Bans.cfg` surgery.
 *
 * @param app - The Fastify instance (`app.db`, `app.redis`, `app.bridge`).
 * @param params - The player, server, actor and reason for the unban.
 * @returns `{ ok: false, error: 'bans_cfg_conflict' }` when a concurrent
 *   editor kept winning the read-verify-write race, or
 *   `{ ok: false, error: 'bans_cfg_unavailable' }` when `Bans.cfg` could not
 *   be read. Either way the ledger is unchanged and no event is published,
 *   but a write made by an earlier attempt stays in the file and in
 *   `config_versions`; a retry then finds no line and just updates the
 *   ledger. `{ ok: false, error: 'already_reverted' }` when another unban
 *   reverted `targetActionId` first (no unban row or event is recorded).
 *   Otherwise the ids of the new `unban` row and every reverted ban row.
 */
export async function unbanPlayerOnServer(
  app: FastifyInstance,
  params: UnbanPlayerParams,
): Promise<UnbanPlayerResult> {
  const { serverId, identity } = params;
  const steamId64 = identity.steamId64;

  let removed: string[] = [];
  let reload: ReloadOutcome = { applied: false, reason: 'not_hot_reload' };

  if (steamId64 !== null) {
    const path = bansCfgPath(serverId);
    let conflict = true;
    for (let attempt = 1; attempt <= MAX_BANS_CFG_ATTEMPTS; attempt++) {
      const current = await readBansCfg(app, path);
      if (current === null) return { ok: false, error: 'bans_cfg_unavailable' };
      const result = removeBanLines(current, steamId64);
      if (result.removed.length === 0) {
        removed = [];
        conflict = false;
        break;
      }

      const writeResult = await writeVersion(
        app,
        serverId,
        'Bans.cfg',
        result.content,
        `Unban ${steamId64}: ${params.reason}`,
        params.actorPlayerId,
        params.actorIp,
      );

      const verify = await readBansCfg(app, path);
      if (verify === null) return { ok: false, error: 'bans_cfg_unavailable' };
      if (verify === result.content) {
        removed = result.removed;
        if ('reload' in writeResult && writeResult.reload) reload = writeResult.reload;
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
        ...params.extraContext,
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
    reportId: null,
    reason: params.reason,
    duration: null,
  });

  return {
    ok: true,
    unbanActionId: inserted.id,
    revertedActionIds,
    removedLines: removed,
    reload,
  };
}

/**
 * Moderation history and enforcement routes: the per-player ledger
 * (`moderation_actions`) that backs the "moderation history" block on the
 * player card, plus (MOD-2, #59) the write path that actually performs
 * warn/kick/ban from the panel and the revert path that unbans a player —
 * removing their line(s) from `Bans.cfg` and marking their ban rows
 * reverted. Gated on `panel_access`; the write and revert routes
 * additionally require the role's live-Squad `kick`/`ban` permission.
 *
 * Evidence (MOD-3, #60) rides along on the write path — `evidence_media_ids`
 * in the body becomes `media_links` rows with `entity_type='moderation_action'`
 * — and comes back out on every read as `evidence[]`/`evidence_count`. The
 * link table is the canonical store (VIDEO-2, #158); `moderation_actions`
 * itself carries no evidence column.
 */
const moderationActionsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/players/:playerId/moderation-actions',
    {
      schema: { params: playerIdParams, querystring: listQuery },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req, reply) => {
      const denied = panelGuard(req, reply);
      if (denied) return denied;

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

      const rows = await fetchActionRows(app, and(...conditions), limit);
      const evidenceByAction = await loadEvidenceForActions(
        app,
        rows.map((row) => row.id),
      );

      return {
        actions: rows.map((row) => serializeActionRow(row, evidenceByAction.get(row.id) ?? [])),
      };
    },
  );

  /**
   * Enforces a warn/kick/ban from the player card (or, per `source`, the
   * live-players list) through `enforceModerationAction`: an RCON command
   * via worker-rcon, then the ledger row and EVT-1 publish, only once the
   * command is confirmed applied.
   */
  fast.post(
    '/api/v1/players/:playerId/moderation-actions',
    {
      schema: { params: playerIdParams, body: actionBody },
      config: { audit: { action: 'moderation.action', resource: 'player' } },
    },
    async (req, reply) => {
      const denied = moderationWriteGuard(req, reply, req.body.action_type);
      if (denied) return denied;

      const [player] = await app.db
        .select({
          steamId64: players.steamId64,
          eosId: players.eosId,
          name: players.canonicalName,
        })
        .from(players)
        .where(eq(players.id, req.params.playerId))
        .limit(1);
      if (!player) {
        reply.code(404);
        return { error: 'player_not_found' };
      }

      const [server] = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(and(eq(servers.id, req.body.server_id), isNull(servers.deletedAt)))
        .limit(1);
      if (!server) {
        reply.code(404);
        return { error: 'server_not_found' };
      }

      const steamId64 = player.steamId64 !== null ? player.steamId64.toString() : null;
      const identity: PlayerIdentity = { eosId: player.eosId, steamId64, name: player.name };
      if (!identity.eosId && !identity.steamId64) {
        reply.code(400);
        return { error: 'target_identity_missing' };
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
          reply.code(400);
          return { error: 'evidence_media_not_found', media_id: missing };
        }
      }

      // biome-ignore lint/style/noNonNullAssertion: moderationWriteGuard rejects unauthenticated callers
      const actor = req.user!;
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

      return { action: serializeActionRow(row, evidenceByAction.get(row.id) ?? []) };
    },
  );

  /**
   * Unbans a player from the player card, delegating the whole operation to
   * {@link unbanPlayerOnServer}: `Bans.cfg` line removal, ledger revert,
   * `unban` row and EVT-1 publish. Answers `409 bans_cfg_conflict` when a
   * concurrent editor kept winning the read-verify-write race.
   */
  fast.post(
    '/api/v1/moderation-actions/:id/revert',
    {
      schema: { params: actionIdParams, body: revertBody },
      // `mod:unban` is the catalogue key for this action (an API token must
      // carry it); the in-handler guard keeps the live-Squad `ban` check.
      config: {
        permissions: ['mod:unban'],
        audit: { action: 'moderation.revert', resource: 'player' },
      },
    },
    async (req, reply) => {
      const denied = moderationWriteGuard(req, reply, 'ban');
      if (denied) return denied;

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
      if (!target) {
        reply.code(404);
        return { error: 'moderation_action_not_found' };
      }
      // The audit row is about the player (resource 'player'), not the
      // moderation_actions row named by `:id`.
      req.auditSnapshots = {
        targetId: target.playerId,
        before: { moderation_action_id: target.id },
      };
      // Rule bans (`name_ban`/`ip_ban`, BANIP-1) never wrote a Bans.cfg line,
      // so `unbanPlayerOnServer` does not apply: reverting means deactivating
      // the rule named by `context.rule_id` plus the usual ledger marks.
      const isRuleBan = target.actionType === 'name_ban' || target.actionType === 'ip_ban';
      if (target.actionType !== 'ban' && !isRuleBan) {
        reply.code(400);
        return { error: 'not_a_ban_action' };
      }
      if (target.revertedAt) {
        reply.code(409);
        return { error: 'already_reverted' };
      }
      if (!target.serverId) {
        reply.code(409);
        return { error: 'server_missing' };
      }
      const serverId = target.serverId;

      const [player] = await app.db
        .select({ steamId64: players.steamId64, eosId: players.eosId, name: players.canonicalName })
        .from(players)
        .where(eq(players.id, target.playerId))
        .limit(1);
      if (!player) {
        reply.code(404);
        return { error: 'player_not_found' };
      }
      const steamId64 = player.steamId64 !== null ? player.steamId64.toString() : null;

      // biome-ignore lint/style/noNonNullAssertion: moderationWriteGuard rejects unauthenticated callers
      const actor = req.user!;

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
        if (!unbanActionId) {
          reply.code(409);
          return { error: 'already_reverted' };
        }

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
          action: serializeActionRow(row),
          removed_lines: 0,
          reload: { applied: false, reason: 'not_hot_reload' },
        };
      }

      const result = await unbanPlayerOnServer(app, {
        playerId: target.playerId,
        serverId,
        identity,
        actorPlayerId: actor.playerId,
        actorName: actor.canonicalName,
        actorIp: req.ip ?? null,
        reason: req.body.reason,
        targetActionId: target.id,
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
        },
      };

      const rows = await fetchActionRows(app, eq(moderationActions.id, result.unbanActionId), 1);
      const row = rows[0];
      if (!row) throw new Error('unban moderation action row missing immediately after insert');

      // A just-inserted `unban` row cannot have evidence attached yet, so the
      // serializer's empty default is exact — no evidence query is issued.
      return {
        action: serializeActionRow(row),
        removed_lines: result.removedLines.length,
        reload: result.reload,
      };
    },
  );
};

export default moderationActionsRoutes;
