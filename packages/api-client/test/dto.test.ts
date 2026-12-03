import { describe, expect, it } from 'vitest';
import {
  activeRoles,
  isMeView,
  isMyPermissionsView,
  isPermission,
  knownGrants,
  type MyPermissionsView,
  PERMISSIONS,
} from '../src/dto.js';

const PLAYER = { id: 7, steam_id: '76561198000000001', name: 'Owner' };
const SESSION = { login_at: '2026-12-03T06:00:00Z' };

describe('isPermission', () => {
  it('accepts every catalog code and refuses anything else', () => {
    for (const code of PERMISSIONS) expect(isPermission(code)).toBe(true);
    expect(isPermission('roles:teleport')).toBe(false);
    expect(isPermission(42)).toBe(false);
    expect(isPermission(null)).toBe(false);
  });
});

describe('isMeView', () => {
  it('accepts a session caller, a token caller without a player and a null session', () => {
    expect(isMeView({ kind: 'session', player: PLAYER, session: SESSION })).toBe(true);
    expect(isMeView({ kind: 'service_account', player: null, session: null })).toBe(true);
    expect(
      isMeView({
        kind: 'player_token',
        player: { ...PLAYER, steam_id: null, name: null },
        session: null,
      }),
    ).toBe(true);
  });

  it('refuses a body whose fields the shell dereferences are wrong', () => {
    expect(isMeView(null)).toBe(false);
    expect(isMeView([])).toBe(false);
    expect(isMeView({ kind: 'admin', player: null, session: null })).toBe(false);
    expect(
      isMeView({ kind: 'session', player: { id: '7', steam_id: null, name: null }, session: null }),
    ).toBe(false);
    expect(
      isMeView({ kind: 'session', player: { id: 7, steam_id: 1, name: null }, session: null }),
    ).toBe(false);
    expect(isMeView({ kind: 'session', player: null, session: { login_at: 5 } })).toBe(false);
    expect(isMeView({ kind: 'session', player: null, session: 'x' })).toBe(false);
  });
});

const ROLE = (active: boolean) => ({ active }) as MyPermissionsView['roles'][number];

describe('isMyPermissionsView', () => {
  const valid = {
    permissions: [
      { permission: 'roles:read', servers: null },
      { permission: 'servers:read', servers: ['a', 'b'] },
    ],
    reauth_required: ['roles:manage'],
    roles: [],
  };

  it('accepts a well-formed body, including permission codes it does not know', () => {
    expect(isMyPermissionsView(valid)).toBe(true);
    expect(
      isMyPermissionsView({
        ...valid,
        permissions: [{ permission: 'future:thing', servers: null }],
      }),
    ).toBe(true);
  });

  it('refuses malformed grants and lists', () => {
    expect(isMyPermissionsView(null)).toBe(false);
    expect(isMyPermissionsView({ ...valid, permissions: 'x' })).toBe(false);
    expect(isMyPermissionsView({ ...valid, permissions: [{ permission: 1, servers: null }] })).toBe(
      false,
    );
    expect(
      isMyPermissionsView({ ...valid, permissions: [{ permission: 'roles:read', servers: 'a' }] }),
    ).toBe(false);
    expect(
      isMyPermissionsView({ ...valid, permissions: [{ permission: 'roles:read', servers: [1] }] }),
    ).toBe(false);
    expect(isMyPermissionsView({ ...valid, permissions: [null] })).toBe(false);
    expect(isMyPermissionsView({ ...valid, reauth_required: 'x' })).toBe(false);
    expect(isMyPermissionsView({ ...valid, reauth_required: [1] })).toBe(false);
    expect(isMyPermissionsView({ ...valid, roles: null })).toBe(false);
  });
});

describe('knownGrants and activeRoles', () => {
  it('drops grants of codes this client does not know', () => {
    const view = {
      permissions: [
        { permission: 'roles:read', servers: null },
        { permission: 'future:thing', servers: null },
      ],
      reauth_required: [],
      roles: [],
    } as unknown as MyPermissionsView;
    expect(knownGrants(view)).toEqual([{ permission: 'roles:read', servers: null }]);
  });

  it('keeps only the role assignments in force', () => {
    const view = {
      permissions: [],
      reauth_required: [],
      roles: [ROLE(true), ROLE(false)],
    } as MyPermissionsView;
    expect(activeRoles(view)).toEqual([ROLE(true)]);
  });
});
