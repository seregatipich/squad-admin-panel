import { players, roles } from '@squad/db/schema';
import { and, eq } from 'drizzle-orm';
import { invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import type { IntegrationHarness } from '../integration/harness.js';

/**
 * The `etag` `PUT /api/v1/roles/:id` demands as `expected_etag`, read the way
 * the role editor does (`GET /api/v1/roles/:id`) with a session of the
 * harness's Owner, so the caller under test keeps its own cookie.
 *
 * @param h - A harness whose database holds an Owner player.
 * @param roleId - The role about to be edited.
 */
export async function currentRoleEtag(h: IntegrationHarness, roleId: string): Promise<string> {
  const [owner] = await h.db
    .select({ id: players.id })
    .from(players)
    .innerJoin(roles, eq(roles.id, players.roleId))
    .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
    .limit(1);
  if (!owner) throw new Error('no Owner player to read the role etag with');
  invalidatePermissionCache(owner.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: owner.id,
    ip: null,
    userAgent: 'role-etag-helper',
    ttlMs: 60_000,
  });
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v1/roles/${roleId}`,
    headers: { cookie: `__Host-sid=${token}` },
  });
  if (res.statusCode !== 200) throw new Error(`GET role ${roleId} answered ${res.statusCode}`);
  return res.json<{ etag: string }>().etag;
}
