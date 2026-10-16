import { banExtensionRequests, moderationActions, players, servers } from '@squad/db/schema';
import { and, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { writeAuditEntry } from '../lib/audit.js';
import { enforceModerationAction, type PlayerIdentity } from '../lib/moderation-enforce.js';

const PAGE_SIZE_DEFAULT = 20;
const PAGE_SIZE_MAX = 100;
const NOTE_MAX = 2000;
const REASON_MAX = 1000;

/**
 * `applying` is the transient claim an approve takes between `pending` and
 * the terminal statuses: the CAS into it happens *before* `AdminBan` is sent,
 * so a second concurrent decision loses the race without having already
 * banned the player. A crashed request stays `applying` until an operator
 * re-touches the row — it never transitions itself.
 */
type RequestStatus = 'pending' | 'applying' | 'approved' | 'rejected';

const listQuery = z.object({
  status: z.enum(['pending', 'applying', 'approved', 'rejected']).optional(),
  player_id: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(PAGE_SIZE_MAX).default(PAGE_SIZE_DEFAULT),
});

const idParams = z.object({ id: z.string().uuid() });

const createBody = z.object({
  moderation_action_id: z.string().uuid(),
  /** Same format `AdminBan` takes: `\d+[smhdwMy]?`, `'0'` = permanent. */
  ban_length: z
    .string()
    .trim()
    .regex(/^\d+[smhdwMy]?$/, 'invalid ban_length'),
  reason: z.string().trim().min(1).max(REASON_MAX),
});

const patchBody = z.object({
  action: z.enum(['approve', 'reject']),
  decision_note: z.string().trim().max(NOTE_MAX).optional(),
});

const requester = alias(players, 'extension_requester');
const target = alias(players, 'extension_target');
const decider = alias(players, 'extension_decider');

/** The request row joined with target player, requester, decider, action and server. */
function baseSelection(db: FastifyInstance['db']) {
  return db
    .select({
      id: banExtensionRequests.id,
      number: banExtensionRequests.number,
      status: banExtensionRequests.status,
      banLength: banExtensionRequests.banLength,
      reason: banExtensionRequests.reason,
      decisionNote: banExtensionRequests.decisionNote,
      appliedActionId: banExtensionRequests.appliedActionId,
      createdAt: banExtensionRequests.createdAt,
      updatedAt: banExtensionRequests.updatedAt,
      decidedAt: banExtensionRequests.decidedAt,
      playerId: target.id,
      playerName: target.canonicalName,
      playerSteamId64: target.steamId64,
      playerEosId: target.eosId,
      requesterId: requester.id,
      requesterName: requester.canonicalName,
      deciderId: decider.id,
      deciderName: decider.canonicalName,
      actionId: moderationActions.id,
      actionReason: moderationActions.reason,
      actionCreatedAt: moderationActions.createdAt,
      actionRevertedAt: moderationActions.revertedAt,
      actionContext: moderationActions.context,
      serverId: servers.id,
      serverName: servers.displayName,
    })
    .from(banExtensionRequests)
    .innerJoin(target, eq(target.id, banExtensionRequests.playerId))
    .innerJoin(requester, eq(requester.id, banExtensionRequests.requestedBy))
    .innerJoin(moderationActions, eq(moderationActions.id, banExtensionRequests.moderationActionId))
    .innerJoin(servers, eq(servers.id, banExtensionRequests.serverId))
    .leftJoin(decider, eq(decider.id, banExtensionRequests.decidedBy));
}

/** One row of {@link baseSelection}, typed from the schema. */
type RequestRow = Awaited<ReturnType<typeof baseSelection>>[number];

function serializeRequest(row: RequestRow) {
  const context = (row.actionContext ?? {}) as { ban_length?: unknown };
  return {
    id: row.id,
    number: Number(row.number),
    status: row.status,
    ban_length: row.banLength,
    reason: row.reason,
    decision_note: row.decisionNote,
    applied_action_id: row.appliedActionId,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    decided_at: row.decidedAt ? row.decidedAt.toISOString() : null,
    player: {
      id: row.playerId,
      name: row.playerName,
      steam_id64: row.playerSteamId64?.toString() ?? null,
    },
    requested_by: { id: row.requesterId, name: row.requesterName },
    decided_by: row.deciderId ? { id: row.deciderId, name: row.deciderName } : null,
    moderation_action: {
      id: row.actionId,
      reason: row.actionReason,
      created_at: row.actionCreatedAt.toISOString(),
      reverted_at: row.actionRevertedAt ? row.actionRevertedAt.toISOString() : null,
      ban_length: typeof context.ban_length === 'string' ? context.ban_length : null,
    },
    server: { id: row.serverId, name: row.serverName },
  };
}

/**
 * Ban-extension requests: the moderator-facing half of the "temp banners ask,
 * perm holders approve" flow. A request always points at one active
 * `moderation_actions` ban row; approving it enforces a *fresh* `AdminBan`
 * with the requested length on the same server — Squad's `Bans.cfg` is
 * append-only, so the later line wins and effectively extends the ban. The
 * new ledger row is linked back through `applied_action_id`.
 *
 * `POST` is gated on the squad `ban` permission (same guard as
 * `moderation-actions.ts` ban writes — whoever may temp-ban may file a
 * request); the review queue and decisions sit behind the `mod:ban_extend`
 * catalogue key, so a requester can never approve their own request unless
 * they also hold the review permission.
 *
 * Audit is written by hand (`config.audit: false`) so every transition
 * carries real before/after snapshots, matching `appeals.ts`.
 */
const banExtensionsRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();
  async function loadRequest(id: string): Promise<RequestRow | null> {
    const [row] = await baseSelection(app.db).where(eq(banExtensionRequests.id, id)).limit(1);
    return row ?? null;
  }

  /**
   * Files a request on an existing ban. Only unreverted `ban` ledger rows are
   * extendable — warn/kick have no duration, `unban`/`name_ban`/`ip_ban` rows
   * aren't `AdminBan` lines, and a reverted ban no longer exists in `Bans.cfg`.
   * The partial unique index makes a second open request on the same action
   * surface as `409 request_already_pending`.
   */
  fast.post(
    '/api/v1/ban-extensions',
    { schema: { body: createBody }, config: { permissions: ['mod:ban_temp'], audit: 'manual' } },
    async (req, reply) => {
      // biome-ignore lint/style/noNonNullAssertion: the mod:ban_temp gate guarantees req.user
      const actor = req.user!;

      const [action] = await app.db
        .select({
          id: moderationActions.id,
          playerId: moderationActions.playerId,
          serverId: moderationActions.serverId,
          actionType: moderationActions.actionType,
          revertedAt: moderationActions.revertedAt,
        })
        .from(moderationActions)
        .innerJoin(servers, eq(servers.id, moderationActions.serverId))
        .where(
          and(eq(moderationActions.id, req.body.moderation_action_id), isNull(servers.deletedAt)),
        )
        .limit(1);
      if (!action) {
        reply.code(404);
        return { error: 'moderation_action_not_found' };
      }
      if (action.actionType !== 'ban') {
        reply.code(400);
        return { error: 'action_not_extendable' };
      }
      // moderation_actions.server_id is nullable (set null on server delete);
      // the innerJoin above already filters those, this narrows for TS.
      if (action.serverId === null) {
        reply.code(400);
        return { error: 'action_not_extendable' };
      }
      if (action.revertedAt) {
        reply.code(409);
        return { error: 'action_reverted' };
      }

      // The open-request index only covers `status='pending'`; an `applying`
      // row is still open for our purposes and must also block a second
      // request, otherwise the approve rollback pending<-applying could hit
      // the unique index while a fresh pending row exists.
      const [open] = await app.db
        .select({ id: banExtensionRequests.id })
        .from(banExtensionRequests)
        .where(
          and(
            eq(banExtensionRequests.moderationActionId, action.id),
            inArray(banExtensionRequests.status, ['pending', 'applying']),
          ),
        )
        .limit(1);
      if (open) {
        reply.code(409);
        return { error: 'request_already_pending' };
      }

      let insertedId: string;
      try {
        const [row] = await app.db
          .insert(banExtensionRequests)
          .values({
            moderationActionId: action.id,
            playerId: action.playerId,
            serverId: action.serverId,
            requestedBy: actor.playerId,
            banLength: req.body.ban_length,
            reason: req.body.reason,
          })
          .returning({ id: banExtensionRequests.id });
        if (!row) throw new Error('ban_extension_requests insert returned no row');
        insertedId = row.id;
      } catch (err) {
        // Postgres unique_violation on the partial open-request index.
        if (
          typeof err === 'object' &&
          err !== null &&
          (err as { code?: string }).code === '23505'
        ) {
          reply.code(409);
          return { error: 'request_already_pending' };
        }
        throw err;
      }

      const created = await loadRequest(insertedId);
      if (!created) throw new Error('ban_extension_requests row missing immediately after insert');

      await writeAuditEntry(app.db, {
        actor: { kind: 'steam', playerId: actor.playerId, tokenId: req.apiTokenId ?? null },
        actorIp: req.ip ?? null,
        actionType: 'ban_extension.create',
        targetType: 'ban_extension_request',
        targetId: insertedId,
        context: {
          requestId: req.id,
          method: req.method,
          url: req.url,
          moderation_action_id: action.id,
          player_id: action.playerId,
          server_id: action.serverId,
          ban_length: req.body.ban_length,
        },
        statusCode: 201,
      });

      reply.code(201);
      return serializeRequest(created);
    },
  );

  fast.get(
    '/api/v1/ban-extensions',
    {
      schema: { querystring: listQuery },
      config: { permissions: ['mod:ban_extend'], audit: false },
    },
    async (req) => {
      const { page, page_size: pageSize } = req.query;
      const filters: SQL[] = [];
      if (req.query.status) filters.push(eq(banExtensionRequests.status, req.query.status));
      if (req.query.player_id) filters.push(eq(banExtensionRequests.playerId, req.query.player_id));
      const where = filters.length > 0 ? and(...filters) : undefined;

      const countRows = await app.db
        .select({ total: sql<number>`count(*)::int` })
        .from(banExtensionRequests)
        .where(where);

      const rows = await baseSelection(app.db)
        .where(where)
        .orderBy(desc(banExtensionRequests.createdAt), desc(banExtensionRequests.id))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return {
        items: rows.map(serializeRequest),
        total: countRows[0]?.total ?? 0,
        page,
        page_size: pageSize,
      };
    },
  );

  fast.get(
    '/api/v1/ban-extensions/:id',
    { schema: { params: idParams }, config: { permissions: ['mod:ban_extend'], audit: false } },
    async (req, reply) => {
      const row = await loadRequest(req.params.id);
      if (!row) {
        reply.code(404);
        return { error: 'request_not_found' };
      }
      return serializeRequest(row);
    },
  );

  /**
   * Decides a pending request. Reject claims the row with a compare-and-set
   * on `status='pending'`; approve first claims it `pending -> 'applying'`
   * so a concurrent decision loses the race *before* `AdminBan` is sent,
   * then enforces the extension ban through {@link enforceModerationAction}
   * and finalizes to `approved` with the new ledger row as
   * `applied_action_id`. A failed enforcement hands the row back to
   * `pending` so the reviewer can retry.
   */
  fast.patch(
    '/api/v1/ban-extensions/:id',
    {
      schema: { params: idParams, body: patchBody },
      config: { permissions: ['mod:ban_extend'], audit: 'manual' },
    },
    async (req, reply) => {
      // biome-ignore lint/style/noNonNullAssertion: the mod:ban_extend gate guarantees req.user
      const actor = req.user!;

      const existing = await loadRequest(req.params.id);
      if (!existing) {
        reply.code(404);
        return { error: 'request_not_found' };
      }
      if (existing.status !== 'pending') {
        reply.code(409);
        return { error: 'request_already_decided' };
      }
      // A ban reverted after the request was filed has no `Bans.cfg` line to
      // extend; enforcing anyway would re-ban the player silently.
      if (existing.actionRevertedAt) {
        reply.code(409);
        return { error: 'action_reverted' };
      }

      const nextStatus: RequestStatus = req.body.action === 'approve' ? 'approved' : 'rejected';
      const before = serializeRequest(existing);

      if (nextStatus === 'approved') {
        const identity: PlayerIdentity = {
          eosId: existing.playerEosId,
          steamId64: existing.playerSteamId64 != null ? existing.playerSteamId64.toString() : null,
          name: existing.playerName,
        };
        if (!identity.eosId && !identity.steamId64) {
          reply.code(400);
          return { error: 'target_identity_missing' };
        }

        // Claim first, ban second: taking the row pending->applying is the
        // atomic point of no return, so a concurrent approve (or double
        // click) loses the CAS before either side has sent AdminBan. Without
        // this ordering the loser would still ban and leave an orphaned
        // ledger row behind.
        const claimed = await app.db
          .update(banExtensionRequests)
          .set({ status: 'applying', updatedAt: new Date() })
          .where(
            and(
              eq(banExtensionRequests.id, existing.id),
              eq(banExtensionRequests.status, 'pending'),
            ),
          )
          .returning({ id: banExtensionRequests.id });
        if (claimed.length === 0) {
          reply.code(409);
          return { error: 'request_already_decided' };
        }

        const result = await enforceModerationAction(app, {
          serverId: existing.serverId,
          playerId: existing.playerId,
          identity,
          actionType: 'ban',
          reason: `Продление бана #${Number(existing.number)}: ${existing.reason}`,
          banLength: existing.banLength,
          actorPlayerId: actor.playerId,
          actorName: actor.canonicalName,
          source: 'player_card',
          correlationId: existing.id,
          extraContext: { ban_extension_request_id: existing.id },
        });
        if (!result.ok) {
          // Enforcement never happened: hand the claim back so the request
          // can be decided again instead of rotting in `applying`.
          await app.db
            .update(banExtensionRequests)
            .set({ status: 'pending', updatedAt: new Date() })
            .where(
              and(
                eq(banExtensionRequests.id, existing.id),
                eq(banExtensionRequests.status, 'applying'),
              ),
            );
          const { outcome } = result;
          reply.code(502);
          if (!outcome.attempted || !outcome.ok) {
            return {
              error: 'action_failed',
              reason: outcome.reason,
              detail: outcome.attempted ? outcome.detail : undefined,
            };
          }
          // Unreachable per enforceModerationAction's contract (it only
          // returns ok:false with a failed outcome) — kept for exhaustiveness.
          return { error: 'action_failed' };
        }

        const finalized = await app.db
          .update(banExtensionRequests)
          .set({
            status: 'approved',
            decidedBy: actor.playerId,
            decisionNote: req.body.decision_note ?? existing.decisionNote,
            appliedActionId: result.actionId,
            decidedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(banExtensionRequests.id, existing.id),
              eq(banExtensionRequests.status, 'applying'),
            ),
          )
          .returning({ id: banExtensionRequests.id });
        if (finalized.length === 0) {
          // The extension ban is already live; losing the applying->approved
          // CAS means an admin intervened between claim and finalize. Report
          // the race rather than implying the ban did not happen — the
          // applied action id is in the audit entry.
          await writeAuditEntry(app.db, {
            actor: { kind: 'steam', playerId: actor.playerId, tokenId: req.apiTokenId ?? null },
            actorIp: req.ip ?? null,
            actionType: 'ban_extension.approve_race',
            targetType: 'ban_extension_request',
            targetId: existing.id,
            context: {
              requestId: req.id,
              method: req.method,
              url: req.url,
              applied_action_id: result.actionId,
            },
            statusCode: 409,
          });
          reply.code(409);
          return { error: 'request_already_decided', applied_action_id: result.actionId };
        }
      } else {
        const claimed = await app.db
          .update(banExtensionRequests)
          .set({
            status: 'rejected',
            decidedBy: actor.playerId,
            decisionNote: req.body.decision_note ?? existing.decisionNote,
            decidedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(banExtensionRequests.id, existing.id),
              eq(banExtensionRequests.status, 'pending'),
            ),
          )
          .returning({ id: banExtensionRequests.id });
        if (claimed.length === 0) {
          reply.code(409);
          return { error: 'request_already_decided' };
        }
      }

      const updated = await loadRequest(existing.id);
      if (!updated) throw new Error('ban_extension_requests row missing immediately after update');
      const after = serializeRequest(updated);

      await writeAuditEntry(app.db, {
        actor: { kind: 'steam', playerId: actor.playerId, tokenId: req.apiTokenId ?? null },
        actorIp: req.ip ?? null,
        actionType: 'ban_extension.decision',
        targetType: 'ban_extension_request',
        targetId: existing.id,
        before: { status: before.status },
        after: {
          status: after.status,
          decision_note: after.decision_note,
          applied_action_id: after.applied_action_id,
        },
        context: { requestId: req.id, method: req.method, url: req.url },
        statusCode: 200,
      });

      return after;
    },
  );
};

export default banExtensionsRoutes;
