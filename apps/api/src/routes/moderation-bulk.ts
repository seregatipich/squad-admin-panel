import { resolveBanEnforcement } from '@squad/db';
import {
  bannedIpRules,
  bannedNameRules,
  moderationActions,
  players,
  servers,
} from '@squad/db/schema';
import { isValidBanLength, type PermissionKey } from '@squad/shared-config';
import { buildBannedIpKickMessage } from '@squad/shared-config/banned-ips';
import {
  BANNED_NAME_PATTERN_MAX,
  buildBannedNameKickMessage,
} from '@squad/shared-config/banned-names';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { writeAuditEntry } from '../lib/audit.js';
import { parseBanLengthToExpiry } from '../lib/banlist-publish.js';
import { hasNoUnresolvedTokens, UNRESOLVED_TOKEN_ERROR } from '../lib/message-tokens.js';
import {
  type EnforceActionType,
  enforceModerationAction,
  type PlayerIdentity,
} from '../lib/moderation-enforce.js';
import { sendRconCommandViaWorker } from '../lib/rcon-worker-command.js';
import { requestAuditActor } from '../lib/request-audit.js';
import { requestUser } from '../lib/request-user.js';
import { parseStoredRoster } from '../lib/roster.js';

/** Hard ceiling on targets per request — see the deadline note below. */
const BULK_MOD_MAX = 50;
/** Same reason ceiling as the single-target moderation and report routes. */
const REASON_MAX = 300;
/**
 * Wall-clock budget for the whole loop. Each target costs one worker-rcon
 * round trip whose default timeout is 4 s (`rcon-worker-command.ts`), so
 * {@link BULK_MOD_MAX} unresponsive targets would otherwise hold one HTTP
 * request open for over three minutes. Once the budget is spent the
 * remaining targets are reported as `bulk_deadline_exceeded` without being
 * attempted, and the partial result is still returned.
 */
const BULK_DEADLINE_MS = 25_000;
/** Targets processed at once; see the lanes in the handler. */
const BULK_CONCURRENCY = 4;

/**
 * What a `ban` binds to. `account`/`eos`/`steam` go through
 * `AdminBan`; `nick` and `ip` cannot be written to `Bans.cfg` at all, so they
 * are enforced as a `banned_name_rules`/`banned_ip_rules` row plus an
 * immediate AdminKick — the "до смены ника" / "до смены IP" bans. Ignored for
 * warn/kick.
 */
const BAN_SUBJECTS = ['account', 'eos', 'steam', 'nick', 'ip'] as const;
type BanSubject = (typeof BAN_SUBJECTS)[number];

const bulkBody = z.object({
  server_id: z.guid(),
  action_type: z.enum(['warn', 'kick', 'ban']),
  player_ids: z.array(z.guid()).min(1).max(BULK_MOD_MAX),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(REASON_MAX)
    .refine(hasNoUnresolvedTokens(), UNRESOLVED_TOKEN_ERROR),
  ban_length: z.string().trim().max(32).refine(isValidBanLength, 'invalid ban_length').default('0'),
  ban_subject: z.enum(BAN_SUBJECTS).default('account'),
  /**
   * Server half of the UI's double confirmation. A literal `true` is the only
   * accepted value, so a bulk enforcement can never be triggered by a body
   * that merely omitted the flag.
   */
  confirm_bulk: z.literal(true),
});

/** Why one target was not enforced. Request-level failures never appear here. */
type BulkTargetError =
  | 'player_not_found'
  | 'target_identity_missing'
  | 'eos_missing'
  | 'steam_missing'
  | 'ip_missing'
  | 'target_offline'
  | 'rcon_failed'
  | 'bulk_deadline_exceeded'
  | 'internal_error';

interface BulkTargetResult {
  player_id: string;
  status: 'applied' | 'failed';
  moderation_action_id?: string;
  error?: BulkTargetError;
  detail?: string;
}

/**
 * The catalog key a bulk action requires. These four keys are themselves
 * gated on the role's live-Squad `kick`/`ban` permission by
 * `derivePanelPermissions` (`lib/rbac.ts`), so checking them here
 * enforces exactly that model — one permission model, read at the catalog
 * level so the 403 can name the specific key the caller is missing.
 *
 * A ban's key depends on its duration, which lives in the request body;
 * `config.permissions` is evaluated in an `onRequest` hook before the body is
 * parsed (`plugins/auth.ts`), so the check has to happen in the handler.
 */
function requiredKeyFor(
  actionType: EnforceActionType,
  banLength: string,
  banSubject: BanSubject,
): PermissionKey {
  if (actionType === 'warn') return 'mod:warn';
  if (actionType === 'kick') return 'mod:kick';
  // Rule bans (nick/ip) only ever kick — the weakest enforcement — so the
  // temp-ban key gates them even though the rule itself has no expiry.
  if (banSubject === 'nick' || banSubject === 'ip') return 'mod:ban_temp';
  const permanent = parseBanLengthToExpiry(banLength, new Date()) === null;
  return permanent ? 'mod:ban_perm' : 'mod:ban_temp';
}

/**
 * Bulk moderation: applies one warn/kick/ban to a list of
 * players picked from the live roster in a single request.
 *
 * The operation is deliberately **not** transactional. Half of each target's
 * effect leaves the process (an RCON command executed on the game server)
 * and Squad has no inverse command, so a rollback could only ever undo the
 * ledger rows — leaving players banned in game with no record. Instead each
 * target is enforced through {@link enforceModerationAction}, which writes
 * the `moderation_actions` row only once the RCON command is confirmed and
 * before the loop moves on; a failure is recorded in `results[]` and the loop
 * continues. The response is `200` with a per-target breakdown, never a
 * whole-request `502`.
 */
interface AuditBulkTargetParams {
  bulkGroup: string;
  bulkSize: number;
  playerId: string;
  actionType: EnforceActionType;
  banSubject: BanSubject;
  reason: string;
  banLength: string;
  result: BulkTargetResult;
}

/** One `moderation.bulk_action` audit row per reached target; audit failures are logged, never thrown. */
async function auditBulkTarget(
  req: FastifyRequest,
  reply: { statusCode: number },
  params: AuditBulkTargetParams,
): Promise<void> {
  try {
    await writeAuditEntry(req.server.db, {
      actor: requestAuditActor(req),
      actorIp: req.ip,
      actionType: 'moderation.bulk_action',
      targetType: 'player',
      targetId: params.playerId,
      after: {
        action_type: params.actionType,
        ban_subject: params.banSubject,
        reason: params.reason,
        ban_length: params.banLength,
        status: params.result.status,
        moderation_action_id: params.result.moderation_action_id ?? null,
      },
      context: {
        requestId: req.id,
        method: req.method,
        url: req.url,
        bulk_group: params.bulkGroup,
        bulk_size: params.bulkSize,
      },
      statusCode: reply.statusCode,
    });
  } catch (err) {
    req.log.error(
      { err, playerId: params.playerId, bulkGroup: params.bulkGroup },
      'moderation bulk: target audit failed',
    );
  }
}

interface ApplyRuleBanParams {
  serverId: string;
  playerId: string;
  identity: PlayerIdentity;
  /** `players.last_known_ip`; only consulted for `subject === 'ip'`. */
  ip: string | null;
  subject: 'nick' | 'ip';
  reason: string;
  actorPlayerId: string;
  extraContext?: Record<string, unknown>;
}

type ApplyRuleBanOutcome =
  | { ok: true; actionId: string; ruleId: string; kickEnqueued: boolean }
  | { ok: false; detail: string };

/**
 * Rule bans: a `banned_name_rules`/`banned_ip_rules` row (the actual
 * ban — it kicks on every future connect) plus an immediate AdminKick for
 * the current session and one `name_ban`/`ip_ban` ledger row. The rule is
 * created *before* the kick so a kick failure never leaves the player
 * un-banned; `kick_enqueued`/`rcon_*` land in the ledger context instead of
 * failing the target, because the ban itself is already in force.
 *
 * A duplicate rule (unique `pattern`) is reused — banning a nick/IP that is
 * already banned is a no-op, not an error.
 */
async function applyRuleBan(
  app: Pick<FastifyInstance, 'db' | 'redis'>,
  params: ApplyRuleBanParams,
): Promise<ApplyRuleBanOutcome> {
  const pattern = params.subject === 'nick' ? params.identity.name : params.ip;
  if (!pattern) return { ok: false, detail: 'pattern_missing' };
  if (params.subject === 'nick' && pattern.length > BANNED_NAME_PATTERN_MAX) {
    return { ok: false, detail: 'pattern_too_long' };
  }

  let ruleId: string;
  if (params.subject === 'nick') {
    const [inserted] = await app.db
      .insert(bannedNameRules)
      .values({
        pattern,
        matchType: 'exact',
        action: 'kick',
        reason: params.reason,
        isActive: true,
        createdBy: params.actorPlayerId,
      })
      .onConflictDoNothing({ target: [bannedNameRules.pattern, bannedNameRules.matchType] })
      .returning({ id: bannedNameRules.id });
    if (inserted) {
      ruleId = inserted.id;
    } else {
      const [existing] = await app.db
        .select({ id: bannedNameRules.id })
        .from(bannedNameRules)
        .where(and(eq(bannedNameRules.pattern, pattern), eq(bannedNameRules.matchType, 'exact')))
        .limit(1);
      if (!existing) return { ok: false, detail: 'rule_lookup_failed' };
      ruleId = existing.id;
    }
  } else {
    const [inserted] = await app.db
      .insert(bannedIpRules)
      .values({
        pattern,
        reason: params.reason,
        isActive: true,
        createdBy: params.actorPlayerId,
      })
      .onConflictDoNothing({ target: [bannedIpRules.pattern] })
      .returning({ id: bannedIpRules.id });
    if (inserted) {
      ruleId = inserted.id;
    } else {
      const [existing] = await app.db
        .select({ id: bannedIpRules.id })
        .from(bannedIpRules)
        .where(eq(bannedIpRules.pattern, pattern))
        .limit(1);
      if (!existing) return { ok: false, detail: 'rule_lookup_failed' };
      ruleId = existing.id;
    }
  }

  const kickTarget = params.identity.eosId ?? params.identity.steamId64;
  let kickEnqueued = false;
  let kickDetail: string | null = null;
  let kickOutcome: 'not_sent' | 'indeterminate' | 'rejected' | 'replied' | null = null;
  if (kickTarget) {
    const kick = await sendRconCommandViaWorker(app.redis, {
      source: 'api:moderation-bulk',
      serverId: params.serverId,
      command: 'AdminKick',
      args: [
        kickTarget,
        params.subject === 'nick'
          ? buildBannedNameKickMessage(params.reason)
          : buildBannedIpKickMessage(params.reason),
      ],
      actorPlayerId: params.actorPlayerId,
    });
    kickEnqueued = kick.attempted && kick.ok;
    kickDetail = !kick.attempted || !kick.ok ? kick.reason : null;
    kickOutcome = !kick.attempted
      ? 'not_sent'
      : kick.ok
        ? 'replied'
        : kick.reason === 'game_rejected'
          ? 'rejected'
          : kick.stage;
  }

  const [action] = await app.db
    .insert(moderationActions)
    .values({
      playerId: params.playerId,
      serverId: params.serverId,
      actionType: params.subject === 'nick' ? 'name_ban' : 'ip_ban',
      authorPlayerId: params.actorPlayerId,
      reason: params.reason,
      context: {
        ban_subject: params.subject,
        rule_id: ruleId,
        pattern,
        kick_enqueued: kickEnqueued,
        kick_detail: kickDetail,
        kick_outcome: kickOutcome,
        source: 'live_players',
        ...params.extraContext,
      },
    })
    .returning({ id: moderationActions.id });
  if (!action) return { ok: false, detail: 'ledger_insert_failed' };
  return { ok: true, actionId: action.id, ruleId, kickEnqueued };
}

const moderationBulkRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.post(
    '/api/v1/moderation-actions/bulk',
    {
      schema: { body: bulkBody },
      config: { audit: { action: 'moderation.bulk_action', resource: 'server' } },
    },
    async (req, reply) => {
      const {
        server_id: serverId,
        action_type: actionType,
        reason,
        ban_length: banLength,
        ban_subject: banSubject,
      } = req.body;

      const required = requiredKeyFor(actionType, banLength, banSubject);
      const actor = requestUser(req);
      if (!actor.permissions.permissions.has(required)) {
        return reply.code(403).send({ error: 'forbidden', required });
      }

      const [server] = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(and(eq(servers.id, serverId), isNull(servers.deletedAt)))
        .limit(1);
      if (!server) return reply.code(404).send({ error: 'server_not_found' });

      // Repeated ids collapse: a player selected twice must be enforced once.
      const playerIds = [...new Set(req.body.player_ids)];

      const rows = await app.db
        .select({
          id: players.id,
          eosId: players.eosId,
          steamId64: players.steamId64,
          name: players.canonicalName,
          lastKnownIp: players.lastKnownIp,
        })
        .from(players)
        .where(inArray(players.id, playerIds));
      const byId = new Map(rows.map((row) => [row.id, row]));

      // Warn/kick and rule-bans (nick/ip) only reach a player who is
      // currently connected — the rule persists for future joins, but the
      // immediate kick is the whole point. Account bans do not need it,
      // since AdminBan accepts an offline SteamID64/EOS.
      const needsOnline = actionType !== 'ban' || banSubject === 'nick' || banSubject === 'ip';
      const roster = needsOnline
        ? parseStoredRoster(await app.redis.get(`rcon:roster:${serverId}`))
        : null;
      const onlineEos = new Set((roster?.players ?? []).map((entry) => entry.eos_id));
      const onlineSteam = new Set(
        (roster?.players ?? [])
          .map((entry) => entry.steam_id64)
          .filter((id): id is string => id !== null),
      );

      // One lookup for the whole batch: it is the same server for every target, and a lookup per
      // target would sit before each RCON command inside the time budget below.
      const banEnforcement =
        actionType === 'ban' && banSubject !== 'nick' && banSubject !== 'ip'
          ? await resolveBanEnforcement(app.db, server.id, new Date())
          : undefined;

      const bulkGroup = uuidv7();
      const bulkSize = playerIds.length;
      const deadline = Date.now() + BULK_DEADLINE_MS;

      const processTarget = async (playerId: string, index: number): Promise<BulkTargetResult> => {
        if (Date.now() > deadline) {
          return { player_id: playerId, status: 'failed', error: 'bulk_deadline_exceeded' };
        }

        const row = byId.get(playerId);
        if (!row) return { player_id: playerId, status: 'failed', error: 'player_not_found' };

        const steamId64 = row.steamId64 !== null ? row.steamId64.toString() : null;
        const identity: PlayerIdentity = { eosId: row.eosId, steamId64, name: row.name };
        if (!identity.eosId && !identity.steamId64) {
          return { player_id: playerId, status: 'failed', error: 'target_identity_missing' };
        }

        if (actionType === 'ban') {
          // Per-subject identifier checks happen before RCON so a missing
          // identifier is a clean per-target failure, not an enforce throw.
          if (banSubject === 'eos' && !identity.eosId) {
            return { player_id: playerId, status: 'failed', error: 'eos_missing' };
          }
          if (banSubject === 'steam' && !identity.steamId64) {
            return { player_id: playerId, status: 'failed', error: 'steam_missing' };
          }
          if (banSubject === 'ip' && !row.lastKnownIp) {
            return { player_id: playerId, status: 'failed', error: 'ip_missing' };
          }
        }

        if (needsOnline) {
          const online =
            (identity.eosId !== null && onlineEos.has(identity.eosId)) ||
            (identity.steamId64 !== null && onlineSteam.has(identity.steamId64));
          if (!online) return { player_id: playerId, status: 'failed', error: 'target_offline' };
        }

        let result: BulkTargetResult;
        try {
          if (actionType === 'ban' && (banSubject === 'nick' || banSubject === 'ip')) {
            const ruleOutcome = await applyRuleBan(app, {
              serverId: server.id,
              playerId,
              identity,
              ip: row.lastKnownIp,
              subject: banSubject,
              reason,
              actorPlayerId: actor.playerId,
              extraContext: { bulk_group: bulkGroup, bulk_size: bulkSize, bulk_index: index },
            });
            result = ruleOutcome.ok
              ? {
                  player_id: playerId,
                  status: 'applied',
                  moderation_action_id: ruleOutcome.actionId,
                }
              : {
                  player_id: playerId,
                  status: 'failed',
                  error: 'rcon_failed',
                  detail: ruleOutcome.detail,
                };
          } else {
            const outcome = await enforceModerationAction(app, {
              serverId: server.id,
              playerId,
              identity,
              actionType,
              reason,
              banLength,
              banTarget: banSubject === 'eos' ? 'eos' : banSubject === 'steam' ? 'steam' : 'auto',
              banEnforcement,
              actorPlayerId: actor.playerId,
              actorName: actor.canonicalName,
              source: 'live_players',
              extraContext: {
                bulk_group: bulkGroup,
                bulk_size: bulkSize,
                bulk_index: index,
                ban_subject: banSubject,
              },
            });
            if (outcome.ok) {
              result = {
                player_id: playerId,
                status: 'applied',
                moderation_action_id: outcome.actionId,
              };
            } else {
              // `enforceModerationAction` only reports `ok: false` for an outcome
              // that was not attempted or not ok, but that invariant does not
              // survive the return-type boundary — re-narrow to read `reason`.
              const rcon = outcome.outcome;
              const detail = !rcon.attempted || !rcon.ok ? rcon.reason : undefined;
              result = { player_id: playerId, status: 'failed', error: 'rcon_failed', detail };
            }
          }
        } catch (err) {
          // The command may already have landed in game (the ledger insert or
          // event publish failed after RCON): record the target as failed and
          // keep going, so the remaining targets and the summary audit row
          // are not lost to one exception.
          req.log.error({ err, playerId, bulkGroup }, 'moderation bulk: target failed');
          result = { player_id: playerId, status: 'failed', error: 'internal_error' };
        }

        // Audit every target the route actually reached through RCON,
        // applied or not: a command the panel saw time out may still have
        // landed in game, and that is exactly when the trail matters. Targets
        // rejected before RCON (unknown player, offline, budget spent) are
        // covered by the summary row's results breakdown.
        await auditBulkTarget(req, reply, {
          bulkGroup,
          bulkSize,
          playerId,
          actionType,
          banSubject,
          reason,
          banLength,
          result,
        });
        return result;
      };

      // A few targets run at once: each is an RCON round trip plus a ledger
      // transaction and an audit insert, so strictly one after another a full
      // 50-target selection is mostly waiting. worker-rcon still runs one
      // server's commands in stream order; the lanes only overlap the waits.
      // `results` is positional, so the response keeps the request's order.
      const results = new Array<BulkTargetResult>(playerIds.length);
      const queue = playerIds.entries();
      const runLane = async (): Promise<void> => {
        for (const [index, playerId] of queue) {
          results[index] = await processTarget(playerId, index);
        }
      };
      await Promise.all(Array.from({ length: BULK_CONCURRENCY }, runLane));

      const applied = results.filter((row) => row.status === 'applied').length;

      // The summary row is the request's declarative audit row (written by the
      // audit hook, so it also covers a denied or rejected request); the
      // per-target rows above stay as written during the loop.
      req.auditSnapshots = {
        targetId: server.id,
        after: {
          action_type: actionType,
          ban_subject: banSubject,
          reason,
          ban_length: banLength,
          player_ids: playerIds,
          applied,
          failed: results.length - applied,
        },
        context: { bulk_group: bulkGroup, bulk_size: bulkSize },
      };

      return {
        bulk_group: bulkGroup,
        action_type: actionType,
        ban_subject: banSubject,
        server_id: server.id,
        requested: results.length,
        applied,
        failed: results.length - applied,
        results,
      };
    },
  );
};

export default moderationBulkRoutes;
