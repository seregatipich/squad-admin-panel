import { panelMeta, players, roles } from '@squad/db/schema';
import { eq, inArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { publishAdminsCfgSyncForAllServers } from '../lib/admins-cfg-sync.js';
import { csvCell } from '../lib/csv.js';
import { invalidatePermissionCache } from '../lib/rbac.js';
import { requestUser } from '../lib/request-user.js';
import { revokeAllForPlayer, revokeAllForPlayers } from '../lib/sessions.js';
import {
  callerCanManageRoles,
  isOwnerRole,
  type WhitelistRoleDenial,
  whitelistRoleWriteDenial,
} from '../lib/whitelist-role-guard.js';

const PANEL_META_SINGLETON_ID = 1;
const STEAM_ID64_RE = /^\d{17}$/;
const IMPORT_MAX_ROWS = 5000;
/** Same cap as role-members import comments. */
const IMPORT_COMMENT_MAX_LEN = 512;

const putSettingsBody = z.object({ whitelist_role_id: z.guid().nullable() });
const memberBody = z.object({ player_id: z.guid() });
const memberParam = z.object({ playerId: z.guid() });
const IMPORT_CSV_MAX_CHARS = 2_000_000;
/**
 * Raw request-body cap of the import route. Fastify's 1 MiB default answered a
 * file well inside {@link IMPORT_MAX_ROWS} rows (5000 rows with a 512-character
 * comment is ~2.6 MB) with a bare 413 before the schema ran; this fits
 * {@link IMPORT_CSV_MAX_CHARS} characters of 3-byte UTF-8 plus JSON escaping,
 * so the row and character limits decide.
 */
const IMPORT_BODY_LIMIT_BYTES = 6 * 1024 * 1024;
const importBody = z.object({ csv: z.string().trim().min(1).max(IMPORT_CSV_MAX_CHARS) });

interface WhitelistSettingsView {
  whitelist_role_id: string | null;
  whitelist_role_name: string | null;
}

interface ImportSkippedRow {
  line: number;
  raw: string;
  reason:
    | 'malformed_row'
    | 'invalid_steam_id64'
    | 'player_not_found'
    | 'duplicate_steam_id64'
    | 'comment_too_long'
    | WhitelistRoleDenial['error'];
}

interface ImportResult {
  total_rows: number;
  imported: number;
  skipped: ImportSkippedRow[];
}

/** Splits one CSV data row into a SteamID64 candidate and an optional trailing comment. */
function parseCsvRow(raw: string): { steamId64: string; comment: string | null } | null {
  const cells = raw.split(',').map((cell) => cell.trim());
  if (cells.length > 2) return null;
  const [steamId64, comment] = cells;
  if (!steamId64) return null;
  return { steamId64, comment: comment ? comment : null };
}

const whitelistRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function loadWhitelistRoleId(): Promise<string | null> {
    const rows = await app.db
      .select({ whitelistRoleId: panelMeta.whitelistRoleId })
      .from(panelMeta)
      .where(eq(panelMeta.id, PANEL_META_SINGLETON_ID))
      .limit(1);
    return rows[0]?.whitelistRoleId ?? null;
  }

  async function settingsView(): Promise<WhitelistSettingsView> {
    const whitelistRoleId = await loadWhitelistRoleId();
    if (!whitelistRoleId) return { whitelist_role_id: null, whitelist_role_name: null };
    const roleRows = await app.db
      .select({ name: roles.name })
      .from(roles)
      .where(eq(roles.id, whitelistRoleId))
      .limit(1);
    return {
      whitelist_role_id: whitelistRoleId,
      whitelist_role_name: roleRows[0]?.name ?? null,
    };
  }

  /**
   * Idempotently assigns `whitelistRoleId` to a player, syncing Admins.cfg and
   * revoking panel sessions when the role loses panel access. Returns whether
   * the player's role actually changed (used to pick 201 vs. 200 no-op), or the
   * `whitelistRoleWriteDenial` refusal when the player holds the Owner role or,
   * for a caller without `user:manage_roles`, any other role.
   */
  async function assignWhitelistRole(
    req: FastifyRequest,
    whitelistRoleId: string,
    playerId: string,
    comment: string | null,
  ): Promise<
    | 'assigned'
    | 'already_assigned'
    | 'player_not_found'
    | 'whitelist_role_not_configured'
    | WhitelistRoleDenial
  > {
    const playerRows = await app.db
      .select({
        id: players.id,
        currentRole: { id: roles.id, name: roles.name, isSystemRole: roles.isSystemRole },
      })
      .from(players)
      .leftJoin(roles, eq(roles.id, players.roleId))
      .where(eq(players.id, playerId))
      .limit(1);
    const player = playerRows[0];
    if (!player) return 'player_not_found';

    const roleRows = await app.db
      .select({
        id: roles.id,
        name: roles.name,
        isSystemRole: roles.isSystemRole,
        panelAccess: roles.panelAccess,
      })
      .from(roles)
      .where(eq(roles.id, whitelistRoleId))
      .limit(1);
    const whitelistRole = roleRows[0];
    if (!whitelistRole) return 'whitelist_role_not_configured';
    const denial = whitelistRoleWriteDenial({
      canManageRoles: callerCanManageRoles(req),
      targetRole: whitelistRole,
      whitelistRoleId,
      currentRole: player.currentRole,
    });
    if (denial) return denial;
    if (player.currentRole?.id === whitelistRoleId && comment === null) return 'already_assigned';

    await app.db.transaction(async (tx) => {
      await tx
        .update(players)
        .set({ roleId: whitelistRoleId, roleExpiresAt: null, roleComment: comment })
        .where(eq(players.id, playerId));
      await publishAdminsCfgSyncForAllServers(tx, {
        reason: 'whitelist.member.add',
        actor_player_id: requestUser(req).playerId,
        enqueued_at: new Date().toISOString(),
        request_id: req.id,
      });
    });
    invalidatePermissionCache(playerId);
    if (!whitelistRole.panelAccess) {
      await revokeAllForPlayer(app.db, app.redis, playerId, app.liveBus);
    }
    return 'assigned';
  }

  fast.get(
    '/api/v1/whitelist/settings',
    { config: { permissions: ['whitelist:view'], audit: false } },
    async () => settingsView(),
  );

  fast.put(
    '/api/v1/whitelist/settings',
    {
      schema: { body: putSettingsBody },
      config: {
        permissions: ['whitelist:edit'],
        audit: { action: 'whitelist.settings.update', resource: 'panel_meta' },
      },
    },
    async (req, reply) => {
      const before = await settingsView();
      const roleId = req.body.whitelist_role_id;
      if (roleId) {
        const roleRows = await app.db
          .select({ id: roles.id, isSystemRole: roles.isSystemRole, name: roles.name })
          .from(roles)
          .where(eq(roles.id, roleId))
          .limit(1);
        const role = roleRows[0];
        if (!role) return reply.code(404).send({ error: 'role_not_found' });
        if (isOwnerRole(role)) return reply.code(403).send({ error: 'owner_role_forbidden' });
        // The whitelist role is what every `whitelist:edit` holder can hand out,
        // so choosing it is role management.
        if (roleId !== before.whitelist_role_id && !callerCanManageRoles(req)) {
          return reply.code(403).send({ error: 'role_assignment_forbidden' });
        }
      }
      await app.db
        .update(panelMeta)
        .set({ whitelistRoleId: roleId })
        .where(eq(panelMeta.id, PANEL_META_SINGLETON_ID));
      const after = await settingsView();
      req.auditSnapshots = { targetId: String(PANEL_META_SINGLETON_ID), before, after };
      return after;
    },
  );

  fast.post(
    '/api/v1/whitelist/members',
    {
      schema: { body: memberBody },
      config: {
        permissions: ['whitelist:edit'],
        audit: { action: 'whitelist.member.add', resource: 'player' },
      },
    },
    async (req, reply) => {
      // Names the target on every outcome, rejections included.
      req.auditSnapshots = { targetId: req.body.player_id };
      const whitelistRoleId = await loadWhitelistRoleId();
      if (!whitelistRoleId) return reply.code(409).send({ error: 'whitelist_role_not_configured' });
      const outcome = await assignWhitelistRole(req, whitelistRoleId, req.body.player_id, null);
      if (typeof outcome === 'object') {
        reply.code(outcome.status);
        return { error: outcome.error };
      }
      if (outcome === 'whitelist_role_not_configured') {
        return reply.code(409).send({ error: 'whitelist_role_not_configured' });
      }
      if (outcome === 'player_not_found') {
        return reply.code(404).send({ error: 'player_not_found' });
      }
      if (outcome === 'already_assigned') {
        reply.code(200);
        return { ok: true, changed: false };
      }
      reply.code(201);
      return { ok: true, changed: true };
    },
  );

  fast.delete(
    '/api/v1/whitelist/members/:playerId',
    {
      schema: { params: memberParam },
      config: {
        permissions: ['whitelist:edit'],
        audit: { action: 'whitelist.member.remove', resource: 'player' },
      },
    },
    async (req, reply) => {
      const whitelistRoleId = await loadWhitelistRoleId();
      const playerRows = await app.db
        .select({ id: players.id, roleId: players.roleId })
        .from(players)
        .where(eq(players.id, req.params.playerId))
        .limit(1);
      const player = playerRows[0];
      if (!player) return reply.code(404).send({ error: 'player_not_found' });
      if (!whitelistRoleId || player.roleId !== whitelistRoleId) {
        return { ok: true, changed: false };
      }
      await app.db.transaction(async (tx) => {
        await tx
          .update(players)
          .set({ roleId: null, roleExpiresAt: null, roleComment: null })
          .where(eq(players.id, player.id));
        await publishAdminsCfgSyncForAllServers(tx, {
          reason: 'whitelist.member.remove',
          actor_player_id: requestUser(req).playerId,
          enqueued_at: new Date().toISOString(),
          request_id: req.id,
        });
      });
      invalidatePermissionCache(player.id);
      await revokeAllForPlayer(app.db, app.redis, player.id, app.liveBus);
      req.auditSnapshots = { targetId: player.id };
      return { ok: true, changed: true };
    },
  );

  fast.post(
    '/api/v1/whitelist/import',
    {
      bodyLimit: IMPORT_BODY_LIMIT_BYTES,
      schema: { body: importBody },
      config: {
        permissions: ['whitelist:edit'],
        audit: { action: 'whitelist.import', resource: 'panel_meta' },
      },
    },
    async (req, reply) => {
      const whitelistRoleId = await loadWhitelistRoleId();
      if (!whitelistRoleId) return reply.code(409).send({ error: 'whitelist_role_not_configured' });
      const [whitelistRole] = await app.db
        .select({
          id: roles.id,
          name: roles.name,
          isSystemRole: roles.isSystemRole,
          panelAccess: roles.panelAccess,
        })
        .from(roles)
        .where(eq(roles.id, whitelistRoleId))
        .limit(1);
      if (!whitelistRole) return reply.code(409).send({ error: 'whitelist_role_not_configured' });
      const canManageRoles = callerCanManageRoles(req);
      const lines = req.body.csv.split(/\r\n|\r|\n/).filter((line) => line.trim().length > 0);
      if (lines.length > IMPORT_MAX_ROWS) {
        return reply.code(413).send({ error: 'too_many_rows', max_rows: IMPORT_MAX_ROWS });
      }
      const result: ImportResult = { total_rows: lines.length, imported: 0, skipped: [] };
      // First pass: shape checks and in-file duplicates, no queries.
      const candidates: Array<{
        line: number;
        raw: string;
        steamId64: string;
        comment: string | null;
      }> = [];
      const seen = new Set<string>();
      for (const [index, raw] of lines.entries()) {
        const lineNumber = index + 1;
        const parsed = parseCsvRow(raw);
        if (!parsed) {
          result.skipped.push({ line: lineNumber, raw, reason: 'malformed_row' });
          continue;
        }
        if (!STEAM_ID64_RE.test(parsed.steamId64)) {
          result.skipped.push({ line: lineNumber, raw, reason: 'invalid_steam_id64' });
          continue;
        }
        if (parsed.comment !== null && parsed.comment.length > IMPORT_COMMENT_MAX_LEN) {
          result.skipped.push({ line: lineNumber, raw, reason: 'comment_too_long' });
          continue;
        }
        if (seen.has(parsed.steamId64)) {
          result.skipped.push({ line: lineNumber, raw, reason: 'duplicate_steam_id64' });
          continue;
        }
        seen.add(parsed.steamId64);
        candidates.push({ line: lineNumber, raw, ...parsed });
      }

      // One lookup for every SteamID64 in the file instead of one per line.
      const found =
        candidates.length === 0
          ? []
          : await app.db
              .select({ id: players.id, steamId64: players.steamId64 })
              .from(players)
              .where(
                inArray(
                  players.steamId64,
                  candidates.map((candidate) => BigInt(candidate.steamId64)),
                ),
              );
      const playerIdBySteam = new Map(found.map((row) => [String(row.steamId64), row.id]));
      const assignments: Array<{
        line: number;
        raw: string;
        playerId: string;
        comment: string | null;
      }> = [];
      for (const candidate of candidates) {
        const playerId = playerIdBySteam.get(candidate.steamId64);
        if (!playerId) {
          result.skipped.push({
            line: candidate.line,
            raw: candidate.raw,
            reason: 'player_not_found',
          });
          continue;
        }
        assignments.push({
          line: candidate.line,
          raw: candidate.raw,
          playerId,
          comment: candidate.comment,
        });
      }
      const changedPlayerIds: string[] = [];
      await app.db.transaction(async (tx) => {
        const current =
          assignments.length === 0
            ? []
            : await tx
                .select({
                  id: players.id,
                  currentRole: { id: roles.id, name: roles.name, isSystemRole: roles.isSystemRole },
                })
                .from(players)
                .leftJoin(roles, eq(roles.id, players.roleId))
                .where(
                  inArray(
                    players.id,
                    assignments.map((assignment) => assignment.playerId),
                  ),
                );
        const currentById = new Map(current.map((player) => [player.id, player]));
        const changes: Array<{ playerId: string; comment: string | null }> = [];
        for (const assignment of assignments) {
          const player = currentById.get(assignment.playerId);
          if (!player) continue;
          const denial = whitelistRoleWriteDenial({
            canManageRoles,
            targetRole: whitelistRole,
            whitelistRoleId,
            currentRole: player.currentRole,
          });
          if (denial) {
            result.skipped.push({
              line: assignment.line,
              raw: assignment.raw,
              reason: denial.error,
            });
            continue;
          }
          result.imported += 1;
          if (player.currentRole?.id === whitelistRoleId && assignment.comment === null) continue;
          changes.push({ playerId: assignment.playerId, comment: assignment.comment });
        }
        if (changes.length === 0) return;
        // One batched UPDATE and one Admins.cfg fan-out for the whole file:
        // the sync regenerates every server's file from the current roles, so
        // a task per imported row only repeated the same work.
        const values = sql.join(
          changes.map((change) => sql`(${change.playerId}::uuid, ${change.comment}::text)`),
          sql`, `,
        );
        await tx.execute(sql`
          UPDATE players AS p
          SET role_id = ${whitelistRoleId}::uuid, role_expires_at = NULL, role_comment = v.comment
          FROM (VALUES ${values}) AS v(id, comment)
          WHERE p.id = v.id
        `);
        changedPlayerIds.push(...changes.map((change) => change.playerId));
        await publishAdminsCfgSyncForAllServers(tx, {
          reason: 'whitelist.member.add',
          actor_player_id: requestUser(req).playerId,
          enqueued_at: new Date().toISOString(),
          request_id: req.id,
        });
      });
      for (const playerId of changedPlayerIds) invalidatePermissionCache(playerId);
      if (!whitelistRole.panelAccess) {
        await revokeAllForPlayers(app.db, app.redis, changedPlayerIds, app.liveBus);
      }
      req.auditSnapshots = {
        targetId: String(PANEL_META_SINGLETON_ID),
        after: { imported: result.imported, skipped: result.skipped.length },
      };
      return result;
    },
  );

  fast.get(
    '/api/v1/whitelist/export',
    { config: { permissions: ['whitelist:view'], audit: false } },
    async (_req, reply) => {
      const whitelistRoleId = await loadWhitelistRoleId();
      const rows = whitelistRoleId
        ? await app.db
            .select({
              steamId64: players.steamId64,
              canonicalName: players.canonicalName,
              roleComment: players.roleComment,
            })
            .from(players)
            .where(eq(players.roleId, whitelistRoleId))
            .orderBy(players.canonicalNameNormalized)
        : [];
      const lines = [
        'steam_id64,canonical_name,comment',
        ...rows
          .filter((row) => row.steamId64 !== null)
          .map((row) =>
            [
              // biome-ignore lint/style/noNonNullAssertion: filtered above
              row.steamId64!.toString(),
              csvCell(row.canonicalName),
              csvCell(row.roleComment ?? ''),
            ].join(','),
          ),
      ];
      const body = `${lines.join('\r\n')}\r\n`;
      const stamp = new Date().toISOString().slice(0, 10);
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="whitelist-${stamp}.csv"`);
      return reply.send(body);
    },
  );
};

export default whitelistRoutes;
