import {
  events,
  moderationActions,
  playerApiTokens,
  players,
  roleSquadPermissions,
  roles,
  servers,
} from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { type BansCfgChangedPayload, validatePayload } from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mintApiToken } from '../../src/lib/api-tokens.js';
import { invalidateAllPermissionCaches, invalidatePermissionCache } from '../../src/lib/rbac.js';
import { createSession } from '../../src/lib/sessions.js';
import { UNMANAGED_FILE_BANS_LIMIT } from '../../src/lib/unmanaged-file-bans.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  assertAuditRow,
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

vi.mock('../../src/lib/rcon-worker-command.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/rcon-worker-command.js')>()),
  sendRconCommandViaWorker: vi.fn(),
}));

import { sendRconCommandViaWorker } from '../../src/lib/rcon-worker-command.js';

/**
 * Issue #196, file-based observation of lines nobody explains, through the real wiring (Fastify
 * app, Postgres, Redis): a `Banned:` line in the `Bans.cfg` of a panel-hosted server that no ledger
 * row explains shows in the effective-bans view as `unmanaged` within one observer interval,
 * removing it sets `gone_at`, and `POST /bans/adopt` turns it into a ledger row with the line's
 * expiry. The `bans_cfg.changed` events are seeded in the exact shape `config-sync` writes (checked
 * against the shared payload schema; the worker side is covered by
 * `apps/workers/test/config-sync/bans-cfg-observer.integration.test.ts`).
 */

const OWNER_STEAM = testSteamId(964001);
const MODERATOR_STEAM = testSteamId(964002);
const KICKER_STEAM = testSteamId(964003);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const unix = (date: Date) => Math.floor(date.getTime() / 1000);

let h: IntegrationHarness;
let ownerCookie: string;
let moderatorId: string;
let moderatorCookie: string;
let kickerCookie: string;
let seedCounter = 964100;

async function seedRoleHolder(opts: {
  steamId64: bigint;
  name: string;
  squadPermissions: string[];
  eosId: string;
}): Promise<{ id: string; cookie: string }> {
  const roleId = uuidv7();
  await h.db.insert(roles).values({ id: roleId, name: `${opts.name}Role`, panelAccess: true });
  await h.db
    .insert(roleSquadPermissions)
    .values(opts.squadPermissions.map((squadPermissionKey) => ({ roleId, squadPermissionKey })));
  const [player] = await h.db
    .insert(players)
    .values({
      steamId64: opts.steamId64,
      eosId: opts.eosId,
      canonicalName: opts.name,
      canonicalNameNormalized: opts.name.toLowerCase(),
      roleId,
    })
    .returning({ id: players.id });
  if (!player) throw new Error('role holder seed failed');
  invalidatePermissionCache(player.id);
  const { token } = await createSession(h.db, h.redis, {
    playerId: player.id,
    ip: null,
    userAgent: 'bans-cfg-unmanaged',
    ttlMs: 21_600_000,
  });
  return { id: player.id, cookie: `__Host-sid=${token}` };
}

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'BansCfgUnmanagedOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);
  const moderator = await seedRoleHolder({
    steamId64: MODERATOR_STEAM,
    name: 'UnmanagedModerator',
    squadPermissions: ['kick', 'ban'],
    eosId: '0004e10186d9414e8e15c66eb3dbf7e5',
  });
  moderatorId = moderator.id;
  moderatorCookie = moderator.cookie;
  kickerCookie = (
    await seedRoleHolder({
      steamId64: KICKER_STEAM,
      name: 'UnmanagedKicker',
      squadPermissions: ['kick'],
      eosId: '0004e10186d9414e8e15c66eb3dbf7e6',
    })
  ).cookie;
}, 60_000);

beforeEach(() => {
  vi.mocked(sendRconCommandViaWorker).mockReset();
});

afterEach(() => {
  invalidateAllPermissionCaches();
});

afterAll(async () => {
  invalidateAllPermissionCaches();
  await h.cleanup();
}, 60_000);

async function seedServer(runtime: 'container' | 'external' = 'container'): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Unmanaged ${id}`,
    slug: `unmanaged-${id}`,
    runtime,
  });
  return id;
}

async function seedPlayer() {
  const suffix = seedCounter++;
  const name = `UnmanagedPlayer${suffix}`;
  const steamId64 = testSteamId(suffix);
  const eosId = `0005${String(suffix).padStart(28, '0')}`;
  const [row] = await h.db
    .insert(players)
    .values({ steamId64, eosId, canonicalName: name, canonicalNameNormalized: name.toLowerCase() })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  return { id: row.id, name, steamId64, eosId };
}

async function seedLedgerBan(opts: {
  playerId: string;
  serverId: string;
  createdAt: Date;
  revertedAt?: Date;
  context?: Record<string, unknown>;
}): Promise<string> {
  const [row] = await h.db
    .insert(moderationActions)
    .values({
      playerId: opts.playerId,
      serverId: opts.serverId,
      actionType: 'ban',
      authorPlayerId: moderatorId,
      reason: 'unmanaged test',
      context: opts.context ?? { ban_length: '0' },
      createdAt: opts.createdAt,
      revertedAt: opts.revertedAt ?? null,
    })
    .returning({ id: moderationActions.id });
  if (!row) throw new Error('ban seed failed');
  return row.id;
}

type Line = BansCfgChangedPayload['added'][number];

async function seedFileChange(
  serverId: string,
  occurredAt: Date,
  change: { baseline?: boolean; added?: Line[]; removed?: Line[]; total?: number },
): Promise<void> {
  const payload: BansCfgChangedPayload = {
    baseline: change.baseline ?? false,
    added: change.added ?? [],
    removed: change.removed ?? [],
    lines_total: change.total ?? 0,
  };
  expect(validatePayload('bans_cfg.changed', payload).ok).toBe(true);
  await h.db.insert(events).values({
    eventId: uuidv7(),
    serverId,
    occurredAt,
    kind: 'bans_cfg.changed',
    version: 1,
    actorKind: 'system',
    actorId: 'config-sync',
    payload,
  });
}

async function seedLogObservation(
  serverId: string,
  target: { eosId: string; steamId64: bigint; name: string },
  expiresAt: Date | null,
  occurredAt: Date,
): Promise<string> {
  const eventId = uuidv7();
  await h.db.insert(events).values({
    eventId,
    serverId,
    occurredAt,
    kind: 'ban.observed',
    version: 1,
    payload: {
      steam_id64: String(target.steamId64),
      eos_id: target.eosId,
      name: target.name,
      admin_label: 'IngameAdmin',
      source: 'ingame',
      interval: '1d',
      expires_at: expiresAt?.toISOString() ?? null,
    },
  });
  return eventId;
}

interface BanBody {
  state: string;
  provenance: string;
  enforced_via: string | null;
  moderation_action_id: string | null;
  observation_event_id: string | null;
  file_line: { id: string; expiry_unix: number } | null;
  player_id: string | null;
  name: string;
  steam_id64: string | null;
  eos_id: string | null;
  issued_at: string;
  expires_at: string | null;
  line_in_file: boolean | null;
  gone_at: string | null;
}

interface EffectiveBansBody {
  bans: BanBody[];
  unmanaged_file_total: number;
  unmanaged_file_truncated: boolean;
}

async function getEffectiveBans(serverId: string): Promise<EffectiveBansBody> {
  const res = await h.app.inject({
    method: 'GET',
    url: `/api/v1/servers/${serverId}/bans/effective`,
    headers: { cookie: ownerCookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json() as EffectiveBansBody;
}

async function getBans(serverId: string): Promise<BanBody[]> {
  return (await getEffectiveBans(serverId)).bans;
}

function adoptFileLine(
  serverId: string,
  fileLine: { id: string; expiry_unix: number },
  cookie = moderatorCookie,
) {
  return h.app.inject({
    method: 'POST',
    url: `/api/v1/servers/${serverId}/bans/adopt`,
    headers: { cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ file_line: fileLine, reason: 'adopted from the file' }),
  });
}

const bansCfgPath = (serverId: string) => `${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`;

describe('effective bans: a Bans.cfg line nobody explains is unmanaged (#196)', () => {
  it('lists a hand-written line with the player it belongs to and the line expiry', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const seenAt = new Date(Date.now() - 5 * 60_000);
    const expiry = new Date(Date.now() + DAY);
    await seedFileChange(serverId, new Date(seenAt.getTime() - HOUR), {
      baseline: true,
      total: 0,
    });
    await seedFileChange(serverId, seenAt, {
      added: [{ id: target.eosId, expiry_unix: unix(expiry) }],
      total: 1,
    });

    const bans = await getBans(serverId);

    expect(bans).toHaveLength(1);
    expect(bans[0]).toMatchObject({
      state: 'unmanaged',
      provenance: 'unmanaged',
      enforced_via: null,
      moderation_action_id: null,
      observation_event_id: null,
      file_line: { id: target.eosId, expiry_unix: unix(expiry) },
      player_id: target.id,
      name: target.name,
      steam_id64: String(target.steamId64),
      eos_id: target.eosId,
      issued_at: seenAt.toISOString(),
      expires_at: new Date(unix(expiry) * 1000).toISOString(),
      line_in_file: true,
      gone_at: null,
    });
  });

  it('names a line of an id the panel never saw by the id and reads expiry 0 as permanent', async () => {
    const serverId = await seedServer();
    const unknownSteam = '76561198999000001';
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [{ id: unknownSteam, expiry_unix: 0 }],
      total: 1,
    });

    const [ban] = await getBans(serverId);

    expect(ban).toMatchObject({
      state: 'unmanaged',
      player_id: null,
      name: unknownSteam,
      steam_id64: unknownSteam,
      eos_id: null,
      expires_at: null,
    });
  });

  it('keeps the entry after the line is removed and sets gone_at to the first read that missed it', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const line = { id: target.eosId, expiry_unix: 0 };
    const goneAt = new Date(Date.now() - 2 * 60_000);
    await seedFileChange(serverId, new Date(Date.now() - 3 * HOUR), {
      baseline: true,
      added: [line],
      total: 1,
    });
    await seedFileChange(serverId, goneAt, { removed: [line], total: 0 });

    const bans = await getBans(serverId);

    expect(bans).toHaveLength(1);
    expect(bans[0]).toMatchObject({
      state: 'unmanaged',
      file_line: line,
      line_in_file: false,
      gone_at: goneAt.toISOString(),
    });
  });

  it('stops listing a removed line a week after it vanished', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const line = { id: target.eosId, expiry_unix: 0 };
    await seedFileChange(serverId, new Date(Date.now() - 20 * DAY), {
      baseline: true,
      added: [line],
      total: 1,
    });
    await seedFileChange(serverId, new Date(Date.now() - 8 * DAY), { removed: [line], total: 0 });

    expect(await getBans(serverId)).toEqual([]);
  });

  it('shows no gone_at again when the line comes back', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const line = { id: target.eosId, expiry_unix: 0 };
    await seedFileChange(serverId, new Date(Date.now() - 3 * HOUR), {
      baseline: true,
      added: [line],
      total: 1,
    });
    await seedFileChange(serverId, new Date(Date.now() - 2 * HOUR), { removed: [line], total: 0 });
    await seedFileChange(serverId, new Date(Date.now() - HOUR), { added: [line], total: 1 });

    const bans = await getBans(serverId);

    expect(bans).toHaveLength(1);
    expect(bans[0]).toMatchObject({ line_in_file: true, gone_at: null });
  });

  it('does not list a line a ledger ban in force explains, under either of the player ids', async () => {
    const serverId = await seedServer();
    const byEos = await seedPlayer();
    const bySteam = await seedPlayer();
    await seedLedgerBan({ playerId: byEos.id, serverId, createdAt: new Date(Date.now() - HOUR) });
    await seedLedgerBan({ playerId: bySteam.id, serverId, createdAt: new Date(Date.now() - HOUR) });
    await seedFileChange(serverId, new Date(Date.now() - 30 * 60_000), {
      baseline: true,
      added: [
        { id: byEos.eosId, expiry_unix: 0 },
        { id: String(bySteam.steamId64), expiry_unix: 0 },
      ],
      total: 2,
    });

    const bans = await getBans(serverId);

    expect(bans.map((ban) => ban.provenance)).toEqual(['panel', 'panel']);
    expect(bans.every((ban) => ban.state !== 'unmanaged')).toBe(true);
  });

  it('does not list the line a panel unban removed, and does not list one an unban could not remove', async () => {
    const serverId = await seedServer();
    const removed = await seedPlayer();
    const stuck = await seedPlayer();
    const bannedAt = new Date(Date.now() - 3 * HOUR);
    const unbannedAt = new Date(Date.now() - HOUR);
    for (const target of [removed, stuck]) {
      await seedLedgerBan({
        playerId: target.id,
        serverId,
        createdAt: bannedAt,
        revertedAt: unbannedAt,
      });
    }
    const removedLine = { id: removed.eosId, expiry_unix: 0 };
    const stuckLine = { id: stuck.eosId, expiry_unix: 0 };
    await seedFileChange(serverId, new Date(bannedAt.getTime() + 60_000), {
      baseline: true,
      added: [removedLine, stuckLine],
      total: 2,
    });
    await seedFileChange(serverId, new Date(unbannedAt.getTime() + 30_000), {
      removed: [removedLine],
      total: 1,
    });

    expect(await getBans(serverId)).toEqual([]);
  });

  it('lists a line written after the panel unbanned the player', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    await seedLedgerBan({
      playerId: target.id,
      serverId,
      createdAt: new Date(Date.now() - 5 * HOUR),
      revertedAt: new Date(Date.now() - 4 * HOUR),
    });
    await seedFileChange(serverId, new Date(Date.now() - 2 * HOUR), { baseline: true, total: 0 });
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });

    const bans = await getBans(serverId);

    expect(bans.map((ban) => ban.state)).toEqual(['unmanaged']);
  });

  it('lists a line written after an earlier ledger ban of the player expired', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    await seedLedgerBan({
      playerId: target.id,
      serverId,
      createdAt: new Date(Date.now() - 5 * DAY),
      context: { ban_length: '1d' },
    });
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });

    const bans = await getBans(serverId);

    expect(bans.map((ban) => ban.state)).toEqual(['unmanaged']);
  });

  it('explains a line by the ledger ban only when it does not outlast the ban', async () => {
    const serverId = await seedServer();
    const sameExpiry = await seedPlayer();
    const shorter = await seedPlayer();
    const hiddenPermanent = await seedPlayer();
    const hiddenLonger = await seedPlayer();
    const bannedAt = new Date(Date.now() - 25 * HOUR);
    const banExpiry = new Date(bannedAt.getTime() + 2 * DAY);
    const ledgerContext = { ban_length: '2d', expires_at: banExpiry.toISOString() };
    for (const target of [sameExpiry, shorter, hiddenPermanent, hiddenLonger]) {
      await seedLedgerBan({
        playerId: target.id,
        serverId,
        createdAt: bannedAt,
        context: ledgerContext,
      });
    }
    await seedFileChange(serverId, new Date(Date.now() - 24 * HOUR), {
      baseline: true,
      added: [
        { id: sameExpiry.eosId, expiry_unix: unix(banExpiry) + 2 },
        { id: shorter.eosId, expiry_unix: unix(banExpiry) - DAY / 1000 },
        { id: hiddenPermanent.eosId, expiry_unix: 0 },
        { id: hiddenLonger.eosId, expiry_unix: unix(banExpiry) + 3600 },
      ],
      total: 4,
    });

    const bans = await getBans(serverId);

    expect(
      bans
        .filter((ban) => ban.provenance === 'unmanaged')
        .map((ban) => ban.player_id)
        .sort(),
    ).toEqual([hiddenPermanent.id, hiddenLonger.id].sort());
    expect(bans.filter((ban) => ban.provenance === 'panel')).toHaveLength(4);
  });

  it('keeps listing a permanent hand-written line after the shorter ledger ban of the player expired', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const bannedAt = new Date(Date.now() - 26 * HOUR);
    await seedLedgerBan({
      playerId: target.id,
      serverId,
      createdAt: bannedAt,
      context: { ban_length: '1d', expires_at: new Date(bannedAt.getTime() + DAY).toISOString() },
    });
    await seedFileChange(serverId, new Date(Date.now() - 12 * HOUR), {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });

    const bans = await getBans(serverId);

    expect(bans).toHaveLength(1);
    expect(bans[0]).toMatchObject({
      state: 'unmanaged',
      file_line: { id: target.eosId, expiry_unix: 0 },
      expires_at: null,
    });
  });

  it('treats a line whose expiry no date can hold as permanent instead of failing the view', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const ordinary = await seedPlayer();
    const huge = Number.MAX_SAFE_INTEGER;
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [
        { id: target.eosId, expiry_unix: huge },
        { id: ordinary.eosId, expiry_unix: unix(new Date(Date.now() + DAY)) },
      ],
      total: 2,
    });

    const bans = await getBans(serverId);

    expect(bans).toHaveLength(2);
    expect(bans.find((ban) => ban.player_id === target.id)).toMatchObject({
      state: 'unmanaged',
      file_line: { id: target.eosId, expiry_unix: huge },
      expires_at: null,
    });
    expect(bans.find((ban) => ban.player_id === ordinary.id)?.expires_at).not.toBeNull();
  });

  it('answers a file of more lines than one query can bind, listing the newest and saying it is cut', async () => {
    const serverId = await seedServer();
    const total = 66_000;
    const firstId = 76_561_198_700_000_000n;
    const lines = Array.from({ length: total }, (_, index) => ({
      id: String(firstId + BigInt(index)),
      expiry_unix: 0,
    }));
    await seedFileChange(serverId, new Date(Date.now() - 2 * HOUR), {
      baseline: true,
      total: 0,
    });
    await seedFileChange(serverId, new Date(Date.now() - HOUR), { added: lines, total });
    const newest = await seedPlayer();
    await seedFileChange(serverId, new Date(Date.now() - 60_000), {
      added: [{ id: newest.eosId, expiry_unix: 0 }],
      total: total + 1,
    });

    const body = await getEffectiveBans(serverId);

    expect(body.unmanaged_file_total).toBe(total + 1);
    expect(body.unmanaged_file_truncated).toBe(true);
    expect(body.bans).toHaveLength(UNMANAGED_FILE_BANS_LIMIT);
    expect(body.bans[0]?.player_id).toBe(newest.id);
  }, 60_000);

  it('reports nothing cut for a short file', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });

    const body = await getEffectiveBans(serverId);

    expect(body).toMatchObject({ unmanaged_file_total: 1, unmanaged_file_truncated: false });
  });

  it('does not list a line that has expired or one that expired before it was removed', async () => {
    const serverId = await seedServer();
    const expired = await seedPlayer();
    const expiredThenGone = await seedPlayer();
    const expiredLine = { id: expired.eosId, expiry_unix: unix(new Date(Date.now() - HOUR)) };
    const goneLine = {
      id: expiredThenGone.eosId,
      expiry_unix: unix(new Date(Date.now() - 3 * HOUR)),
    };
    await seedFileChange(serverId, new Date(Date.now() - 6 * HOUR), {
      baseline: true,
      added: [expiredLine, goneLine],
      total: 2,
    });
    await seedFileChange(serverId, new Date(Date.now() - 2 * HOUR), {
      removed: [goneLine],
      total: 1,
    });

    expect(await getBans(serverId)).toEqual([]);
  });

  it('shows a logged in-game ban once, with the line state of its file', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const expiresAt = new Date(Date.now() + DAY);
    const eventId = await seedLogObservation(
      serverId,
      target,
      expiresAt,
      new Date(Date.now() - 30 * 60_000),
    );
    const line = { id: target.eosId, expiry_unix: unix(expiresAt) };
    await seedFileChange(serverId, new Date(Date.now() - 20 * 60_000), {
      baseline: true,
      added: [line],
      total: 1,
    });
    const goneAt = new Date(Date.now() - 60_000);
    await seedFileChange(serverId, goneAt, { removed: [line], total: 0 });

    const bans = await getBans(serverId);

    expect(bans).toHaveLength(1);
    expect(bans[0]).toMatchObject({
      state: 'unmanaged',
      observation_event_id: eventId,
      file_line: null,
      line_in_file: false,
      gone_at: goneAt.toISOString(),
    });
  });

  it('lists nothing for an external server, whose file the panel does not read', async () => {
    const serverId = await seedServer('external');
    const target = await seedPlayer();
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });

    expect(await getBans(serverId)).toEqual([]);
  });

  it('lists nothing before the first read of the file', async () => {
    const serverId = await seedServer();

    expect(await getBans(serverId)).toEqual([]);
  });
});

describe('POST /api/v1/servers/:id/bans/adopt from a file line (#196)', () => {
  async function seedUnmanagedLine(expiry: Date | null) {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const line = { id: target.eosId, expiry_unix: expiry ? unix(expiry) : 0 };
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [line],
      total: 1,
    });
    return { serverId, target, line };
  }

  it('writes one ledger row with the expiry of the line, an audit row and no RCON command or file access', async () => {
    const { serverId, target, line } = await seedUnmanagedLine(new Date(Date.now() + 5 * HOUR));
    const bridgeAccess: string[] = [];
    const bridge = h.bridge as unknown as Record<string, (p: { path: string }) => Promise<unknown>>;
    const originals = { read: bridge.fileRead, write: bridge.fileAtomicWrite };
    bridge.fileRead = async (p) => {
      bridgeAccess.push(p.path);
      return originals.read?.(p);
    };
    bridge.fileAtomicWrite = async (p) => {
      bridgeAccess.push(p.path);
      return originals.write?.(p);
    };

    let response: Awaited<ReturnType<typeof adoptFileLine>>;
    try {
      response = await adoptFileLine(serverId, line);
    } finally {
      bridge.fileRead = originals.read as never;
      bridge.fileAtomicWrite = originals.write as never;
    }

    expect(response.statusCode).toBe(201);
    const body = response.json() as { moderation_action_id: string; player_id: string };
    expect(body.player_id).toBe(target.id);
    expect(vi.mocked(sendRconCommandViaWorker)).not.toHaveBeenCalled();
    expect(bridgeAccess).toEqual([]);

    const [row] = await h.db
      .select()
      .from(moderationActions)
      .where(eq(moderationActions.id, body.moderation_action_id));
    expect(row).toMatchObject({
      playerId: target.id,
      serverId,
      actionType: 'ban',
      authorPlayerId: moderatorId,
      reason: 'adopted from the file',
      revertedAt: null,
    });
    expect(row?.context).toMatchObject({
      expires_at: new Date(line.expiry_unix * 1000).toISOString(),
      enforced_via: 'bans_cfg',
      source: 'adopted',
      target: target.eosId,
      adopted_from: { admin_label: null, source: 'bans_cfg', interval: null },
    });
    await assertAuditRow(h, {
      action: 'moderation.adopt_ban',
      resource: 'player',
      targetId: target.id,
      statusCode: 201,
    });

    const after = await getBans(serverId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      provenance: 'panel',
      moderation_action_id: body.moderation_action_id,
      enforced_via: 'bans_cfg',
      state: 'enforced',
      line_in_file: true,
      expires_at: new Date(line.expiry_unix * 1000).toISOString(),
    });
    const card = await h.app.inject({
      method: 'GET',
      url: `/api/v1/players/${target.id}/moderation-actions?active_bans=true`,
      headers: { cookie: ownerCookie },
    });
    expect(
      (card.json() as { actions: Array<{ id: string }> }).actions.map((action) => action.id),
    ).toContain(body.moderation_action_id);
  });

  it('adopts a permanent line as permanent', async () => {
    const { serverId, line } = await seedUnmanagedLine(null);

    const response = await adoptFileLine(serverId, line);

    expect(response.statusCode).toBe(201);
    const { moderation_action_id: id } = response.json() as { moderation_action_id: string };
    const [row] = await h.db.select().from(moderationActions).where(eq(moderationActions.id, id));
    expect(row?.context).toMatchObject({ ban_length: '0', expires_at: null });
  });

  it('adopts by the SteamID64 of a line written under it', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const line = { id: String(target.steamId64), expiry_unix: 0 };
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [line],
      total: 1,
    });

    const response = await adoptFileLine(serverId, line);

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ player_id: target.id });
  });

  it('creates one row when the same line is adopted twice at once', async () => {
    const { serverId, target, line } = await seedUnmanagedLine(null);

    const results = await Promise.all([
      adoptFileLine(serverId, line),
      adoptFileLine(serverId, line),
    ]);

    const [created, refused] = results.map((result) => result.statusCode).sort();
    expect(created).toBe(201);
    // The loser is refused as 409 when it passes the lock after the winner committed and as 404
    // when its first lookup already finds the line explained by the winner's ledger row.
    expect([404, 409]).toContain(refused);
    const rows = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(rows).toHaveLength(1);
  });

  it('answers 404 for a line that is not unmanaged: adopted already, removed, expired or never seen', async () => {
    const adopted = await seedUnmanagedLine(null);
    expect((await adoptFileLine(adopted.serverId, adopted.line)).statusCode).toBe(201);
    expect(await adoptFileLine(adopted.serverId, adopted.line)).toMatchObject({ statusCode: 404 });

    const removed = await seedUnmanagedLine(null);
    await seedFileChange(removed.serverId, new Date(Date.now() - 60_000), {
      removed: [removed.line],
      total: 0,
    });
    expect((await adoptFileLine(removed.serverId, removed.line)).json()).toEqual({
      error: 'unmanaged_ban_not_found',
    });

    const never = await seedUnmanagedLine(null);
    expect(
      (await adoptFileLine(never.serverId, { ...never.line, expiry_unix: 123 })).json(),
    ).toEqual({ error: 'unmanaged_ban_not_found' });

    expect((await adoptFileLine(uuidv7(), never.line)).json()).toEqual({
      error: 'server_not_found',
    });
  });

  it('refuses a line of an id that no player row has, creating no player', async () => {
    const serverId = await seedServer();
    const line = { id: '76561198999000002', expiry_unix: 0 };
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [line],
      total: 1,
    });

    const response = await adoptFileLine(serverId, line);

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'player_unknown' });
  });

  it('needs the permanent-ban and the ban permissions', async () => {
    const { serverId, line } = await seedUnmanagedLine(null);

    expect((await adoptFileLine(serverId, line, kickerCookie)).statusCode).toBe(403);
    expect(await getBans(serverId)).toHaveLength(1);
  });

  it('adopts a line whose expiry no date can hold as a permanent ban', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const line = { id: target.eosId, expiry_unix: Number.MAX_SAFE_INTEGER };
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [line],
      total: 1,
    });

    const response = await adoptFileLine(serverId, line);

    expect(response.statusCode).toBe(201);
    const { moderation_action_id: id } = response.json() as { moderation_action_id: string };
    const [row] = await h.db.select().from(moderationActions).where(eq(moderationActions.id, id));
    expect(row?.context).toMatchObject({ ban_length: '0', expires_at: null });
  });

  it('adopts a line beyond the cap of the listed ones', async () => {
    const serverId = await seedServer();
    const total = UNMANAGED_FILE_BANS_LIMIT + 5;
    const oldest = await seedPlayer();
    const oldLine = { id: oldest.eosId, expiry_unix: 0 };
    await seedFileChange(serverId, new Date(Date.now() - 3 * HOUR), {
      baseline: true,
      added: [oldLine],
      total: 1,
    });
    const filler = Array.from({ length: total }, (_, index) => ({
      id: String(76_561_198_600_000_000n + BigInt(index)),
      expiry_unix: 0,
    }));
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      added: filler,
      total: total + 1,
    });
    expect((await getBans(serverId)).some((ban) => ban.player_id === oldest.id)).toBe(false);

    expect((await adoptFileLine(serverId, oldLine)).statusCode).toBe(201);
  }, 60_000);

  it('creates one row when two different lines of one player are adopted at once', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const byEos = { id: target.eosId, expiry_unix: 0 };
    const bySteam = { id: String(target.steamId64), expiry_unix: unix(new Date(Date.now() + DAY)) };
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [byEos, bySteam],
      total: 2,
    });

    const results = await Promise.all([
      adoptFileLine(serverId, byEos),
      adoptFileLine(serverId, bySteam),
    ]);

    const [created, refused] = results.map((result) => result.statusCode).sort();
    expect(created).toBe(201);
    // The loser is refused as 409 when it passes the lock after the winner committed and as 404
    // when its first lookup already finds the line explained by the winner's ledger row.
    expect([404, 409]).toContain(refused);
    const rows = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(rows).toHaveLength(1);
  });

  it('creates one row when a logged ban and a file line of one player are adopted at once', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const eventId = await seedLogObservation(
      serverId,
      { eosId: target.eosId, steamId64: 76_561_198_999_111_111n, name: target.name },
      null,
      new Date(Date.now() - HOUR),
    );
    const otherSteam = { id: String(target.steamId64), expiry_unix: 0 };
    await seedFileChange(serverId, new Date(Date.now() - HOUR), {
      baseline: true,
      added: [otherSteam],
      total: 1,
    });

    const adoptLogged = h.app.inject({
      method: 'POST',
      url: `/api/v1/servers/${serverId}/bans/adopt`,
      headers: { cookie: moderatorCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ observation_event_id: eventId, reason: 'adopted logged' }),
    });
    const results = await Promise.all([adoptLogged, adoptFileLine(serverId, otherSteam)]);

    const statuses = results.map((result) => result.statusCode);
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    const rows = await h.db
      .select({ id: moderationActions.id })
      .from(moderationActions)
      .where(eq(moderationActions.playerId, target.id));
    expect(rows).toHaveLength(1);
  });

  it('requires mod:ban_perm itself: a token with every neighbouring scope but that one is refused with exactly that key', async () => {
    const { serverId, line } = await seedUnmanagedLine(null);
    const tokenFor = async (scopes: string[]) => {
      const minted = mintApiToken();
      await h.db.insert(playerApiTokens).values({
        id: minted.id,
        playerId: moderatorId,
        name: `adopt-scope-${scopes.join('+')}`,
        tokenHash: minted.tokenHash,
        scopes,
      });
      return minted.plaintext;
    };
    const post = (token: string) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${serverId}/bans/adopt`,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        payload: JSON.stringify({ file_line: line, reason: 'by token' }),
      });

    const withoutPermanent = await post(
      await tokenFor(['player:view', 'mod:kick', 'mod:warn', 'mod:ban_temp', 'mod:unban']),
    );
    expect(withoutPermanent.statusCode).toBe(403);
    expect(withoutPermanent.json()).toEqual({ error: 'forbidden', required: ['mod:ban_perm'] });
    expect(await getBans(serverId)).toHaveLength(1);

    expect(
      (await post(await tokenFor(['mod:ban_temp', 'mod:ban_perm', 'mod:unban']))).statusCode,
    ).toBe(201);
  });

  it('accepts exactly one of an observation event and a file line', async () => {
    const serverId = await seedServer();
    const post = (payload: Record<string, unknown>) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/servers/${serverId}/bans/adopt`,
        headers: { cookie: moderatorCookie, 'content-type': 'application/json' },
        payload: JSON.stringify({ reason: 'x', ...payload }),
      });
    const fileLine = { id: '76561198999000003', expiry_unix: 0 };

    expect((await post({})).statusCode).toBe(400);
    expect((await post({ observation_event_id: uuidv7(), file_line: fileLine })).statusCode).toBe(
      400,
    );
    expect((await post({ file_line: { id: 'nope', expiry_unix: 0 } })).statusCode).toBe(400);
    expect((await post({ file_line: { ...fileLine, expiry_unix: -1 } })).statusCode).toBe(400);
  });

  it('lets the adopted ban be removed from Bans.cfg through the ordinary revert', async () => {
    const { serverId, target, line } = await seedUnmanagedLine(null);
    h.bridge.files.set(
      bansCfgPath(serverId),
      Buffer.from(`N/A Banned:${target.eosId}:0 //hand\nBanned:76561198000000000:0\n`, 'utf-8'),
    );
    const adopted = (await adoptFileLine(serverId, line)).json() as {
      moderation_action_id: string;
    };

    const revert = await h.app.inject({
      method: 'POST',
      url: `/api/v1/moderation-actions/${adopted.moderation_action_id}/revert`,
      headers: { cookie: moderatorCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ reason: 'lifted' }),
    });

    expect(revert.statusCode).toBe(200);
    expect(revert.json()).toMatchObject({ removed_lines: 1 });
    expect(h.bridge.files.get(bansCfgPath(serverId))?.toString('utf-8')).toBe(
      'Banned:76561198000000000:0\n',
    );
    expect(await getBans(serverId)).toEqual([]);
  });
});
