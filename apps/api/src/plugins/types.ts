import type { BridgeClient } from '@squad/bridge-client';
import type { DatabaseClient } from '@squad/db';
import type { SessionScope } from '@squad/db/schema';
import type { PermissionKey, SquadPermissionKey } from '@squad/shared-config';
import type Redis from 'ioredis';
import type { AppConfig } from '../config.js';
import type { AuditActor } from '../lib/audit.js';
import type { PermissionContext, RoleFlagName } from '../lib/rbac.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    permissions?: readonly PermissionKey[];
    /**
     * Role capabilities (e.g. `canManageClans`, `panelAccess`) the caller must
     * all hold, for routes gated on a role flag that has no `permissions` key.
     * Enforced by the global hook in `plugins/auth.ts` right after
     * `permissions`; a miss answers 403 `{ error: 'forbidden', required: [flag] }`
     * where `flag` is the snake_case flag name.
     */
    roleFlags?: readonly RoleFlagName[];
    /**
     * Live-Squad permissions (`ban`, `kick`, `changemap`, …) the caller's role
     * must all hold; they have no catalogue key. Enforced by the global hook in
     * `plugins/auth.ts` right after `roleFlags`; a miss answers 403
     * `{ error: 'forbidden', required: [permission] }` with the missing permission.
     */
    squadPermissions?: readonly SquadPermissionKey[];
    /**
     * Audit policy of the route (enforced by
     * `test/audit-coverage.test.ts` for every mutating route):
     * - `{ action, resource }` — `plugins/audit.ts` writes one audit_log row
     *   after the response;
     * - `'manual'` — the handler writes its own audit_log rows with
     *   `writeAuditEntry` (e.g. several rows, or only on success);
     * - `false` — not audited: reads, or an allowlisted machine integration.
     */
    audit?: { action: string; resource: string } | 'manual' | false;
    /**
     * Opts the route into being reachable by a `self_service`-scoped session — a Steam login for a
     * player whose role has no `panel_access`. Every other route treats such a session as anonymous
     * (`apps/api/src/plugins/auth.ts`), so a self-service route MUST scope all
     * of its data to `req.user.playerId` and never accept a foreign id.
     */
    selfService?: boolean;
    /**
     * Explicitly opts a route out of authentication. The global
     * `onRequest` hook in `apps/api/src/plugins/auth.ts` is fail-closed: any
     * route without this flag requires `req.user` to be set, even if it also
     * declares no `permissions`. Set this only for routes that are
     * deliberately public (health probes, signature-gated webhooks, public
     * data portals) — never as a default.
     */
    public?: boolean;
  }
  interface FastifyInstance {
    db: DatabaseClient;
    redis: Redis;
    bridge: BridgeClient;
    encryptionKey: Buffer;
    config: AppConfig;
    makeBridgeClient: () => BridgeClient;
  }
  interface FastifyRequest {
    session?: { id: string; playerId: string; scope: SessionScope };
    user?: {
      playerId: string;
      steamId64: bigint | null;
      canonicalName: string;
      avatarUrl: string | null;
      permissions: PermissionContext;
    };
    apiTokenId?: string;
    requestId: string;
    /**
     * Optional before/after snapshots for the declarative audit hook (`plugins/audit.ts`). A route that
     * declares `config.audit` may set this during the handler; the hook persists them alongside the
     * entry it was already going to write. This lets a route show before/after in audit_log without
     * opting out of `config.audit` (the CI guard in `test/audit-coverage.test.ts` accepts `audit: false`
     * on a mutating route only for its short allowlist of machine integrations).
     *
     * `targetId` overrides the id the hook derives from route params, so a POST (no `:id` param) can
     * still name the row it created.
     */
    auditSnapshots?: {
      before?: unknown;
      after?: unknown;
      targetId?: string | null;
      /**
       * Narrows the declared action when one route covers several (a command
       * dispatcher); the declared `config.audit.action` is the fallback row.
       */
      action?: string;
      /**
       * Actor of a request that carries no `req.user` of its own, e.g. a signed
       * webhook acting on behalf of a linked player.
       */
      actor?: AuditActor;
      /** Extra queryable fields merged into the row's context; the hook's own keys win. */
      context?: Record<string, unknown>;
    };
    /**
     * Set by `auditRequestInTransaction` (`lib/request-audit.ts`) once the
     * handler has written this request's audit row inside its own
     * transaction; the `onResponse` hook then skips the request.
     */
    auditWritten?: boolean;
    /**
     * Request ids of the RCON commands this request handed to worker-rcon (collected by
     * `sendRconCommandViaWorker` when the route passes `linkTo: req`). The audit row stores them as
     * `context.rcon_request_ids`, the join key to `rcon_command_journal.request_id` (#185).
     */
    rconRequestIds?: string[];
  }
}
