import { describe, expect, it } from 'vitest';
import type { PermissionView, RoleView } from '@/lib/data/roles';
import { EMPTY_ROLE_FORM, formFromRole, groupByArea, requestFromForm } from './helpers';

const ROLE: RoleView = {
  id: 7,
  name: 'Модератор+',
  kind: 'staff',
  rank: 25,
  permissions: ['bans:read', 'bans:write'],
  admins_cfg_group: 'Mod',
  game_permissions: ['kick', 'ban'],
  builtin: false,
  created_by_player_id: null,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};

const form = (extra: Partial<typeof EMPTY_ROLE_FORM>) => ({
  ...EMPTY_ROLE_FORM,
  name: 'R',
  ...extra,
});

describe('requestFromForm', () => {
  it('builds a staff role body with real permission codes', () => {
    const result = requestFromForm(
      form({
        rank: '25',
        permissions: new Set(['bans:read', 'not:a_code']),
        adminsCfgGroup: ' Mod ',
        gamePermissions: 'kick, ban  reserve',
      }),
    );
    expect(result).toEqual({
      ok: true,
      body: {
        name: 'R',
        kind: 'staff',
        rank: 25,
        permissions: ['bans:read'],
        admins_cfg_group: 'Mod',
        game_permissions: ['kick', 'ban', 'reserve'],
      },
    });
  });

  it('sends a special role with no rank and no panel permissions', () => {
    const result = requestFromForm(
      form({ kind: 'special', rank: '5', permissions: new Set(['bans:read']) }),
    );
    expect(result).toMatchObject({
      ok: true,
      body: { kind: 'special', rank: null, permissions: [], admins_cfg_group: null },
    });
  });

  it('refuses what the backend would refuse', () => {
    for (const bad of [
      form({ name: '  ' }),
      form({ name: 'x'.repeat(65), rank: '5' }),
      form({ rank: '' }),
      form({ rank: '51' }),
      form({ rank: '2.5' }),
      form({ rank: '5', adminsCfgGroup: 'a b' }),
      form({ rank: '5', gamePermissions: 'Kick' }),
      form({ rank: '5', gamePermissions: Array.from({ length: 33 }, () => 'a').join(' ') }),
    ]) {
      expect(requestFromForm(bad)).toMatchObject({ ok: false });
    }
  });
});

describe('role form helpers', () => {
  it('fills the edit form from the role', () => {
    const filled = formFromRole(ROLE);
    expect(filled).toMatchObject({
      rank: '25',
      adminsCfgGroup: 'Mod',
      gamePermissions: 'kick ban',
    });
    expect(filled.permissions.has('bans:write')).toBe(true);
  });

  it('groups the catalog by area and drops empty groups', () => {
    const entry = (permission: string, area: PermissionView['area']) =>
      ({ permission, area, dangerous: false, default_min_rank: 10 }) as PermissionView;
    const groups = groupByArea([
      entry('roles:manage', 'global'),
      entry('bans:read', 'server_or_global'),
      entry('servers:read', 'server'),
      entry('roles:read', 'global'),
    ]);
    expect(groups.map((g) => g.area)).toEqual(['server_or_global', 'server', 'global']);
    expect(groups[2]?.items.map((i) => i.permission)).toEqual(['roles:manage', 'roles:read']);
    expect(groupByArea([entry('a', 'server')]).map((g) => g.area)).toEqual(['server']);
  });
});
