import { BridgeError } from '@squad/bridge-client';
import { players, roleSquadPermissions, roles, servers } from '@squad/db/schema';
import { BEGIN_MARKER, END_MARKER, PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ADMINS_FILE_READ_TIMEOUT_MS,
  UNMANAGED_ENTRIES_LIMIT,
} from '../../src/lib/effective-admins.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

/**
 * Issue #196: `GET /servers/:id/admins/effective` reports the `Group=` and `Admin=` entries of a
 * panel-hosted server's `Admins.cfg` that are outside the panel's managed segment, resolved to
 * panel players where possible and marked unmanaged. Real wiring (Fastify app, Postgres); the
 * file comes from the harness bridge, which records every access.
 */

const OWNER_STEAM = testSteamId(965001);
const UNKNOWN_STEAM = '76561198999000010';
const UNKNOWN_EOS = 'ffff0000ffff0000ffff0000ffff0001';

let h: IntegrationHarness;
let ownerCookie: string;
let seedCounter = 965100;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'AdminsCfgUnmanagedOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);
}, 60_000);

afterAll(async () => {
  await h.cleanup();
}, 60_000);

const adminsCfgPath = (serverId: string) =>
  `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Admins.cfg`;

async function seedServer(runtime: 'container' | 'external' = 'container'): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `AdminsUnmanaged ${id}`,
    slug: `admins-unmanaged-${id}`,
    runtime,
  });
  return id;
}

async function seedPlayer(roleId?: string) {
  const suffix = seedCounter++;
  const name = `AdminsUnmanagedPlayer${suffix}`;
  const steamId64 = testSteamId(suffix);
  const eosId = `0006${String(suffix).padStart(28, '0')}`;
  const [row] = await h.db
    .insert(players)
    .values({
      steamId64,
      eosId,
      canonicalName: name,
      canonicalNameNormalized: name.toLowerCase(),
      roleId,
    })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  return { id: row.id, name, steamId64: String(steamId64), eosId };
}

interface UnmanagedBody {
  file_observation: string;
  file_state: string | null;
  unmanaged_groups_total: number;
  unmanaged_admins_total: number;
  unmanaged_truncated: boolean;
  unmanaged_groups: Array<{ name: string; permissions: string[]; comment: string | null }>;
  unmanaged_admins: Array<{
    id: string;
    id_kind: string;
    steam_id64: string | null;
    eos_id: string | null;
    player_id: string | null;
    name: string | null;
    group: string;
    permissions: string[];
    comment: string | null;
  }>;
  admins: Array<{ player_id: string | null }>;
}

async function getAdmins(serverId: string): Promise<UnmanagedBody> {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v1/servers/${serverId}/admins/effective`,
    headers: { cookie: ownerCookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as UnmanagedBody;
}

describe('GET /api/v1/servers/:id/admins/effective: entries outside the managed segment (#196)', () => {
  it('lists Group= and Admin= entries outside the markers as unmanaged and leaves the segment out', async () => {
    const serverId = await seedServer();
    const panelRole = uuidv7();
    await h.db
      .insert(roles)
      .values({ id: panelRole, name: 'UnmanagedPanelRole', panelAccess: true });
    await h.db
      .insert(roleSquadPermissions)
      .values({ roleId: panelRole, squadPermissionKey: 'kick' });
    const holder = await seedPlayer(panelRole);
    const bySteam = await seedPlayer();
    const byEos = await seedPlayer();
    h.bridge.files.set(
      adminsCfgPath(serverId),
      Buffer.from(
        [
          'Group=HandMods:kick,ban // written by hand',
          `Admin=${bySteam.steamId64}:HandMods // by steam id`,
          `Admin=${byEos.eosId}:UnmanagedPanelRole`,
          `Admin=${UNKNOWN_STEAM}:HandMods`,
          `${BEGIN_MARKER} — не редактировать вручную`,
          'Group=UnmanagedPanelRole:kick',
          `Admin=${holder.eosId}:UnmanagedPanelRole`,
          END_MARKER,
          '',
        ].join('\r\n'),
        'utf-8',
      ),
    );

    const body = await getAdmins(serverId);

    expect(body.file_observation).toBe('container');
    expect(body.file_state).toBe('read');
    expect(body.unmanaged_groups).toEqual([
      { name: 'HandMods', permissions: ['kick', 'ban'], comment: 'written by hand' },
    ]);
    expect(body.unmanaged_admins).toEqual([
      {
        id: bySteam.steamId64,
        id_kind: 'steam',
        steam_id64: bySteam.steamId64,
        eos_id: bySteam.eosId,
        player_id: bySteam.id,
        name: bySteam.name,
        group: 'HandMods',
        permissions: ['kick', 'ban'],
        comment: 'by steam id',
      },
      {
        id: byEos.eosId,
        id_kind: 'eos',
        steam_id64: byEos.steamId64,
        eos_id: byEos.eosId,
        player_id: byEos.id,
        name: byEos.name,
        group: 'UnmanagedPanelRole',
        permissions: ['kick'],
        comment: null,
      },
      {
        id: UNKNOWN_STEAM,
        id_kind: 'steam',
        steam_id64: UNKNOWN_STEAM,
        eos_id: null,
        player_id: null,
        name: null,
        group: 'HandMods',
        permissions: ['kick', 'ban'],
        comment: null,
      },
    ]);
    expect(body.admins.map((admin) => admin.player_id)).toContain(holder.id);
  });

  it('keeps an admin of an unknown EOS id and a group nobody defines, with no permissions', async () => {
    const serverId = await seedServer();
    h.bridge.files.set(
      adminsCfgPath(serverId),
      Buffer.from(`Admin=${UNKNOWN_EOS.toUpperCase()}:Nowhere\n`, 'utf-8'),
    );

    const body = await getAdmins(serverId);

    expect(body.unmanaged_groups).toEqual([]);
    expect(body.unmanaged_admins).toEqual([
      expect.objectContaining({
        id: UNKNOWN_EOS,
        id_kind: 'eos',
        eos_id: UNKNOWN_EOS,
        steam_id64: null,
        player_id: null,
        group: 'Nowhere',
        permissions: [],
      }),
    ]);
  });

  it('reports a file the server does not have as missing and a failed read as unreadable', async () => {
    const missing = await seedServer();
    expect(await getAdmins(missing)).toMatchObject({
      file_state: 'missing',
      unmanaged_groups: [],
      unmanaged_admins: [],
    });

    const unreadable = await seedServer();
    const bridge = h.bridge as unknown as Record<string, (p: { path: string }) => Promise<unknown>>;
    const original = bridge.fileRead;
    bridge.fileRead = async () => {
      throw new BridgeError('internal', 'bridge unavailable');
    };
    try {
      expect(await getAdmins(unreadable)).toMatchObject({
        file_state: 'unreadable',
        unmanaged_groups: [],
        unmanaged_admins: [],
      });
    } finally {
      bridge.fileRead = original as never;
    }
  });

  it('lists the first entries of a huge file in file order and counts the rest', async () => {
    const serverId = await seedServer();
    const total = UNMANAGED_ENTRIES_LIMIT + 70_000;
    const groups = Array.from(
      { length: UNMANAGED_ENTRIES_LIMIT + 3 },
      (_, i) => `Group=G${i}:kick`,
    );
    const admins = Array.from(
      { length: total },
      (_, i) => `Admin=${76_561_198_800_000_000n + BigInt(i)}:G0`,
    );
    h.bridge.files.set(
      adminsCfgPath(serverId),
      Buffer.from([...groups, ...admins, ''].join('\n'), 'utf-8'),
    );

    const body = await getAdmins(serverId);

    expect(body.file_state).toBe('read');
    expect(body.unmanaged_truncated).toBe(true);
    expect(body.unmanaged_admins_total).toBe(total);
    expect(body.unmanaged_groups_total).toBe(UNMANAGED_ENTRIES_LIMIT + 3);
    expect(body.unmanaged_admins).toHaveLength(UNMANAGED_ENTRIES_LIMIT);
    expect(body.unmanaged_groups).toHaveLength(UNMANAGED_ENTRIES_LIMIT);
    expect(body.unmanaged_admins[0]?.id).toBe('76561198800000000');
    expect(body.unmanaged_admins[0]?.permissions).toEqual(['kick']);
  }, 60_000);

  it('reports nothing cut for a small file', async () => {
    const serverId = await seedServer();
    h.bridge.files.set(
      adminsCfgPath(serverId),
      Buffer.from(`Group=Small:kick\nAdmin=${UNKNOWN_STEAM}:Small\n`, 'utf-8'),
    );

    expect(await getAdmins(serverId)).toMatchObject({
      unmanaged_truncated: false,
      unmanaged_groups_total: 1,
      unmanaged_admins_total: 1,
    });
  });

  it('calls a read that does not come back in time unreadable instead of holding the response', async () => {
    const serverId = await seedServer();
    const bridge = h.bridge as unknown as Record<string, (p: { path: string }) => Promise<unknown>>;
    const original = bridge.fileRead;
    bridge.fileRead = () => new Promise(() => undefined);
    const startedAt = Date.now();
    try {
      expect(await getAdmins(serverId)).toMatchObject({
        file_state: 'unreadable',
        unmanaged_groups: [],
        unmanaged_admins: [],
        unmanaged_truncated: false,
      });
    } finally {
      bridge.fileRead = original as never;
    }
    expect(Date.now() - startedAt).toBeLessThan(ADMINS_FILE_READ_TIMEOUT_MS + 2_000);
  }, 15_000);

  it('does not read anything for an external server', async () => {
    const serverId = await seedServer('external');
    const bridge = h.bridge as unknown as Record<string, (p: { path: string }) => Promise<unknown>>;
    const original = bridge.fileRead;
    const read: string[] = [];
    bridge.fileRead = async (p) => {
      read.push(p.path);
      return original?.(p);
    };
    try {
      expect(await getAdmins(serverId)).toMatchObject({
        file_observation: 'none',
        file_state: null,
        unmanaged_groups: [],
        unmanaged_admins: [],
      });
    } finally {
      bridge.fileRead = original as never;
    }
    expect(read).toEqual([]);
  });
});
