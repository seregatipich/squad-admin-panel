import {
  PERMISSION_KEYS,
  PERMISSION_REQUIREMENTS,
  type PermissionKey,
  type PermissionRequirement,
} from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import {
  buildRolePermissionContext,
  type RoleGrantDefinition,
  toSnakeCase,
} from '../src/lib/rbac.js';

/**
 * `PERMISSION_REQUIREMENTS` (shared-config) is what the role editor reads to grey out inert rows of
 * an explicit-permissions role. These tests derive the truth from `buildRolePermissionContext`, so
 * the table cannot drift from the gates in `rbac.ts`.
 */

const BARE_ROLE: RoleGrantDefinition = {
  name: 'Requirements Probe',
  isSystemRole: false,
  explicitPermissions: true,
  panelAccess: true,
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
  combatView: true,
  canManageInfrastructure: false,
  squadPermissions: [],
};

/** The role with exactly `requirements` met, and a row for every catalogue key. */
function granted(requirements: readonly PermissionRequirement[]): Set<PermissionKey> {
  const role: RoleGrantDefinition = { ...BARE_ROLE };
  const squad: string[] = [];
  for (const requirement of requirements) {
    if ('squad' in requirement) squad.push(requirement.squad);
    else {
      const flag = Object.keys(role).find((key) => toSnakeCase(key) === requirement.flag);
      if (!flag) throw new Error(`unknown flag ${requirement.flag}`);
      (role as unknown as Record<string, boolean>)[flag] = true;
    }
  }
  return buildRolePermissionContext('probe', { ...role, squadPermissions: squad }, PERMISSION_KEYS)
    .permissions;
}

describe('PERMISSION_REQUIREMENTS', () => {
  it('names exactly the keys a bare panel role cannot hold', () => {
    const inert = PERMISSION_KEYS.filter((key) => !granted([]).has(key));
    expect(Object.keys(PERMISSION_REQUIREMENTS).sort()).toEqual([...inert].sort());
  });

  it.each(
    Object.entries(PERMISSION_REQUIREMENTS) as [PermissionKey, readonly PermissionRequirement[]][],
  )('%s needs exactly its listed requirements', (key, requirements) => {
    expect(granted(requirements).has(key)).toBe(true);
    for (const missing of requirements) {
      expect(granted(requirements.filter((other) => other !== missing)).has(key)).toBe(false);
    }
  });
});
