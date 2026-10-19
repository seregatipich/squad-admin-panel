import { PERMISSION_KEYS, type PermissionKey } from '@squad/shared-config';
import { describe, expect, it } from 'vitest';
import {
  buildRolePermissionContext,
  narrowToTokenScopes,
  type RoleGrantDefinition,
} from '../src/lib/rbac.js';

/** The 0015 `Intern`: combat_view and Squad chat permissions, no kick/ban, no other flag. */
const INTERN: RoleGrantDefinition = {
  name: 'Intern',
  isSystemRole: false,
  explicitPermissions: false,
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
  squadPermissions: ['balance', 'chat', 'cameraman', 'reserve', 'teamchange', 'canseeadminchat'],
};

const TRAINEE_KEYS: PermissionKey[] = ['events:view', 'player:view', 'server:view'];

function keysOf(role: RoleGrantDefinition, explicitKeys: readonly string[] = []): string[] {
  return [...buildRolePermissionContext('role-1', role, explicitKeys).permissions].sort();
}

describe('buildRolePermissionContext: derived mode (explicit_permissions = false)', () => {
  it('still hands out every ungated key, and explicit rows change nothing', () => {
    const derived = keysOf(INTERN);
    expect(derived).toEqual(keysOf(INTERN, TRAINEE_KEYS));
    // The server lifecycle and whitelist keys the issue (#205) is about.
    expect(derived).toEqual(
      expect.arrayContaining(['server:start', 'server:stop', 'server:restart', 'whitelist:edit']),
    );
    expect(derived.length).toBeGreaterThan(TRAINEE_KEYS.length);
  });
});

describe('buildRolePermissionContext: explicit mode', () => {
  const explicit: RoleGrantDefinition = { ...INTERN, explicitPermissions: true };

  it('holds exactly the explicit rows', () => {
    expect(keysOf(explicit, TRAINEE_KEYS)).toEqual(TRAINEE_KEYS);
  });

  it('holds nothing without rows', () => {
    expect(keysOf(explicit)).toEqual([]);
  });

  it('keeps the role flags: combat_view and the Squad permissions are not narrowed', () => {
    const context = buildRolePermissionContext('role-1', explicit, TRAINEE_KEYS);
    expect(context.combatView).toBe(true);
    expect(context.panelAccess).toBe(true);
    expect(context.squadPermissions.has('chat')).toBe(true);
  });

  it('drops a gated row whose flag is off, and unknown keys', () => {
    const rows = [
      ...TRAINEE_KEYS,
      'mod:kick',
      'config:edit',
      'role:edit',
      'player:view_ips',
      'x:y',
    ];
    expect(keysOf(explicit, rows)).toEqual(TRAINEE_KEYS);
  });

  it('grants a gated row once its flag is on', () => {
    const withKick = { ...explicit, squadPermissions: [...explicit.squadPermissions, 'kick'] };
    expect(keysOf(withKick, [...TRAINEE_KEYS, 'mod:kick'])).toEqual(
      [...TRAINEE_KEYS, 'mod:kick'].sort(),
    );
    const withIps = { ...explicit, canViewIps: true };
    expect(keysOf(withIps, [...TRAINEE_KEYS, 'player:view_ips'])).toContain('player:view_ips');
  });

  it('keeps the two keys an explicit row may grant on its own', () => {
    expect(keysOf(explicit, ['trigger:edit', 'message_template:manage'])).toEqual([
      'message_template:manage',
      'trigger:edit',
    ]);
  });

  it('leaves Owner with every key', () => {
    const owner = { ...explicit, name: 'Owner', isSystemRole: true };
    expect(keysOf(owner)).toEqual([...PERMISSION_KEYS].sort());
  });

  it('keeps panel_access off for a role without it', () => {
    const noPanel = buildRolePermissionContext(
      'role-1',
      { ...explicit, panelAccess: false },
      TRAINEE_KEYS,
    );
    expect(noPanel.panelAccess).toBe(false);
    expect(noPanel.combatView).toBe(false);
  });

  it('lets an API token narrow the set further but never widen it', () => {
    const context = buildRolePermissionContext('role-1', explicit, TRAINEE_KEYS);
    const narrowed = narrowToTokenScopes(context, ['player:view', 'server:stop', 'whitelist:edit']);
    expect([...narrowed.permissions]).toEqual(['player:view']);
  });
});
