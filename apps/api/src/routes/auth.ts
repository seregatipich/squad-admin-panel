import { playerNameHistory, players, roles, sessions as sessionsTable } from '@squad/db/schema';
import { and, desc, eq, gt } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestUser } from '../lib/request-user.js';
import { revokeAllForPlayer, revokeSession, tokenIdFromToken } from '../lib/sessions.js';
import { HOST_COOKIE_ATTRIBUTES, SESSION_COOKIE } from '../plugins/auth.js';

/**
 * Сколько прошлых ников отдавать. Историю листает человек глазами, а у
 * заметного игрока она набирает сотни строк — без потолка запрос когда-нибудь
 * выльет их все в шапку страницы.
 */
const NAME_HISTORY_LIMIT = 50;

/**
 * `GET /api/v1/me`: the caller's identity and the capabilities the web shell
 * gates pages and controls on. Role flags with no catalogue key are exposed
 * one by one, since `permissions` cannot carry them.
 */
const meResponse = z.object({
  player_id: z.string(),
  steam_id64: z.string().nullable(),
  canonical_name: z.string(),
  avatar_url: z.string().nullable(),
  permissions: z.array(z.string()).describe('Effective panel permission keys.'),
  squad_permissions: z.array(z.string()).describe('Live-Squad permissions of the role.'),
  can_manage_ban_sources: z.boolean(),
  can_manage_clans: z.boolean(),
  can_handle_reports: z.boolean(),
  can_manage_media: z
    .boolean()
    .describe('Role flag `can_manage_media`: may delete and detach media other users added.'),
  combat_view: z
    .boolean()
    .describe('Role flag `combat_view`: may read combat events, teamkills and vehicle stats.'),
});

const authRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.post(
    '/api/v1/auth/logout',
    {
      // A self-service session must always be able to end itself.
      config: { audit: { action: 'user.logout', resource: 'session' }, selfService: true },
    },
    async (req, reply) => {
      const token = req.cookies[SESSION_COOKIE];
      if (token) {
        const sessionId = tokenIdFromToken(token);
        await revokeSession(app.db, app.redis, sessionId);
        if (req.user) {
          app.liveBus.publish({
            type: 'session.revoked',
            ts: new Date().toISOString(),
            data: { player_id: req.user.playerId, session_id: sessionId },
          });
        }
      }
      reply.clearCookie(SESSION_COOKIE, HOST_COOKIE_ATTRIBUTES);
      return { ok: true };
    },
  );

  // `selfService` because the web DAL's `requireSession()` reads this route on every render,
  // including the `(me)` self-service layout. The response is entirely self-scoped: a self-service
  // player simply sees their (empty) permissions.
  fast.get(
    '/api/v1/me',
    { schema: { response: { 200: meResponse } }, config: { audit: false, selfService: true } },
    async (req) => {
      const user = requestUser(req);
      return {
        player_id: user.playerId,
        steam_id64: user.steamId64 ? String(user.steamId64) : null,
        canonical_name: user.canonicalName,
        avatar_url: user.avatarUrl,
        permissions: Array.from(user.permissions.permissions),
        squad_permissions: Array.from(user.permissions.squadPermissions),
        can_manage_ban_sources: user.permissions.canManageBanSources,
        can_manage_clans: user.permissions.canManageClans,
        can_handle_reports: user.permissions.canHandleReports,
        // The media settings switch is disabled up front without it.
        can_manage_media: user.permissions.canManageMedia,
        // Combat routes gate on this role flag, not a catalogue key; the player card skips its combat tabs
        // (and their requests) without it.
        combat_view: user.permissions.combatView,
      };
    },
  );

  /**
   * The caller's own role and when it runs out, for the self-service «Мой VIP» page (#252). A
   * separate route rather than fields of
   * `/api/v1/me`, which every page render reads from the auth cache without a query.
   * `selfService`: the response is the session's own player only.
   */
  fast.get(
    '/api/v1/me/role',
    { config: { audit: false, selfService: true } },
    async (req, reply) => {
      const [row] = await app.db
        .select({
          roleId: players.roleId,
          roleName: roles.name,
          roleExpiresAt: players.roleExpiresAt,
        })
        .from(players)
        .leftJoin(roles, eq(roles.id, players.roleId))
        .where(eq(players.id, requestUser(req).playerId))
        .limit(1);
      if (!row) return reply.code(404).send({ error: 'player_not_found' });
      return {
        role_id: row.roleId,
        role_name: row.roleName,
        role_expires_at: row.roleExpiresAt?.toISOString() ?? null,
      };
    },
  );

  /**
   * Ники игрока: текущий игровой, ник из Steam и история смен.
   *
   * Отдельный маршрут, а не поля в `/api/v1/me`: тот дёргает шапка на каждой
   * странице панели ради прав доступа, и подшивать к нему список на полсотни
   * строк ради одного экрана «Аккаунт» — платить историей за каждый переход.
   *
   * Без `selfService`: маршрут panel-only, как и соседний `/me/sessions`.
   */
  fast.get('/api/v1/me/names', { config: { audit: false } }, async (req) => {
    const user = requestUser(req);
    const [player] = await app.db
      .select({ canonicalName: players.canonicalName, personaName: players.personaName })
      .from(players)
      .where(eq(players.id, user.playerId))
      .limit(1);
    const history = await app.db
      .select({
        name: playerNameHistory.name,
        firstSeenAt: playerNameHistory.firstSeenAt,
        lastSeenAt: playerNameHistory.lastSeenAt,
      })
      .from(playerNameHistory)
      .where(eq(playerNameHistory.playerId, user.playerId))
      .orderBy(desc(playerNameHistory.lastSeenAt))
      .limit(NAME_HISTORY_LIMIT);
    return {
      canonical_name: player?.canonicalName ?? user.canonicalName,
      persona_name: player?.personaName ?? null,
      history: history.map((entry) => ({
        name: entry.name,
        first_seen_at: entry.firstSeenAt.toISOString(),
        last_seen_at: entry.lastSeenAt.toISOString(),
      })),
    };
  });

  fast.get('/api/v1/me/sessions', { config: { audit: false } }, async (req, reply) => {
    // Reachable: an API-token caller is authenticated but has no session.
    if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
    const user = requestUser(req);
    // Панель называет этот список «активными сессиями» и обещает «устройства,
    // с которых сейчас открыта панель», поэтому протухшие строки сюда не
    // попадают: они уже никого не пускают, а кнопка «Завершить» напротив них
    // предлагает завершить то, что завершилось само.
    const rows = await app.db
      .select()
      .from(sessionsTable)
      .where(
        and(eq(sessionsTable.playerId, user.playerId), gt(sessionsTable.expiresAt, new Date())),
      )
      .orderBy(desc(sessionsTable.lastActivityAt));
    // Своё устройство — первым: оператор ищет в списке именно его, чтобы не
    // завершить сессию, из которой смотрит. Сортировка стабильна, поэтому
    // порядок по последней активности внутри остальных сохраняется.
    return rows
      .map((s) => ({
        id: s.id,
        ip: s.ip,
        user_agent: s.userAgent,
        last_activity_at: s.lastActivityAt.toISOString(),
        expires_at: s.expiresAt.toISOString(),
        current: s.id === req.session?.id,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  });

  fast.delete(
    '/api/v1/me/sessions/:id',
    {
      schema: { params: z.object({ id: z.string().min(1) }) },
      config: { audit: { action: 'user.session.revoke', resource: 'session' } },
    },
    async (req, reply) => {
      // An API-token caller is authenticated but has no session: revoking
      // sessions is a browser action, not something a token may do.
      if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
      const user = requestUser(req);
      const target = await app.db
        .select()
        .from(sessionsTable)
        .where(and(eq(sessionsTable.id, req.params.id), eq(sessionsTable.playerId, user.playerId)))
        .limit(1);
      if (target.length === 0) return reply.code(404).send({ error: 'session_not_found' });
      await revokeSession(app.db, app.redis, req.params.id);
      app.liveBus.publish({
        type: 'session.revoked',
        ts: new Date().toISOString(),
        data: { player_id: user.playerId, session_id: req.params.id },
      });
      return { ok: true };
    },
  );

  fast.delete(
    '/api/v1/me/sessions',
    {
      config: { audit: { action: 'user.session.revoke_all', resource: 'session' } },
    },
    async (req, reply) => {
      if (!req.session) return reply.code(401).send({ error: 'unauthenticated' });
      await revokeAllForPlayer(app.db, app.redis, requestUser(req).playerId, app.liveBus);
      reply.clearCookie(SESSION_COOKIE, HOST_COOKIE_ATTRIBUTES);
      return { ok: true };
    },
  );
};

export default authRoutes;
