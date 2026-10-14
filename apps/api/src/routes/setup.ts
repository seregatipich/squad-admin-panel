import { panelMeta } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestUser } from '../lib/request-user.js';
import {
  isSetupTokenValid,
  issueSetupClaim,
  SETUP_CLAIM_COOKIE,
  SETUP_CLAIM_TTL_SECONDS,
} from '../lib/setup-claim.js';
import { HOST_COOKIE_ATTRIBUTES } from '../plugins/auth.js';

const completeBody = z.object({
  // Trim before the length check so a whitespace-only name is rejected (400)
  // rather than persisted as an empty string into a setup that then locks (410).
  organization_name: z.string().trim().min(1).max(100),
});

const claimTokenBody = z.object({ token: z.string().min(1).max(256) });

const setupRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  // Intentionally NOT gated behind the setup_completed 410: the wizard page is a
  // client-rendered SPA that has no other way to learn it must redirect away once
  // setup is done. `/status` therefore stays a public 200 status probe for the
  // whole lifecycle (before and after completion); the wizard becomes unreachable
  // by reading `setup_completed: true` here and redirecting to `/`. Only the
  // mutating `/setup/complete` returns 410 after completion (see below).
  fast.get('/api/v1/setup/status', { config: { audit: false, public: true } }, async () => {
    const meta = await app.db.select().from(panelMeta).where(eq(panelMeta.id, 1)).limit(1);
    const row = meta[0];
    return {
      setup_completed: row?.setupCompleted ?? false,
      first_owner_claimed: row?.firstOwnerClaimed ?? false,
    };
  });

  // First step of claiming an unowned panel: the visitor proves the one-time
  // PANEL_SETUP_TOKEN, and the browser gets a short-lived cookie that the Steam
  // callback spends to promote that login to Owner. Throttled per IP because the
  // token is the only thing standing between an anonymous visitor and the panel.
  fast.post(
    '/api/v1/setup/claim-token',
    {
      schema: { body: claimTokenBody },
      config: {
        audit: { action: 'setup.claim_token', resource: 'panel' },
        public: true,
        rateLimit: { max: 5, timeWindow: '1 minute' },
      },
    },
    async (req, reply) => {
      const meta = await app.db.select().from(panelMeta).where(eq(panelMeta.id, 1)).limit(1);
      if (meta[0]?.firstOwnerClaimed) {
        return reply.code(410).send({ error: 'first_owner_already_claimed' });
      }
      if (!app.config.PANEL_SETUP_TOKEN) {
        return reply.code(503).send({ error: 'setup_token_not_configured' });
      }
      if (!isSetupTokenValid(app.config.PANEL_SETUP_TOKEN, req.body.token)) {
        return reply.code(403).send({ error: 'invalid_setup_token' });
      }

      reply.setCookie(SETUP_CLAIM_COOKIE, await issueSetupClaim(app.redis), {
        ...HOST_COOKIE_ATTRIBUTES,
        maxAge: SETUP_CLAIM_TTL_SECONDS,
      });
      return { ok: true };
    },
  );

  fast.post(
    '/api/v1/setup/complete',
    {
      schema: { body: completeBody },
      config: { audit: { action: 'setup.complete', resource: 'panel' } },
    },
    async (req, reply) => {
      // 410 before 403: an authenticated non-owner still sees 410 once setup
      // is done.
      const before = await app.db.select().from(panelMeta).where(eq(panelMeta.id, 1)).limit(1);
      if (before[0]?.setupCompleted) {
        return reply.code(410).send({ error: 'setup_already_completed' });
      }

      if (!requestUser(req).permissions.isOwner) {
        return reply.code(403).send({ error: 'only_owner_can_complete_setup' });
      }

      // Condition the UPDATE on setup_completed still being false so two
      // concurrent completions can't both report success; only the winner
      // gets a returned row.
      const updated = await app.db
        .update(panelMeta)
        .set({
          setupCompleted: true,
          organizationName: req.body.organization_name,
        })
        .where(and(eq(panelMeta.id, 1), eq(panelMeta.setupCompleted, false)))
        .returning();
      const after = updated[0];
      if (!after) return reply.code(410).send({ error: 'setup_already_completed' });

      req.auditSnapshots = {
        before: { organization_name: before[0]?.organizationName ?? null },
        after: { organization_name: after.organizationName },
      };

      return { ok: true };
    },
  );
};

export default setupRoutes;
