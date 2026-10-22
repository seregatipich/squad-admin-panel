import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BANS_CFG_CHANGED_KIND,
  BANS_CFG_CHECKPOINT_KIND,
  BANS_CFG_GONE_HORIZON_DAYS,
  type BansCfgLine,
  compactGoneLines,
  diffBansCfgLines,
  extractBansCfgLines,
  loadBansCfgObservation,
  resolveBanLineStatus,
} from '../src/bans-cfg-observation.js';
import { createDatabaseClient } from '../src/client.js';
import { events, servers } from '../src/schema/index.js';
import { describeIfDb } from './helpers/describe-if.js';
import { createIsolatedPackageTestDatabase } from './helpers/isolated-database.js';

const DATABASE_URL = process.env.DATABASE_URL;
const STEAM = '76561198000000001';
const EOS = '0002aa0186d9414e8e15c66eb3dbf7e5';
const OTHER_EOS = '0002bb0186d9414e8e15c66eb3dbf7e5';
const HOUR = 3_600_000;
const T0 = new Date('2026-10-21T00:00:00.000Z');
const at = (hours: number) => new Date(T0.getTime() + hours * HOUR);

describe('extractBansCfgLines and diffBansCfgLines', () => {
  it('reads every line shape of the shared grammar once and ignores the rest', () => {
    const content = [
      '// header comment',
      '',
      `N/A Banned:${EOS.toUpperCase()}:1900000000 //cheating`,
      `Banned:${STEAM}:0`,
      `${STEAM}:0 // the same ban in the bare form`,
      `[Admin] Banned:${STEAM}:0`,
      'not a ban line',
    ].join('\r\n');

    expect(extractBansCfgLines(content)).toEqual([
      { id: EOS, expiryUnix: 1900000000 },
      { id: STEAM, expiryUnix: 0 },
    ]);
  });

  it('tells apart an added line, a removed line and an unchanged line, and an edited expiry', () => {
    const kept: BansCfgLine = { id: STEAM, expiryUnix: 0 };
    const removed: BansCfgLine = { id: EOS, expiryUnix: 100 };
    const added: BansCfgLine = { id: EOS, expiryUnix: 200 };

    expect(diffBansCfgLines([kept, removed], [kept, added])).toEqual({
      added: [added],
      removed: [removed],
    });
    expect(diffBansCfgLines([kept], [kept])).toEqual({ added: [], removed: [] });
  });
});

describe('resolveBanLineStatus', () => {
  const line = (id: string, expiryUnix: number) => ({ id, expiryUnix });
  const base = {
    baselineAt: at(0),
    present: [] as { id: string; expiryUnix: number; seenAt: Date }[],
    gone: [] as { id: string; expiryUnix: number; seenAt: Date; goneAt: Date }[],
    checkpointAt: null as Date | null,
  };

  it('is unknown before the first observation', () => {
    expect(resolveBanLineStatus({ ...base, baselineAt: null }, [STEAM], at(0), at(5))).toBeNull();
  });

  it('calls a permanent or future line enforced and an all-expired line expired', () => {
    const now = at(10);
    const future = Math.floor(at(20).getTime() / 1000);
    const past = Math.floor(at(5).getTime() / 1000);
    const status = (lines: { id: string; expiryUnix: number }[]) =>
      resolveBanLineStatus(
        { ...base, present: lines.map((l) => ({ ...l, seenAt: at(0) })) },
        [STEAM],
        at(0),
        now,
      );

    expect(status([line(STEAM, 0)])?.expiredInFile).toBe(false);
    expect(status([line(STEAM, future)])?.expiredInFile).toBe(false);
    expect(status([line(STEAM, past)])).toEqual({
      lineInFile: true,
      goneAt: null,
      expiredInFile: true,
    });
    expect(status([line(STEAM, past), line(STEAM, future)])?.expiredInFile).toBe(false);
  });

  it('takes the newest vanish after the ban was issued and matches ids case-insensitively', () => {
    const status = resolveBanLineStatus(
      {
        ...base,
        gone: [
          { ...line(EOS, 0), seenAt: at(0), goneAt: at(1) },
          { ...line(STEAM, 0), seenAt: at(0), goneAt: at(3) },
          { ...line(EOS, 50), seenAt: at(0), goneAt: at(4) },
        ],
      },
      [STEAM, EOS.toUpperCase()],
      at(2),
      at(10),
    );

    expect(status).toEqual({ lineInFile: false, goneAt: at(4), expiredInFile: false });
  });

  it('finds the lines of a ban among many by id, whatever the case, and ignores the other ids', () => {
    const other = (n: number) => `7656119900000${String(n).padStart(4, '0')}`;
    const gone = Array.from({ length: 2000 }, (_, n) => ({
      ...line(other(n), 0),
      seenAt: at(0),
      goneAt: at(1 + (n % 5)),
    }));
    const observation = {
      ...base,
      present: [{ ...line(EOS, 0), seenAt: at(0) }],
      gone: [...gone, { ...line(STEAM, 0), seenAt: at(0), goneAt: at(30) }],
    };

    expect(resolveBanLineStatus(observation, [STEAM], at(2), at(40))?.goneAt).toEqual(at(30));
    expect(resolveBanLineStatus(observation, [other(7)], at(2), at(40))?.goneAt).toEqual(at(3));
    expect(resolveBanLineStatus(observation, [other(5000)], at(2), at(40))?.goneAt).toBeNull();
    expect(resolveBanLineStatus(observation, [EOS.toUpperCase()], at(2), at(40))).toEqual({
      lineInFile: true,
      goneAt: null,
      expiredInFile: false,
    });
  });
});

describe('compactGoneLines', () => {
  const DAY = 24 * HOUR;
  const now = new Date(T0.getTime() + 400 * DAY);
  const goneLine = (id: string, expiryUnix: number, goneAt: Date) => ({
    id,
    expiryUnix,
    seenAt: at(0),
    goneAt,
  });
  const daysAgo = (days: number) => new Date(now.getTime() - days * DAY);

  it('keeps the latest vanish of each line, and a line with another expiry separately', () => {
    const compacted = compactGoneLines(
      [
        goneLine(STEAM, 0, daysAgo(5)),
        goneLine(STEAM, 0, daysAgo(2)),
        goneLine(STEAM, 100, daysAgo(4)),
      ],
      now,
      [],
    );

    expect(compacted).toEqual([goneLine(STEAM, 0, daysAgo(2)), goneLine(STEAM, 100, daysAgo(4))]);
  });

  it('drops a vanish older than the horizon and keeps one inside it', () => {
    const compacted = compactGoneLines(
      [
        goneLine(STEAM, 0, daysAgo(BANS_CFG_GONE_HORIZON_DAYS + 1)),
        goneLine(EOS, 0, daysAgo(BANS_CFG_GONE_HORIZON_DAYS - 1)),
      ],
      now,
      [],
    );

    expect(compacted.map((line) => line.id)).toEqual([EOS]);
  });

  it('keeps an old vanish a ledger ban created before it can read, whatever the id case', () => {
    const old = daysAgo(300);
    const compacted = compactGoneLines(
      [goneLine(STEAM, 0, old), goneLine(EOS, 0, old), goneLine(OTHER_EOS, 0, old)],
      now,
      [
        { ids: [STEAM], createdAt: daysAgo(350) },
        { ids: [EOS.toUpperCase()], createdAt: daysAgo(350) },
        { ids: [OTHER_EOS], createdAt: daysAgo(100) },
      ],
    );

    expect(compacted.map((line) => line.id)).toEqual([STEAM, EOS]);
  });

  it('judges a vanish by the oldest ledger ban of the id', () => {
    const old = daysAgo(300);

    expect(
      compactGoneLines([goneLine(STEAM, 0, old)], now, [
        { ids: [STEAM], createdAt: daysAgo(100) },
        { ids: [STEAM], createdAt: daysAgo(350) },
      ]),
    ).toHaveLength(1);
  });
});

describeIfDb('loadBansCfgObservation', () => {
  let isolated: Awaited<ReturnType<typeof createIsolatedPackageTestDatabase>>;
  let db: ReturnType<typeof createDatabaseClient>;

  beforeAll(async () => {
    if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
    isolated = await createIsolatedPackageTestDatabase(DATABASE_URL, 'db_bans_cfg_observation');
    db = createDatabaseClient(isolated.url);
  }, 120_000);

  afterAll(async () => {
    await db?.$client.end();
    await isolated?.drop();
  });

  async function seedServer(): Promise<string> {
    const id = uuidv7();
    await db.insert(servers).values({ id, displayName: `obs-${id}`, slug: `obs-${id}` });
    return id;
  }

  async function seedChange(
    serverId: string | null,
    occurredAt: Date,
    payload: Record<string, unknown>,
    kind: string = BANS_CFG_CHANGED_KIND,
  ): Promise<void> {
    await db
      .insert(events)
      .values({ eventId: uuidv7(), serverId, occurredAt, kind, version: 1, payload });
  }

  const steam = (expiry_unix = 0) => ({ id: STEAM, expiry_unix });
  const eos = (expiry_unix = 0) => ({ id: EOS, expiry_unix });

  it('has no baseline for a server that was never observed', async () => {
    const serverId = await seedServer();

    expect(await loadBansCfgObservation(db, serverId)).toEqual({
      baselineAt: null,
      present: [],
      gone: [],
      checkpointAt: null,
    });
  });

  it('folds baseline, removal and return into presence, first-seen and gone times', async () => {
    const serverId = await seedServer();
    await seedChange(serverId, at(0), { baseline: true, added: [steam(), eos(7)], removed: [] });
    await seedChange(serverId, at(2), { baseline: false, added: [], removed: [steam()] });
    await seedChange(serverId, at(3), { baseline: false, added: [steam()], removed: [] });
    await seedChange(serverId, at(4), { baseline: false, added: [eos(7)], removed: [steam()] });

    const observation = await loadBansCfgObservation(db, serverId);

    expect(observation.baselineAt).toEqual(at(0));
    expect(observation.present).toEqual([{ id: EOS, expiryUnix: 7, seenAt: at(0) }]);
    expect(observation.gone).toEqual([
      { id: STEAM, expiryUnix: 0, seenAt: at(0), goneAt: at(2) },
      { id: STEAM, expiryUnix: 0, seenAt: at(3), goneAt: at(4) },
    ]);
  });

  it('is not confused by events of other kinds or other servers, or by a removal of an unseen line', async () => {
    const serverId = await seedServer();
    const otherServerId = await seedServer();
    await seedChange(serverId, at(0), { baseline: true, added: [steam()], removed: [] });
    await seedChange(serverId, at(1), { baseline: false, added: [], removed: [eos()] });
    await seedChange(otherServerId, at(2), { baseline: false, added: [], removed: [steam()] });
    await seedChange(serverId, at(3), { added: [], removed: [steam()] }, 'ban.observed');

    const observation = await loadBansCfgObservation(db, serverId);

    expect(observation.present).toEqual([{ id: STEAM, expiryUnix: 0, seenAt: at(0) }]);
    expect(observation.gone).toEqual([]);
  });

  it('skips malformed lines instead of failing', async () => {
    const serverId = await seedServer();
    await seedChange(serverId, at(0), {
      baseline: true,
      added: [steam(), { id: 5 }, null, 'x'],
      removed: 'nope',
    });

    expect((await loadBansCfgObservation(db, serverId)).present).toEqual([
      { id: STEAM, expiryUnix: 0, seenAt: at(0) },
    ]);
  });

  it('starts from the newest checkpoint and folds only the changes after it', async () => {
    const serverId = await seedServer();
    await seedChange(serverId, at(0), { baseline: true, added: [steam(), eos(7)], removed: [] });
    await seedChange(serverId, at(2), { baseline: false, added: [], removed: [steam()] });
    await seedChange(
      serverId,
      at(30),
      {
        baseline_at: at(0).toISOString(),
        present: [{ ...eos(7), seen_at: at(0).toISOString() }],
        gone: [{ ...steam(), seen_at: at(0).toISOString(), gone_at: at(2).toISOString() }],
      },
      BANS_CFG_CHECKPOINT_KIND,
    );
    await seedChange(serverId, at(30), { baseline: false, added: [steam(99)], removed: [] });
    await seedChange(serverId, at(31), { baseline: false, added: [steam(5)], removed: [] });
    await seedChange(serverId, at(32), { baseline: false, added: [], removed: [eos(7)] });

    expect(await loadBansCfgObservation(db, serverId)).toEqual({
      baselineAt: at(0),
      present: [{ id: STEAM, expiryUnix: 5, seenAt: at(31) }],
      gone: [
        { id: STEAM, expiryUnix: 0, seenAt: at(0), goneAt: at(2) },
        { id: EOS, expiryUnix: 7, seenAt: at(0), goneAt: at(32) },
      ],
      checkpointAt: at(30),
    });
  });

  it('ignores changes older than the checkpoint, so dropped and surviving history read alike', async () => {
    const serverId = await seedServer();
    await seedChange(
      serverId,
      at(30),
      {
        baseline_at: at(0).toISOString(),
        present: [{ ...steam(), seen_at: at(0).toISOString() }],
        gone: [],
      },
      BANS_CFG_CHECKPOINT_KIND,
    );
    await seedChange(serverId, at(5), { baseline: false, added: [], removed: [steam()] });

    const observation = await loadBansCfgObservation(db, serverId);

    expect(observation.present).toEqual([{ id: STEAM, expiryUnix: 0, seenAt: at(0) }]);
    expect(observation.gone).toEqual([]);
  });

  it('reads the newest of several checkpoints and skips malformed checkpoint lines', async () => {
    const serverId = await seedServer();
    await seedChange(
      serverId,
      at(24),
      { baseline_at: at(0).toISOString(), present: [], gone: [] },
      BANS_CFG_CHECKPOINT_KIND,
    );
    await seedChange(
      serverId,
      at(48),
      {
        baseline_at: at(0).toISOString(),
        present: [{ ...steam(), seen_at: at(1).toISOString() }, { id: 5 }, null],
        gone: 'nope',
      },
      BANS_CFG_CHECKPOINT_KIND,
    );

    expect(await loadBansCfgObservation(db, serverId)).toEqual({
      baselineAt: at(0),
      present: [{ id: STEAM, expiryUnix: 0, seenAt: at(1) }],
      gone: [],
      checkpointAt: at(48),
    });
  });

  it('finds a checkpoint older than the recent lookup window, for a worker that was down for days', async () => {
    const serverId = await seedServer();
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * HOUR);
    const afterIt = new Date(thirtyDaysAgo.getTime() + HOUR);
    await seedChange(
      serverId,
      thirtyDaysAgo,
      {
        baseline_at: new Date(thirtyDaysAgo.getTime() - HOUR).toISOString(),
        present: [{ ...steam(), seen_at: thirtyDaysAgo.toISOString() }],
        gone: [],
      },
      BANS_CFG_CHECKPOINT_KIND,
    );
    await seedChange(serverId, afterIt, { baseline: false, added: [eos()], removed: [] });

    const observation = await loadBansCfgObservation(db, serverId);

    expect(observation.checkpointAt).toEqual(thirtyDaysAgo);
    expect(observation.present).toEqual([
      { id: STEAM, expiryUnix: 0, seenAt: thirtyDaysAgo },
      { id: EOS, expiryUnix: 0, seenAt: afterIt },
    ]);
  });
});
