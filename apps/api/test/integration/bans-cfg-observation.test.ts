import { events, moderationActions, players, servers } from '@squad/db/schema';
import { type BansCfgChangedPayload, validatePayload } from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testSteamId } from '../helpers/snapshot-restore.js';
import {
  buildIntegrationApp,
  type IntegrationHarness,
  loginAsOwner,
  makeFakeBridge,
} from './harness.js';

/**
 * Issue #196, file-based observation through the real wiring (Fastify app, Postgres): the
 * effective-bans view reads the `bans_cfg.changed` events `config-sync` stores and reports
 * `line_in_file`, `gone_at` and `expired_in_file` for a ban that lives in a panel-hosted server's
 * `Bans.cfg`. The events are seeded in the exact shape the worker writes (checked against the
 * shared payload schema); the worker side is covered by
 * `apps/workers/test/config-sync/bans-cfg-observer.integration.test.ts`.
 */

const OWNER_STEAM = testSteamId(963001);
const HOUR = 3_600_000;
const unix = (date: Date) => Math.floor(date.getTime() / 1000);

let h: IntegrationHarness;
let ownerCookie: string;
let ownerId: string;
let seedCounter = 963100;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: OWNER_STEAM, canonicalName: 'BansCfgObservationOwner' },
    bridge: makeFakeBridge(),
  });
  ownerCookie = await loginAsOwner(h);
  const [owner] = await h.db
    .select({ id: players.id })
    .from(players)
    .where(eq(players.steamId64, OWNER_STEAM));
  if (!owner) throw new Error('owner seed failed');
  ownerId = owner.id;
}, 60_000);

afterAll(async () => {
  await h.cleanup();
}, 60_000);

async function seedServer(runtime: 'container' | 'external' = 'container'): Promise<string> {
  const id = uuidv7();
  await h.db.insert(servers).values({
    id,
    displayName: `Observation ${id}`,
    slug: `observation-${id}`,
    runtime,
  });
  return id;
}

async function seedPlayer() {
  const suffix = seedCounter++;
  const name = `ObservationPlayer${suffix}`;
  const steamId64 = testSteamId(suffix);
  const eosId = `0004${String(suffix).padStart(28, '0')}`;
  const [row] = await h.db
    .insert(players)
    .values({ steamId64, eosId, canonicalName: name, canonicalNameNormalized: name.toLowerCase() })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  return { id: row.id, steamId64: String(steamId64), eosId };
}

async function seedBan(opts: {
  playerId: string;
  serverId: string;
  createdAt: Date;
  context?: Record<string, unknown>;
}): Promise<void> {
  await h.db.insert(moderationActions).values({
    playerId: opts.playerId,
    serverId: opts.serverId,
    actionType: 'ban',
    authorPlayerId: ownerId,
    reason: 'observation test',
    context: opts.context ?? { ban_length: '0' },
    createdAt: opts.createdAt,
  });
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

interface EffectiveBansBody {
  file_observation: string;
  file_observed_since: string | null;
  bans: Array<{
    state: string;
    provenance: string;
    enforced_via: string | null;
    line_in_file: boolean | null;
    gone_at: string | null;
    expired_in_file: boolean | null;
  }>;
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

describe('effective bans: Bans.cfg file observation (#196)', () => {
  it('sets gone_at to the first read that missed a line seen before, and ledger_only', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const now = Date.now();
    await seedBan({
      playerId: target.id,
      serverId,
      createdAt: new Date(now - 5 * HOUR),
      context: { ban_length: '0', game_observed_at: new Date(now - 5 * HOUR).toISOString() },
    });
    const baselineAt = new Date(now - 4 * HOUR);
    const goneAt = new Date(now - 1 * HOUR);
    await seedFileChange(serverId, baselineAt, {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });

    const before = await getEffectiveBans(serverId);
    expect(before.file_observation).toBe('container');
    expect(before.file_observed_since).toBe(baselineAt.toISOString());
    expect(before.bans).toEqual([
      expect.objectContaining({
        state: 'enforced',
        line_in_file: true,
        gone_at: null,
        expired_in_file: false,
      }),
    ]);

    await seedFileChange(serverId, goneAt, { removed: [{ id: target.eosId, expiry_unix: 0 }] });

    const after = await getEffectiveBans(serverId);
    expect(after.bans).toEqual([
      expect.objectContaining({
        state: 'ledger_only',
        line_in_file: false,
        gone_at: goneAt.toISOString(),
        expired_in_file: false,
      }),
    ]);
  });

  it('clears gone_at when the line comes back, and matches the ban by either id', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const now = Date.now();
    await seedBan({ playerId: target.id, serverId, createdAt: new Date(now - 5 * HOUR) });
    await seedFileChange(serverId, new Date(now - 4 * HOUR), {
      baseline: true,
      added: [{ id: target.steamId64, expiry_unix: 0 }],
      total: 1,
    });
    await seedFileChange(serverId, new Date(now - 3 * HOUR), {
      removed: [{ id: target.steamId64, expiry_unix: 0 }],
    });
    expect((await getEffectiveBans(serverId)).bans[0]?.gone_at).not.toBeNull();

    await seedFileChange(serverId, new Date(now - 2 * HOUR), {
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });

    expect((await getEffectiveBans(serverId)).bans).toEqual([
      expect.objectContaining({ line_in_file: true, gone_at: null }),
    ]);
  });

  it('ignores a line that vanished before the ban was issued', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const now = Date.now();
    await seedFileChange(serverId, new Date(now - 6 * HOUR), {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });
    await seedFileChange(serverId, new Date(now - 5 * HOUR), {
      removed: [{ id: target.eosId, expiry_unix: 0 }],
    });
    await seedBan({ playerId: target.id, serverId, createdAt: new Date(now - 1 * HOUR) });

    const { bans } = await getEffectiveBans(serverId);

    // The older line belongs to no ledger ban and is reported on its own as unmanaged.
    expect(bans.filter((ban) => ban.provenance === 'panel')).toEqual([
      expect.objectContaining({ line_in_file: false, gone_at: null }),
    ]);
  });

  it('reports expired_in_file when the ledger ban is in force but every line has expired', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const now = Date.now();
    await seedBan({ playerId: target.id, serverId, createdAt: new Date(now - 5 * HOUR) });
    await seedFileChange(serverId, new Date(now - 4 * HOUR), {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: unix(new Date(now - 2 * HOUR)) }],
      total: 1,
    });

    expect((await getEffectiveBans(serverId)).bans).toEqual([
      expect.objectContaining({
        state: 'expired_in_file',
        line_in_file: true,
        gone_at: null,
        expired_in_file: true,
      }),
    ]);

    await seedFileChange(serverId, new Date(now - 1 * HOUR), {
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 2,
    });

    expect((await getEffectiveBans(serverId)).bans).toEqual([
      expect.objectContaining({ state: 'ledger_only', expired_in_file: false }),
    ]);
  });

  it('leaves the fields null before the first observation', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    await seedBan({ playerId: target.id, serverId, createdAt: new Date(Date.now() - HOUR) });

    const body = await getEffectiveBans(serverId);

    expect(body.file_observation).toBe('container');
    expect(body.file_observed_since).toBeNull();
    expect(body.bans).toEqual([
      expect.objectContaining({ line_in_file: null, gone_at: null, expired_in_file: null }),
    ]);
  });

  it('leaves the fields null for an external server even when events exist', async () => {
    const serverId = await seedServer('external');
    const target = await seedPlayer();
    const now = Date.now();
    await seedBan({ playerId: target.id, serverId, createdAt: new Date(now - 5 * HOUR) });
    await seedFileChange(serverId, new Date(now - 4 * HOUR), {
      baseline: true,
      added: [{ id: target.eosId, expiry_unix: 0 }],
      total: 1,
    });
    await seedFileChange(serverId, new Date(now - 3 * HOUR), {
      removed: [{ id: target.eosId, expiry_unix: 0 }],
    });

    const body = await getEffectiveBans(serverId);

    expect(body.file_observation).toBe('none');
    expect(body.file_observed_since).toBeNull();
    expect(body.bans).toEqual([
      expect.objectContaining({
        state: 'unknown',
        line_in_file: null,
        gone_at: null,
        expired_in_file: null,
      }),
    ]);
  });

  it('does not apply to a ban held by the remote list', async () => {
    const serverId = await seedServer();
    const target = await seedPlayer();
    const now = Date.now();
    await seedBan({
      playerId: target.id,
      serverId,
      createdAt: new Date(now - 5 * HOUR),
      context: { ban_length: '0', enforced_via: 'remote_list' },
    });
    await seedFileChange(serverId, new Date(now - 4 * HOUR), { baseline: true, total: 0 });

    expect((await getEffectiveBans(serverId)).bans).toEqual([
      expect.objectContaining({
        enforced_via: 'remote_list',
        line_in_file: null,
        gone_at: null,
        expired_in_file: null,
      }),
    ]);
  });
});
