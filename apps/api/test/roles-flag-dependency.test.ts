import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { v7 as uuidv7 } from 'uuid';
import { afterEach, describe, expect, it } from 'vitest';
import rolesRoutes from '../src/routes/roles.js';

/**
 * Every panel flag of a role means nothing without `panel_access`, and the role
 * editor clears them all when `panel_access` is turned off. POST and PUT
 * /api/v1/roles must refuse the same combinations (not only the role-management
 * and IP flags). The caller is an Owner, so no hierarchy check interferes; the
 * database stub serves one stored panel-less role and fails the test on any
 * write, so every case must be refused before storage.
 */
const STORED_ROLE = {
  id: uuidv7(),
  name: 'Stored',
  isSystemRole: false,
  panelAccess: false,
  canViewIps: false,
  canAssignRoles: false,
  canEditRoles: false,
  canManageIssues: false,
  canManageBanSources: false,
  canManageIntegrations: false,
  canManageClans: false,
  canManageEconomy: false,
  canManageMedia: false,
  canHandleReports: false,
  canManageInfrastructure: false,
  combatView: false,
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  const refuseWrite = () => {
    throw new Error('an invalid role must not be written');
  };
  const db = {
    // `.where()` is awaited directly for the squad/explicit permission reads
    // and chained with `.limit(1)` for the role row itself.
    select: () => ({
      from: () => ({
        where: () => Object.assign(Promise.resolve([]), { limit: async () => [STORED_ROLE] }),
      }),
    }),
    insert: refuseWrite,
    update: refuseWrite,
    transaction: refuseWrite,
  };
  app.decorate('db', db as never);
  app.addHook('onRequest', async (req) => {
    (req as { user?: unknown }).user = {
      playerId: uuidv7(),
      permissions: { isOwner: true, roleId: null },
    };
  });
  await app.register(rolesRoutes);
  await app.ready();
  return app;
}

const PANEL_GATED_FLAGS = [
  'can_manage_issues',
  'can_manage_ban_sources',
  'can_manage_integrations',
  'can_manage_clans',
  'can_manage_economy',
  'can_handle_reports',
  'can_manage_infrastructure',
] as const;

describe('role flags require panel_access', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it.each(PANEL_GATED_FLAGS)('refuses creating a panel-less role with %s', async (flag) => {
    app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      payload: { name: 'NoPanel', color: 'blue', [flag]: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'panel_access_required' });
  });

  it.each(PANEL_GATED_FLAGS)('refuses setting %s on a stored panel-less role', async (flag) => {
    app = await buildApp();
    const res = await app.inject({
      method: 'PUT',
      url: `/api/v1/roles/${STORED_ROLE.id}`,
      payload: { [flag]: true, expected_etag: 'unused-the-edit-is-refused-before-storage' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'panel_access_required' });
  });

  it('keeps the historical code for the role-management flags', async () => {
    app = await buildApp();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/roles',
      payload: { name: 'NoPanel', color: 'blue', can_assign_roles: true, can_manage_clans: true },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'panel_access_required_for_role_management' });
  });
});
