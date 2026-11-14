import { playerApiTokens, sessions as sessionsTable } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import {
  API_TOKEN_TOUCH_THROTTLE_SECONDS,
  extractBearerToken,
  hashApiToken,
  looksLikeApiToken,
} from '../lib/api-tokens.js';
import { forbiddenBody } from '../lib/forbidden.js';
import { loadAuthContext, narrowToTokenScopes, toSnakeCase } from '../lib/rbac.js';
import { refreshSessionCache, resolveSession, touchSession } from '../lib/sessions.js';

export const SESSION_COOKIE = '__Host-sid';

/**
 * Attributes every panel `__Host-` cookie is set AND cleared with.
 *
 * A browser only accepts a `__Host-`-prefixed cookie that is `Secure`, has
 * `Path=/` and no `Domain` (RFC 6265bis §4.1.3.2). That applies to the
 * expiring `Set-Cookie` a logout sends too: a deletion without `Secure` is
 * dropped whole, so the dead cookie would stay on the client. Pass
 * this object to `reply.clearCookie` and spread it into `reply.setCookie`.
 */
export const HOST_COOKIE_ATTRIBUTES = {
  path: '/',
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
} as const;

export default fp(async (app) => {
  const ttlSeconds = app.config.SESSION_TTL_SECONDS;
  const throttleSeconds = app.config.SESSION_TOUCH_THROTTLE_SECONDS;
  const absoluteTtlSeconds = app.config.SESSION_ABSOLUTE_TTL_SECONDS;

  app.addHook('onRequest', async (req, reply) => {
    const cookieToken = req.cookies[SESSION_COOKIE];
    if (cookieToken) {
      // The session itself is resolved on every request, so revoking it (Redis
      // entry and row deleted) takes effect at once; only the player's identity
      // and role come from the 30 s auth cache (`loadAuthContext`).
      const session = await resolveSession(app.db, app.redis, cookieToken, absoluteTtlSeconds);
      const auth = session ? await loadAuthContext(app.db, session.playerId) : null;
      if (session && auth) {
        const { player, permissions } = auth;
        req.session = { id: session.id, playerId: player.id, scope: session.scope };
        req.user = {
          playerId: player.id,
          steamId64: player.steamId64,
          canonicalName: player.canonicalName,
          avatarUrl: null,
          permissions,
        };
        const touched = await touchSession({
          sessionId: session.id,
          redis: app.redis,
          now: new Date(),
          lastActivityAt: session.lastActivityAt,
          ttlSeconds,
          throttleSeconds,
          updateDb: async (expiresAt, lastActivityAt) => {
            await app.db
              .update(sessionsTable)
              .set({ expiresAt, lastActivityAt })
              .where(eq(sessionsTable.id, session.id));
            // The cached entry still carries the pre-touch deadline:
            // rewrite it rather than delete it, so the next request does not
            // fall through to Postgres.
            await refreshSessionCache(app.redis, { ...session, expiresAt, lastActivityAt });
          },
        });
        if (touched) {
          reply.setCookie(SESSION_COOKIE, cookieToken, {
            ...HOST_COOKIE_ATTRIBUTES,
            maxAge: ttlSeconds,
          });
        }
      }
    } else {
      const bearer = extractBearerToken(req.headers.authorization);
      if (bearer && looksLikeApiToken(bearer)) {
        // The token row is read on every request (not cached) so that setting
        // `revoked_at` takes effect at once; the owner's identity and role
        // come from the 30 s auth cache.
        const tokenHash = hashApiToken(bearer);
        const tokenRows = await app.db
          .select({
            id: playerApiTokens.id,
            playerId: playerApiTokens.playerId,
            scopes: playerApiTokens.scopes,
          })
          .from(playerApiTokens)
          .where(and(eq(playerApiTokens.tokenHash, tokenHash), isNull(playerApiTokens.revokedAt)))
          .limit(1);
        const token = tokenRows[0];
        const auth = token ? await loadAuthContext(app.db, token.playerId) : null;
        // A token delegates its owner's *panel* access: once the owner's live role no longer grants
        // `panel_access` the token stops authenticating at all. It is not revoked: restoring the role
        // restores the token (the "live intersect" rule in docs/architecture/decisions.md). Flags and Squad
        // permissions are narrowed to the token's scopes, see `narrowToTokenScopes`.
        if (token && auth?.permissions.panelAccess) {
          const { player, permissions } = auth;
          req.user = {
            playerId: player.id,
            steamId64: player.steamId64,
            canonicalName: player.canonicalName,
            avatarUrl: null,
            permissions: narrowToTokenScopes(permissions, token.scopes),
          };
          req.apiTokenId = token.id;
          await touchApiTokenLastUsed(app, token.id);
        }
      }
    }

    // Session without live panel access: `auth-steam.ts` mints a `self_service` session for a player
    // whose role has no `panel_access` (to manage their own VIP on `/me`); a `panel` session whose owner
    // later lost `panel_access` is treated the same way. Both are honoured ONLY on routes that opt in
    // with `config.selfService`; elsewhere the request is downgraded to anonymous. Deny-by-default is
    // required because `loadUserPermissions` still honours explicit `role_permissions` rows, and routes
    // authorise on `req.user` alone or on `squadPermissions`, which `rbac.ts` does not gate on
    // `panel_access`. Downgrading instead of 403 keeps public routes public and leaks nothing about the
    // caller. A real admin is never over-restricted: once the player holds `panel_access` the gate
    // lifts without re-login.
    if (
      req.session &&
      !req.user?.permissions.panelAccess &&
      req.routeOptions.config.selfService !== true
    ) {
      req.user = undefined;
      req.session = undefined;
      req.apiTokenId = undefined;
    }

    // Fail-closed default: a route requires authentication unless it opts out with `config.public: true`;
    // `config.permissions` narrows it further to specific permission holders.
    // An unrouted request carries no route config: leave it to the not-found handler instead of
    // sending a 401 that the handler then fails to overwrite (FST_ERR_REP_ALREADY_SENT).
    if (req.is404) return;
    if (req.routeOptions.config.public === true) return;
    if (!req.user) return reply.code(401).send({ error: 'unauthenticated' });
    const required = req.routeOptions.config.permissions ?? [];
    for (const perm of required) {
      if (!req.user.permissions.permissions.has(perm)) {
        return reply.code(403).send(forbiddenBody(required));
      }
    }
    for (const flag of req.routeOptions.config.roleFlags ?? []) {
      if (!req.user.permissions[flag]) {
        return reply.code(403).send(forbiddenBody([toSnakeCase(flag)]));
      }
    }
    for (const permission of req.routeOptions.config.squadPermissions ?? []) {
      if (!req.user.permissions.squadPermissions.has(permission)) {
        return reply.code(403).send(forbiddenBody([permission]));
      }
    }
  });
});

async function touchApiTokenLastUsed(app: FastifyInstance, tokenId: string): Promise<void> {
  const lockKey = `api-token-touch:${tokenId}`;
  const ok = await app.redis.set(lockKey, '1', 'EX', API_TOKEN_TOUCH_THROTTLE_SECONDS, 'NX');
  if (ok !== 'OK') return;
  await app.db
    .update(playerApiTokens)
    .set({ lastUsedAt: new Date() })
    .where(eq(playerApiTokens.id, tokenId));
}
