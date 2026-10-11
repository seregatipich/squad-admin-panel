import helmet from '@fastify/helmet';
import fp from 'fastify-plugin';

/** Browser features the API (a JSON service) never needs; mirrors the web app's policy. */
export const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

/**
 * Security response headers for every API reply: `@fastify/helmet`'s defaults
 * (CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, COOP, …) plus a
 * `Permissions-Policy`, which helmet does not set. The hook runs on `onSend`
 * so the rate limiter's and the auth hook's early answers carry it too.
 */
export default fp(
  async (app) => {
    await app.register(helmet, { global: true });
    app.addHook('onSend', async (_req, reply) => {
      reply.header('permissions-policy', PERMISSIONS_POLICY);
    });
  },
  { name: 'security-headers' },
);
