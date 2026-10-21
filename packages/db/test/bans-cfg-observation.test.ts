import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BANS_CFG_CHANGED_KIND,
  type BansCfgLine,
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
});
