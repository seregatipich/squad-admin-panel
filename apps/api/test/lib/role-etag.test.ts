import { describe, expect, it } from 'vitest';
import { type RoleEtagState, roleEtag } from '../../src/lib/role-etag.js';

const BASE: RoleEtagState = {
  name: 'Moderator',
  color: 'blue',
  description: null,
  flags: { panel_access: true, can_view_ips: false, combat_view: true },
  panelPermissions: ['trigger:edit', 'message_template:manage'],
  squadPermissions: ['kick', 'ban', 'chat'],
};

describe('roleEtag', () => {
  it('is a 22-character base64url tag', () => {
    expect(roleEtag(BASE)).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('ignores the order of flags and permission lists', () => {
    const reordered: RoleEtagState = {
      ...BASE,
      flags: { combat_view: true, can_view_ips: false, panel_access: true },
      panelPermissions: ['message_template:manage', 'trigger:edit'],
      squadPermissions: ['chat', 'ban', 'kick'],
    };
    expect(roleEtag(reordered)).toBe(roleEtag(BASE));
  });

  it.each<[string, Partial<RoleEtagState>]>([
    ['name', { name: 'Moderators' }],
    ['color', { color: 'red' }],
    ['description', { description: '' }],
    ['a flag value', { flags: { ...BASE.flags, can_view_ips: true } }],
    ['a new flag', { flags: { ...BASE.flags, can_manage_media: true } }],
    ['panel permissions', { panelPermissions: ['trigger:edit'] }],
    ['squad permissions', { squadPermissions: ['kick', 'ban'] }],
  ])('changes when %s changes', (_label, change) => {
    expect(roleEtag({ ...BASE, ...change })).not.toBe(roleEtag(BASE));
  });

  it('does not confuse a permission moved between the two lists', () => {
    expect(roleEtag({ ...BASE, panelPermissions: [], squadPermissions: ['kick'] })).not.toBe(
      roleEtag({ ...BASE, panelPermissions: ['kick'], squadPermissions: [] }),
    );
  });
});
