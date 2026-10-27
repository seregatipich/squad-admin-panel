import { randomBytes } from 'node:crypto';
import { fetchSteamProfile } from '@squad/steam-api';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  establishAuthenticatedPlayerSession,
  type PlayerIdentity,
} from '../lib/authenticated-player.js';
import { consumeSetupClaim, SETUP_CLAIM_COOKIE } from '../lib/setup-claim.js';
import { buildLoginRedirectUrl, verifyWithSteam } from '../lib/steam-openid.js';
import { HOST_COOKIE_ATTRIBUTES } from '../plugins/auth.js';

const NONCE_COOKIE = '__Host-steam-nonce';
const NONCE_TTL_SECONDS = 300;
const NONCE_REDIS_PREFIX = 'steam-nonce:';
const RESPONSE_NONCE_REDIS_PREFIX = 'steam-response-nonce:';
const RESPONSE_NONCE_TTL_SECONDS = 3600;
/**
 * Profile enrichment on login is best-effort (a stub name is used on failure),
 * so a slow Steam Web API may delay the sign-in by at most this long.
 */
const STEAM_LOGIN_PROFILE_TIMEOUT_MS = 3_000;

/**
 * Steam OpenID callback query: our nonce `n` plus the provider's
 * `openid.*` fields. Every value must be a single string — a repeated key
 * (which the querystring parser turns into an array) is a 400 instead of
 * being dropped before signature verification. `n` stays optional so a
 * missing nonce still answers the specific `nonce_mismatch`.
 */
const callbackQuery = z
  .object({
    n: z.string().max(128).optional(),
    'openid.return_to': z.string().max(2048).optional(),
  })
  .catchall(z.string().max(2048));

const steamRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/api/v1/auth/steam/login',
    { config: { audit: false, public: true, rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      // The `__Host-` nonce cookie is scoped to the host that served this route,
      // while the callback always returns to PANEL_PUBLIC_URL: a login started
      // under another name would end in `nonce_mismatch`. `req.host` follows
      // TRUST_PROXY, so behind the Next.js rewrite it is the browser's host.
      const panelUrl = new URL(app.config.PANEL_PUBLIC_URL);
      if (req.host !== panelUrl.host) {
        const query = req.raw.url?.split('?', 2)[1];
        const canonicalLogin = `${app.config.PANEL_PUBLIC_URL.replace(/\/+$/, '')}/api/v1/auth/steam/login`;
        return reply.redirect(query ? `${canonicalLogin}?${query}` : canonicalLogin, 302);
      }
      const nonce = randomBytes(16).toString('base64url');
      await app.redis.set(
        `${NONCE_REDIS_PREFIX}${nonce}`,
        JSON.stringify({ ts: Date.now(), ip: req.ip }),
        'EX',
        NONCE_TTL_SECONDS,
      );
      reply.setCookie(NONCE_COOKIE, nonce, {
        ...HOST_COOKIE_ATTRIBUTES,
        maxAge: NONCE_TTL_SECONDS,
      });
      const url = buildLoginRedirectUrl({
        panelPublicUrl: app.config.PANEL_PUBLIC_URL,
        nonce,
      });
      return reply.redirect(url, 302);
    },
  );

  fast.get(
    '/api/v1/auth/steam/callback',
    {
      schema: { querystring: callbackQuery },
      config: { audit: false, public: true, rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const q = req.query;
      const queryNonce = q.n;
      const cookieNonce = req.cookies[NONCE_COOKIE];
      reply.clearCookie(NONCE_COOKIE, HOST_COOKIE_ATTRIBUTES);

      if (!queryNonce || !cookieNonce || queryNonce !== cookieNonce) {
        return reply.code(400).send({ error: 'nonce_mismatch' });
      }

      const stored = await app.redis.getdel(`${NONCE_REDIS_PREFIX}${queryNonce}`);
      if (!stored) return reply.code(400).send({ error: 'nonce_expired' });

      const expectedReturnPrefix = `${app.config.PANEL_PUBLIC_URL.replace(/\/+$/, '')}/api/v1/auth/steam/callback`;
      const returnTo = q['openid.return_to'];
      if (!returnTo || !returnTo.startsWith(expectedReturnPrefix)) {
        return reply.code(400).send({ error: 'return_to_mismatch' });
      }
      // `openid.return_to` is covered by Steam's signature, `n` is not: bind
      // the signed value to the nonce this browser started the login with.
      const signedNonces = new URL(returnTo).searchParams.getAll('n');
      if (signedNonces.length !== 1 || signedNonces[0] !== queryNonce) {
        return reply.code(400).send({ error: 'return_to_mismatch' });
      }

      let steamId64: bigint;
      let responseNonce: string;
      try {
        const params: Record<string, string> = {};
        for (const [k, v] of Object.entries(q)) {
          if (k.startsWith('openid.') && v !== undefined) params[k] = v;
        }
        const verified = await verifyWithSteam(params);
        steamId64 = verified.steamId64;
        responseNonce = verified.responseNonce;
      } catch (err) {
        req.log.warn({ err }, 'steam verification failed');
        return reply.redirect('/login?error=auth_failed', 302);
      }

      const setNonceOk = await app.redis.set(
        `${RESPONSE_NONCE_REDIS_PREFIX}${responseNonce}`,
        '1',
        'EX',
        RESPONSE_NONCE_TTL_SECONDS,
        'NX',
      );
      if (setNonceOk !== 'OK') return reply.code(400).send({ error: 'replay_detected' });

      let canonicalName = `Player ${String(steamId64).slice(-4)}`;
      let nameIsPlaceholder = true;
      let avatarUrl: string | null = null;
      try {
        const profile = await fetchSteamProfile(steamId64, {
          apiKey: app.config.STEAM_API_KEY ?? '',
          redis: app.redis,
          timeoutMs: STEAM_LOGIN_PROFILE_TIMEOUT_MS,
        });
        if (profile?.persona) {
          canonicalName = profile.persona;
          nameIsPlaceholder = false;
        }
        if (profile?.avatarUrl) avatarUrl = profile.avatarUrl;
      } catch (err) {
        req.log.warn({ err }, 'steam profile enrichment failed (non-fatal)');
      }

      const identity: PlayerIdentity = { steamId64, canonicalName, avatarUrl, nameIsPlaceholder };
      // Spent on every login that carries it, so a claim authorizes one attempt.
      const setupAuthorized = await consumeSetupClaim(app.redis, req.cookies[SETUP_CLAIM_COOKIE]);
      reply.clearCookie(SETUP_CLAIM_COOKIE, HOST_COOKIE_ATTRIBUTES);
      await establishAuthenticatedPlayerSession(app, req, reply, identity, { setupAuthorized });
      return reply;
    },
  );
};

export default steamRoutes;
