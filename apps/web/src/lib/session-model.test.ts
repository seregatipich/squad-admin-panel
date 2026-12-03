import type { MeView, MyPermissionsView } from '@squad/api-client';
import { PERMISSION_KEYS } from '@squad/shared-config/permissions';
import { describe, expect, it } from 'vitest';
import {
  canOnServer,
  LEGACY_PERMISSIONS,
  LEGACY_SQUAD_PERMISSIONS,
  type Me,
  toMe,
} from './session-model';

const SERVER_A = '0193f1a2-0000-7000-8000-00000000000a';
const SERVER_B = '0193f1a2-0000-7000-8000-00000000000b';

const ME: MeView = {
  kind: 'session',
  player: { id: 42, steam_id: '76561198000000042', eos_id: null, name: 'Moderator' },
  session: {
    id: '0193f1a2-0000-7000-8000-000000000001',
    login_at: '2026-12-03T06:00:00Z',
    dangerous_until: '2026-12-03T06:15:00Z',
  },
  service_account: null,
  discord: null,
};

const PERMS: MyPermissionsView = {
  permissions: [
    { permission: 'servers:read', servers: [SERVER_A] },
    { permission: 'moderation:command', servers: [SERVER_A] },
    { permission: 'bans:write', servers: null },
    { permission: 'players:read', servers: null },
    { permission: 'clans:manage', servers: null },
  ],
  reauth_required: ['roles:manage'],
  roles: [],
};

describe('toMe', () => {
  const me = toMe(ME, PERMS);

  it('keeps the old identity fields, with no avatar', () => {
    expect(me).toMatchObject({
      player_id: '42',
      steam_id64: '76561198000000042',
      canonical_name: 'Moderator',
      avatar_url: null,
      kind: 'session',
    });
  });

  it('derives old catalogue keys and keeps the new codes', () => {
    expect(me.permissions).toEqual(
      expect.arrayContaining([
        'server:view',
        'config:view',
        'server:message',
        'mod:kick',
        'mod:ban_perm',
        'mod:unban',
        'player:view',
        'servers:read',
        'bans:write',
      ]),
    );
    expect(me.permissions).not.toContain('server:restart');
    expect(me.permissions).not.toContain('servers:control');
  });

  it('shows dangerous permissions awaiting a re-login, but not as usable grants', () => {
    expect(me.permissions).toContain('role:edit');
    expect(me.reauth_required).toEqual(['roles:manage']);
    expect(me.grants?.map((grant) => grant.permission)).not.toContain('roles:manage');
  });

  it('keeps only role assignments in force', () => {
    const role = (id: number, active: boolean) => ({
      id,
      player_id: 42,
      steam_id: null,
      eos_id: null,
      player_name: null,
      role_id: 1,
      role_name: 'Модератор',
      role_kind: 'staff' as const,
      rank: null,
      server_id: null,
      expires_at: null,
      active,
      granted_by_player_id: null,
      granted_by_service_account_id: null,
      comment: null,
      created_at: '2026-12-01T00:00:00Z',
    });
    const withRoles = toMe(ME, { ...PERMS, roles: [role(1, true), role(2, false)] });
    expect(withRoles.roles?.map((r) => r.id)).toEqual([1]);
  });

  it('maps the role flags and synthetic game permissions', () => {
    expect(me.can_manage_clans).toBe(true);
    expect(me.can_manage_ban_sources).toBe(false);
    expect(me.can_manage_media).toBe(false);
    expect(me.combat_view).toBe(false);
    expect(me.squad_permissions.sort()).toEqual(['ban', 'chat', 'forceteamchange']);
  });

  it('falls back to the SteamID, then the id, for the display name', () => {
    const noName = toMe(
      { ...ME, player: { id: 5, steam_id: '7656', eos_id: null, name: null } },
      PERMS,
    );
    expect(noName.canonical_name).toBe('Steam 7656');
    const bare = toMe(
      { ...ME, player: { id: 5, steam_id: null, eos_id: null, name: null } },
      PERMS,
    );
    expect(bare.canonical_name).toBe('#5');
  });

  it('names a service account and drops permission codes this client does not know', () => {
    const service = toMe(
      {
        kind: 'service_account',
        player: null,
        session: null,
        service_account: { id: 'sa-1', name: 'discord-bot' },
        discord: null,
      },
      {
        permissions: [
          { permission: 'players:read', servers: null },
          { permission: 'future:thing' as never, servers: null },
        ],
        reauth_required: [],
        roles: [],
      },
    );
    expect(service.player_id).toBe('service:sa-1');
    expect(service.canonical_name).toBe('discord-bot');
    expect(service.permissions).not.toContain('future:thing');
  });

  it('gives the self-service player (no staff role) an empty permission list', () => {
    expect(toMe(ME, { permissions: [], reauth_required: [], roles: [] }).permissions).toEqual([]);
  });
});

describe('mapping tables', () => {
  it('only name old keys that exist in the old catalogue', () => {
    for (const key of Object.keys(LEGACY_PERMISSIONS)) {
      expect(PERMISSION_KEYS).toContain(key);
    }
  });

  it('cover every old key except the features the backend dropped', () => {
    const unmapped = PERMISSION_KEYS.filter((key) => !(key in LEGACY_PERMISSIONS)).sort();
    expect(unmapped).toEqual(['backup:restore', 'host:manage', 'message_template:manage']);
  });

  it('map the game permissions the screens check', () => {
    expect(Object.keys(LEGACY_SQUAD_PERMISSIONS).sort()).toEqual([
      'ban',
      'changemap',
      'chat',
      'forceteamchange',
      'manageserver',
    ]);
  });
});

describe('canOnServer', () => {
  const me: Pick<Me, 'grants'> = toMe(ME, PERMS);

  it('checks server-bound grants per server', () => {
    expect(canOnServer(me, 'servers:read', SERVER_A)).toBe(true);
    expect(canOnServer(me, 'servers:read', SERVER_B)).toBe(false);
  });

  it('lets a global grant cover every server', () => {
    expect(canOnServer(me, 'bans:write', SERVER_B)).toBe(true);
  });

  it('counts any grant without a server and nothing without a session', () => {
    expect(canOnServer(me, 'servers:read')).toBe(true);
    expect(canOnServer(me, 'roles:manage')).toBe(false);
    expect(canOnServer(null, 'servers:read')).toBe(false);
  });
});
