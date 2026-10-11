import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';

/** Request headers that carry a caller's credentials, so every response varies on them. */
export const CREDENTIAL_VARY = ['Cookie', 'Authorization'] as const;

/** The default for any response that may depend on who is asking. */
export const PRIVATE_NO_STORE = 'private, no-store';

/**
 * Adds {@link CREDENTIAL_VARY} to the reply's `Vary` header, keeping what a
 * route already listed (case-insensitively deduplicated); `*` stays `*`.
 */
function addCredentialVary(reply: FastifyReply): void {
  const current = reply.getHeader('vary');
  const listed =
    current === undefined
      ? []
      : String(current)
          .split(',')
          .map((field) => field.trim())
          .filter(Boolean);
  if (listed.includes('*')) return;
  const known = new Set(listed.map((field) => field.toLowerCase()));
  const merged = [...listed, ...CREDENTIAL_VARY.filter((field) => !known.has(field.toLowerCase()))];
  void reply.header('vary', merged.join(', '));
}

/** Whether a response is (or may be) specific to the caller who asked for it. */
function isCallerSpecific(req: FastifyRequest, reply: FastifyReply): boolean {
  if (req.routeOptions?.config?.public !== true) return true;
  // A public route may still read a session (the Steam self-service portals)
  // or set one (the login callback): such a response is the caller's alone.
  return (
    req.headers.cookie !== undefined ||
    req.headers.authorization !== undefined ||
    reply.hasHeader('set-cookie')
  );
}

/**
 * HTTP cache policy for every API response. Without it a browser or an
 * intermediary cache could keep authenticated data (player notes, sessions,
 * ban details) after logout or hand one caller's response to another.
 *
 * - Every response gets `Vary: Cookie, Authorization`, merged with any `Vary`
 *   the route set: a cache must never answer one caller's request with a
 *   response made for different credentials.
 * - A response that already carries `Cache-Control` keeps it — a route that
 *   wants revalidation (the banlist's `ETag` / `Last-Modified`) sets its own.
 * - Otherwise a response that may be caller-specific gets
 *   `Cache-Control: private, no-store`: every non-public route, and a
 *   `config.public` route answered to a request that carried a cookie or an
 *   `Authorization` header, or that sets a cookie. A public route answering
 *   an anonymous request (health probes, `/api/v1/public/stats`, public clan
 *   pages) is left as it was.
 *
 * Runs as `onSend`, which only sees replies sent through Fastify: a hijacked
 * WebSocket upgrade never reaches it, and a streamed body is passed through
 * untouched.
 */
export default fp(async (app) => {
  app.addHook('onSend', async (req, reply, payload) => {
    addCredentialVary(reply);
    if (!reply.hasHeader('cache-control') && isCallerSpecific(req, reply)) {
      void reply.header('cache-control', PRIVATE_NO_STORE);
    }
    return payload;
  });
});
