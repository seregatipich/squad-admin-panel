import {
  BANS_CFG_GONE_HORIZON_DAYS,
  createDatabaseClient,
  loadBansCfgObservation,
  resolveBanLineStatus,
} from '@squad/db';
import { events, moderationActions, players, servers } from '@squad/db/schema';
import { PANEL_CONFIGS_ROOT } from '@squad/shared-config';
import { validatePayload } from '@squad/shared-types';
import { and, asc, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from '../../../../packages/db/test/helpers/isolated-database.js';
import { bansCfgPath, observeBansCfg } from '../../src/config-sync/bans-cfg-observer.js';

/**
 * Issue #196, file-based observation: `observeBansCfg` reads a server's `Bans.cfg` through the
 * bridge and stores what changed as `bans_cfg.changed` events; `loadBansCfgObservation` (the
 * reader the effective-bans view uses) turns them into first-seen and gone times. Real Postgres;
 * the bridge is a stand-in over one file that can only be read, as the observer's type demands.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const STEAM = '76561198000000001';
const EOS = '0002aa0186d9414e8e15c66eb3dbf7e5';
const OTHER_EOS = '0002bb0186d9414e8e15c66eb3dbf7e5';
const T0 = new Date('2026-10-21T10:00:00.000Z');
const minutes = (count: number) => new Date(T0.getTime() + count * 60_000);

let isolated: Awaited<ReturnType<typeof createIsolatedPackageTestDatabase>>;
let db: ReturnType<typeof createDatabaseClient>;
let serverId: string;

function logger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

/** A bridge over one file; `setContent(null)` makes it vanish, `failWith` makes every read fail. */
function fileBridge(initial: string | null) {
  let content = initial;
  let failure: Error | null = null;
  return {
    bridge: {
      fileRead: vi.fn(async ({ path }: { path: string }) => {
        if (failure) throw failure;
        if (content === null) {
          throw Object.assign(new Error(`open ${path}: no such file or directory`), {
            code: 'not_found',
          });
        }
        return { content };
      }),
    },
    setContent: (next: string | null) => {
      content = next;
    },
    failWith: (error: Error | null) => {
      failure = error;
    },
  };
}

/** A bridge whose successive reads return the given bodies; the last body repeats. */
function scriptedBridge(...bodies: string[]) {
  let reads = 0;
  return {
    fileRead: vi.fn(async () => {
      const content = bodies[Math.min(reads, bodies.length - 1)] ?? '';
      reads += 1;
      return { content };
    }),
  };
}

function observe(
  stand: ReturnType<typeof fileBridge>,
  now: Date,
  log: ReturnType<typeof logger> = logger(),
) {
  return observeBansCfg(
    { db, bridge: stand.bridge, log: log as never, removalConfirmDelayMs: 0 },
    serverId,
    now,
  );
}

function observeWith(bridge: ReturnType<typeof scriptedBridge>, now: Date) {
  return observeBansCfg(
    { db, bridge, log: logger() as never, removalConfirmDelayMs: 0 },
    serverId,
    now,
  );
}

async function storedCheckpoints() {
  return db
    .select()
    .from(events)
    .where(and(eq(events.serverId, serverId), eq(events.kind, 'bans_cfg.checkpoint')))
    .orderBy(asc(events.occurredAt));
}

async function storedChanges() {
  return db
    .select()
    .from(events)
    .where(and(eq(events.serverId, serverId), eq(events.kind, 'bans_cfg.changed')))
    .orderBy(asc(events.occurredAt));
}

const DAY = 24 * 60 * 60_000;
const days = (count: number) => new Date(T0.getTime() + count * DAY);

/** A player of the server's ledger with one `ban` row, optionally lifted or time-limited. */
async function seedBannedPlayer(
  steamId64: string,
  ban: { createdAt: Date; context?: Record<string, unknown>; reverted?: boolean },
) {
  const [player] = await db
    .insert(players)
    .values({
      steamId64: BigInt(steamId64),
      canonicalName: `Vanished${steamId64}`,
      canonicalNameNormalized: `vanished${steamId64}`,
    })
    .returning({ id: players.id });
  await db.insert(moderationActions).values({
    playerId: player?.id as string,
    serverId,
    actionType: 'ban',
    authorSystemLabel: 'test',
    context: ban.context ?? { ban_length: '0' },
    createdAt: ban.createdAt,
    revertedAt: ban.reverted ? ban.createdAt : null,
  });
}

describeIfDb('config-sync Bans.cfg observation', () => {
  beforeAll(async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'config_sync_bans_cfg');
    db = createDatabaseClient(isolated.url);
  }, 120_000);

  afterAll(async () => {
    await db?.$client.end();
    await isolated?.drop();
  });

  beforeEach(async () => {
    serverId = uuidv7();
    await db
      .insert(servers)
      .values({ id: serverId, displayName: `bc-${serverId}`, slug: serverId });
  });

  it('reads the panel-hosted server file, not an arbitrary path', () => {
    expect(bansCfgPath(serverId)).toBe(`${PANEL_CONFIGS_ROOT}/${serverId}/ServerConfig/Bans.cfg`);
  });

  it('records the first read as a baseline with every line, as a valid event of the config-sync actor', async () => {
    const stand = fileBridge(`N/A Banned:${EOS}:0 //cheats\r\nBanned:${STEAM}:1900000000\r\n`);

    expect(await observe(stand, minutes(0))).toBe('baseline');

    const [event, ...rest] = await storedChanges();
    expect(rest).toEqual([]);
    expect(event).toMatchObject({
      serverId,
      kind: 'bans_cfg.changed',
      version: 1,
      actorKind: 'system',
      actorId: 'config-sync',
      occurredAt: minutes(0),
    });
    expect(validatePayload('bans_cfg.changed', event?.payload)).toEqual({
      ok: true,
      data: {
        baseline: true,
        added: [
          { id: EOS, expiry_unix: 0 },
          { id: STEAM, expiry_unix: 1900000000 },
        ],
        removed: [],
        lines_total: 2,
      },
    });
    expect(stand.bridge.fileRead).toHaveBeenCalledWith({ path: bansCfgPath(serverId) });
  });

  it('records a baseline for an empty file so a later line counts as added', async () => {
    const stand = fileBridge('');

    expect(await observe(stand, minutes(0))).toBe('baseline');
    stand.setContent(`Banned:${EOS}:0\n`);
    expect(await observe(stand, minutes(5))).toBe('changed');

    const observation = await loadBansCfgObservation(db, serverId);
    expect(observation.baselineAt).toEqual(minutes(0));
    expect(observation.present).toEqual([{ id: EOS, expiryUnix: 0, seenAt: minutes(5) }]);
  });

  it('stores nothing while the file keeps its lines, however its text changes', async () => {
    const stand = fileBridge(`Banned:${EOS}:0\n`);
    await observe(stand, minutes(0));

    stand.setContent(`// reordered and commented\n\nN/A Banned:${EOS.toUpperCase()}:0 //reason\n`);
    expect(await observe(stand, minutes(1))).toBe('unchanged');

    expect(await storedChanges()).toHaveLength(1);
  });

  it('sets the gone time of a removed line to the first read that missed it, and a returning line clears it', async () => {
    const stand = fileBridge(`Banned:${EOS}:0\nBanned:${OTHER_EOS}:0\n`);
    await observe(stand, minutes(0));

    stand.setContent(`Banned:${OTHER_EOS}:0\n`);
    expect(await observe(stand, minutes(7))).toBe('changed');
    expect(await observe(stand, minutes(8))).toBe('unchanged');

    const removed = await loadBansCfgObservation(db, serverId);
    expect(removed.gone).toEqual([
      { id: EOS, expiryUnix: 0, seenAt: minutes(0), goneAt: minutes(7) },
    ]);
    expect(resolveBanLineStatus(removed, [EOS], minutes(-60), minutes(10))).toEqual({
      lineInFile: false,
      goneAt: minutes(7),
      expiredInFile: false,
    });

    stand.setContent(`Banned:${OTHER_EOS}:0\nBanned:${EOS}:0\n`);
    expect(await observe(stand, minutes(9))).toBe('changed');

    const returned = await loadBansCfgObservation(db, serverId);
    expect(resolveBanLineStatus(returned, [EOS], minutes(-60), minutes(10))).toEqual({
      lineInFile: true,
      goneAt: null,
      expiredInFile: false,
    });
  });

  it('continues from the stored events, so a restarted worker neither repeats nor loses a change', async () => {
    const first = fileBridge(`Banned:${EOS}:0\n`);
    await observe(first, minutes(0));

    const afterRestart = fileBridge(`Banned:${EOS}:0\nBanned:${STEAM}:0\n`);
    expect(await observe(afterRestart, minutes(3))).toBe('changed');

    const changes = await storedChanges();
    expect(changes.map((change) => change.payload)).toEqual([
      expect.objectContaining({ baseline: true, lines_total: 1 }),
      { baseline: false, added: [{ id: STEAM, expiry_unix: 0 }], removed: [], lines_total: 2 },
    ]);
  });

  it('records an edited expiry as one line removed and one added', async () => {
    const stand = fileBridge(`Banned:${EOS}:100\n`);
    await observe(stand, minutes(0));

    stand.setContent(`Banned:${EOS}:200\n`);
    await observe(stand, minutes(1));

    const [, change] = await storedChanges();
    expect(change?.payload).toEqual({
      baseline: false,
      added: [{ id: EOS, expiry_unix: 200 }],
      removed: [{ id: EOS, expiry_unix: 100 }],
      lines_total: 1,
    });
  });

  it('records nothing when the file is missing, and does not report its lines as gone', async () => {
    const stand = fileBridge(`Banned:${EOS}:0\n`);
    await observe(stand, minutes(0));

    stand.setContent(null);
    expect(await observe(stand, minutes(1))).toBe('missing');

    expect(await storedChanges()).toHaveLength(1);
    expect((await loadBansCfgObservation(db, serverId)).gone).toEqual([]);
  });

  it('records nothing and warns when the bridge fails, then recovers on the next read', async () => {
    const stand = fileBridge(`Banned:${EOS}:0\n`);
    const log = logger();
    stand.failWith(new Error('bridge socket closed'));

    expect(await observe(stand, minutes(0), log)).toBe('unreadable');

    expect(await storedChanges()).toEqual([]);
    expect(log.warn).toHaveBeenCalledWith(
      { serverId, err: 'bridge socket closed' },
      'Bans.cfg observation read failed',
    );

    stand.failWith(null);
    expect(await observe(stand, minutes(1))).toBe('baseline');
  });

  it('records no removal when a second read contradicts the first, as with a file read half-written', async () => {
    const both = `Banned:${EOS}:0\nBanned:${OTHER_EOS}:0\n`;
    await observe(fileBridge(both), minutes(0));

    const bridge = scriptedBridge(`Banned:${OTHER_EOS}:0\n`, both);
    expect(await observeWith(bridge, minutes(1))).toBe('unchanged');

    expect(bridge.fileRead).toHaveBeenCalledTimes(2);
    expect(await storedChanges()).toHaveLength(1);
    expect((await loadBansCfgObservation(db, serverId)).gone).toEqual([]);
  });

  it('records a removal both reads agree on, at the time of the tick', async () => {
    const both = `Banned:${EOS}:0\nBanned:${OTHER_EOS}:0\n`;
    await observe(fileBridge(both), minutes(0));

    const bridge = scriptedBridge(`Banned:${OTHER_EOS}:0\n`);
    expect(await observeWith(bridge, minutes(1))).toBe('changed');

    expect(bridge.fileRead).toHaveBeenCalledTimes(2);
    expect((await loadBansCfgObservation(db, serverId)).gone).toEqual([
      { id: EOS, expiryUnix: 0, seenAt: minutes(0), goneAt: minutes(1) },
    ]);
  });

  it('reports the outcome of the second read when it fails', async () => {
    const both = `Banned:${EOS}:0\nBanned:${OTHER_EOS}:0\n`;
    await observe(fileBridge(both), minutes(0));

    const bridge = {
      fileRead: vi
        .fn()
        .mockResolvedValueOnce({ content: `Banned:${OTHER_EOS}:0\n` })
        .mockRejectedValueOnce(new Error('bridge socket closed')),
    };
    expect(await observeWith(bridge as never, minutes(1))).toBe('unreadable');
    expect(await storedChanges()).toHaveLength(1);
  });

  it('keeps the observation when the oldest events are dropped, through a daily checkpoint', async () => {
    const stand = fileBridge(`Banned:${EOS}:0\nBanned:${OTHER_EOS}:0\n`);
    await observe(stand, minutes(0));
    stand.setContent(`Banned:${OTHER_EOS}:0\n`);
    await observe(stand, minutes(7));
    await observe(stand, minutes(25 * 60));

    await db
      .delete(events)
      .where(and(eq(events.serverId, serverId), eq(events.kind, 'bans_cfg.changed')));

    expect(await observe(stand, minutes(26 * 60))).toBe('unchanged');
    expect(await loadBansCfgObservation(db, serverId)).toEqual({
      baselineAt: minutes(0),
      present: [{ id: OTHER_EOS, expiryUnix: 0, seenAt: minutes(0) }],
      gone: [{ id: EOS, expiryUnix: 0, seenAt: minutes(0), goneAt: minutes(7) }],
      checkpointAt: minutes(25 * 60),
    });
  });

  it('writes one checkpoint a day and keeps only the newest', async () => {
    const stand = fileBridge(`Banned:${EOS}:0\n`);
    for (const tick of [0, 7, 60, 25 * 60, 26 * 60, 50 * 60]) {
      await observe(stand, minutes(tick));
    }

    const checkpoints = await storedCheckpoints();
    expect(checkpoints.map((checkpoint) => checkpoint.occurredAt)).toEqual([minutes(50 * 60)]);
    expect(checkpoints[0]).toMatchObject({
      serverId,
      version: 1,
      actorKind: 'system',
      actorId: 'config-sync',
    });
    expect(validatePayload('bans_cfg.checkpoint', checkpoints[0]?.payload).ok).toBe(true);
  });

  it('drops a vanish past the horizon unless a ledger ban still in force can read it, and keeps the recent ones', async () => {
    const lines = [1, 2, 3, 4, 5, 6].map((n) => `7656119800000010${n}`);
    const stand = fileBridge(lines.map((id) => `Banned:${id}:0`).join('\n'));
    await observe(stand, days(0));
    stand.setContent('');
    await observe(stand, minutes(1));

    // 1: a permanent ban created before the vanish reads it whatever its age.
    await seedBannedPlayer(lines[0] as string, { createdAt: days(-10) });
    // 2: no ban at all.
    // 3: a ban created after the vanish never reads it.
    await seedBannedPlayer(lines[2] as string, { createdAt: days(100) });
    // 4: a lifted ban is not in the view.
    await seedBannedPlayer(lines[3] as string, { createdAt: days(-10), reverted: true });
    // 5: a ban that has expired is not in the view and never comes back.
    await seedBannedPlayer(lines[4] as string, {
      createdAt: days(-10),
      context: { ban_length: '1d' },
    });
    // 6: a line that vanished again recently is within the horizon.
    stand.setContent(`Banned:${lines[5]}:0`);
    await observe(stand, days(BANS_CFG_GONE_HORIZON_DAYS + 25));
    stand.setContent('');
    await observe(stand, days(BANS_CFG_GONE_HORIZON_DAYS + 29));

    await observe(stand, days(BANS_CFG_GONE_HORIZON_DAYS + 30));

    const goneIds = (await loadBansCfgObservation(db, serverId)).gone.map((line) => line.id);
    expect(goneIds.sort()).toEqual([lines[0], lines[5]].sort());
    const [checkpoint] = await storedCheckpoints();
    expect(checkpoint?.occurredAt).toEqual(days(BANS_CFG_GONE_HORIZON_DAYS + 30));
  });
});
