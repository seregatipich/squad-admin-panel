/**
 * Discord OAuth2 authorization-code helpers for the account-link flow
 * (DISCORD-4, issue #151). The repository talks to Discord over raw `fetch`
 * (see `apps/workers/discord/src/sender.ts`), so this module only shapes the
 * two HTTP calls the callback needs and validates what Discord answers with.
 *
 * Endpoints and the credential-passing scheme follow the current Discord
 * documentation (https://docs.discord.com/developers/topics/oauth2): the token
 * exchange is a form-encoded POST authenticated with **HTTP Basic**, never with
 * the client secret in the body.
 */
import { parseResponseJson } from '@squad/shared-types';
import { z } from 'zod';

const AUTHORIZE_ENDPOINT = 'https://discord.com/oauth2/authorize';
const TOKEN_ENDPOINT = 'https://discord.com/api/oauth2/token';
const CURRENT_USER_ENDPOINT = 'https://discord.com/api/users/@me';

const tokenResponseSchema = z.object({ access_token: z.string().min(1) });

/** `username` and `global_name` are cosmetic: a malformed value degrades instead of failing the link. */
const currentUserSchema = z.object({
  id: z.string().min(1),
  username: z.string().catch(''),
  global_name: z.string().nullable().catch(null),
});

/** Only the identity is requested — no guilds, no email. */
const DISCORD_OAUTH_SCOPE = 'identify';

/**
 * Upper bound on each Discord HTTP call. A stalled Discord would otherwise hold
 * the callback request and its socket open until undici's multi-minute defaults.
 */
const DISCORD_HTTP_TIMEOUT_MS = 10_000;

/** Path the Discord application must have registered as its redirect URI. */
export const DISCORD_CALLBACK_PATH = '/api/v1/auth/discord/callback';

/** Subset of the Discord user object the link flow consumes. */
export interface DiscordUser {
  id: string;
  username: string;
  global_name: string | null;
}

export interface BuildAuthorizeUrlInput {
  clientId: string;
  redirectUri: string;
  state: string;
}

export interface ExchangeCodeDeps {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: typeof fetch;
  /** Per-request timeout; defaults to {@link DISCORD_HTTP_TIMEOUT_MS}. */
  timeoutMs?: number;
}

export interface FetchDiscordUserDeps {
  fetch?: typeof fetch;
  /** Per-request timeout; defaults to {@link DISCORD_HTTP_TIMEOUT_MS}. */
  timeoutMs?: number;
}

/**
 * Builds the absolute callback URL from the panel's public origin. Must match
 * the redirect URI registered on the Discord application byte for byte —
 * Discord rejects the exchange otherwise.
 */
export function buildRedirectUri(panelPublicUrl: string): string {
  return `${panelPublicUrl.replace(/\/+$/, '')}${DISCORD_CALLBACK_PATH}`;
}

/** Builds the Discord consent-screen URL the login route redirects the browser to. */
export function buildAuthorizeUrl(input: BuildAuthorizeUrlInput): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: input.clientId,
    scope: DISCORD_OAUTH_SCOPE,
    state: input.state,
    redirect_uri: input.redirectUri,
  });
  return `${AUTHORIZE_ENDPOINT}?${params.toString()}`;
}

/**
 * Trades an authorization code for an access token.
 *
 * Returns `null` — without contacting Discord at all — when the deployment has
 * no client credentials configured, mirroring `fetchSteamProfile`'s
 * `if (!deps.apiKey) return null` guard so an unconfigured panel degrades
 * instead of emitting a doomed request.
 *
 * @throws when Discord answers non-2xx, answers with a body that is not JSON or
 *   carries no `access_token` ({@link JsonBoundaryError}), or does not answer
 *   within `deps.timeoutMs`.
 */
export async function exchangeCode(code: string, deps: ExchangeCodeDeps): Promise<string | null> {
  if (!deps.clientId || !deps.clientSecret) return null;
  const f = deps.fetch ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: deps.redirectUri,
  });
  const basic = Buffer.from(`${deps.clientId}:${deps.clientSecret}`).toString('base64');
  const res = await f(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basic}`,
    },
    body: body.toString(),
    signal: AbortSignal.timeout(deps.timeoutMs ?? DISCORD_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`discord token exchange HTTP ${res.status}`);
  const token = await parseResponseJson(tokenResponseSchema, res, 'discord token response');
  return token.access_token;
}

/**
 * Reads the authorizing user's identity with the freshly issued access token.
 *
 * @throws when Discord answers non-2xx, the payload is not JSON or carries no
 *   usable `id` ({@link JsonBoundaryError}), or Discord does not answer within
 *   `deps.timeoutMs`.
 */
export async function fetchDiscordUser(
  accessToken: string,
  deps: FetchDiscordUserDeps = {},
): Promise<DiscordUser> {
  const f = deps.fetch ?? fetch;
  const res = await f(CURRENT_USER_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(deps.timeoutMs ?? DISCORD_HTTP_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`discord users/@me HTTP ${res.status}`);
  return parseResponseJson(currentUserSchema, res, 'discord users/@me response');
}

/**
 * Picks the name stored as the link snapshot: Discord's display name when set,
 * otherwise the handle, otherwise the raw snowflake so the column is never empty.
 */
export function displayNameFor(user: DiscordUser): string {
  if (user.global_name && user.global_name.length > 0) return user.global_name;
  if (user.username.length > 0) return user.username;
  return user.id;
}
