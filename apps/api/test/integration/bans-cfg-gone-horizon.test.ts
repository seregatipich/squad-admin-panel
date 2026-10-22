import {
  BANS_CFG_CHECKPOINT_KIND,
  BANS_CFG_GONE_HORIZON_DAYS,
  compactGoneLines,
  type InForceLedgerBan,
  loadBansCfgObservation,
} from '@squad/db';
import { events, moderationActions, players, servers } from '@squad/db/schema';
import {
  type BansCfgChangedPayload,
  type BansCfgCheckpointPayload,
  validatePayload,
} from '@squad/shared-types';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EFFECTIVE_BANS_OBSERVATION_DAYS,
  loadEffectiveBans,
} from '../../src/lib/effective-bans.js';
import { UNMANAGED_FILE_GONE_RETENTION_DAYS } from '../../src/lib/unmanaged-file-bans.js';
import { testSteamId } from '../helpers/snapshot-restore.js';
import { buildIntegrationApp, type IntegrationHarness, makeFakeBridge } from './harness.js';

/**
 * Issue #238: the `gone` list of a daily `bans_cfg.checkpoint` is shrunk by `compactGoneLines`
 * (the latest vanish per line, nothing older than the horizon unless a ledger ban in force can
 * still read it). The shrinking is only correct while every reader of the observation answers the
 * same from the checkpoint as from the whole log, so these tests run the real effective-bans view
 * (ledger bans, logged bans and unmanaged file lines) over a server whose file history spans more
 * than a year, once folded from the whole log and once from a checkpoint, at the time of the
 * checkpoint and a month later.
 */

const DAY = 24 * 3_600_000;
const NOW = new Date();
const daysFromNow = (days: number) => new Date(NOW.getTime() + days * DAY);
const unix = (date: Date) => Math.floor(date.getTime() / 1000);

let h: IntegrationHarness;
let seedCounter = 238100;

beforeAll(async () => {
  h = await buildIntegrationApp({
    seedOwner: { steamId64: testSteamId(238001), canonicalName: 'GoneHorizonOwner' },
    bridge: makeFakeBridge(),
  });
}, 60_000);

afterAll(async () => {
  await h.cleanup();
}, 60_000);

async function seedPlayer() {
  const suffix = seedCounter++;
  const name = `GoneHorizonPlayer${suffix}`;
  const steamId64 = testSteamId(suffix);
  const eosId = `0006${String(suffix).padStart(28, '0')}`;
  const [row] = await h.db
    .insert(players)
    .values({ steamId64, eosId, canonicalName: name, canonicalNameNormalized: name.toLowerCase() })
    .returning({ id: players.id });
  if (!row) throw new Error('player seed failed');
  return { id: row.id, steamId64: String(steamId64), eosId, name, bigSteamId64: steamId64 };
}

async function seedFileChange(
  serverId: string,
  occurredAt: Date,
  change: Partial<Pick<BansCfgChangedPayload, 'baseline' | 'added' | 'removed'>>,
): Promise<void> {
  const payload: BansCfgChangedPayload = {
    baseline: change.baseline ?? false,
    added: change.added ?? [],
    removed: change.removed ?? [],
    lines_total: 0,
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

/**
 * A server whose `Bans.cfg` was observed from 400 days ago, with these readers of its history:
 *
 * - `ledgerGone`: a permanent ledger ban, delivered, whose line left the file 300 days ago;
 * - `ledgerBeforeBan`: a permanent ledger ban created 100 days ago, after its line left the file;
 * - `loggedGone`: a ban the game logged 80 days ago whose line left the file 60 days ago;
 * - `handWritten`: two lines of one id, one permanent and one temporary, removed 3 and 5 days ago;
 * - `longGone`: a hand-written line removed 200 days ago, which no reader lists any more.
 */
async function seedServerWithHistory() {
  const serverId = uuidv7();
  await h.db.insert(servers).values({
    id: serverId,
    displayName: `Gone horizon ${serverId}`,
    slug: `gone-horizon-${serverId}`,
    runtime: 'container',
  });
  const ledgerGone = await seedPlayer();
  const ledgerBeforeBan = await seedPlayer();
  const loggedGone = await seedPlayer();
  const handWritten = { id: '76561198238900001', temporaryExpiry: unix(daysFromNow(60)) };
  const longGone = { id: '76561198238900002' };

  const ledgerBans: InForceLedgerBan[] = [];
  const seedLedgerBan = async (
    player: Awaited<ReturnType<typeof seedPlayer>>,
    createdAt: Date,
    context: Record<string, unknown>,
  ) => {
    await h.db.insert(moderationActions).values({
      playerId: player.id,
      serverId,
      actionType: 'ban',
      authorSystemLabel: 'gone-horizon-test',
      reason: 'gone horizon',
      context,
      createdAt,
    });
    ledgerBans.push({ ids: [player.steamId64, player.eosId], createdAt });
  };
  await seedLedgerBan(ledgerGone, daysFromNow(-380), {
    ban_length: '0',
    game_observed_at: daysFromNow(-379).toISOString(),
  });
  await seedLedgerBan(ledgerBeforeBan, daysFromNow(-100), { ban_length: '0' });

  await h.db.insert(events).values({
    eventId: uuidv7(),
    serverId,
    occurredAt: daysFromNow(-80),
    kind: 'ban.observed',
    version: 1,
    payload: {
      steam_id64: loggedGone.steamId64,
      eos_id: loggedGone.eosId,
      name: loggedGone.name,
      admin_label: 'IngameAdmin',
      source: 'ingame',
      interval: '1d',
      expires_at: null,
    },
  });

  await seedFileChange(serverId, daysFromNow(-400), {
    baseline: true,
    added: [
      { id: ledgerGone.steamId64, expiry_unix: 0 },
      { id: ledgerBeforeBan.steamId64, expiry_unix: 0 },
      { id: loggedGone.eosId, expiry_unix: 0 },
      { id: handWritten.id, expiry_unix: 0 },
      { id: handWritten.id, expiry_unix: handWritten.temporaryExpiry },
      { id: longGone.id, expiry_unix: 0 },
    ],
  });
  await seedFileChange(serverId, daysFromNow(-300), {
    removed: [{ id: ledgerGone.steamId64, expiry_unix: 0 }],
  });
  await seedFileChange(serverId, daysFromNow(-200), {
    removed: [
      { id: ledgerBeforeBan.steamId64, expiry_unix: 0 },
      { id: longGone.id, expiry_unix: 0 },
    ],
  });
  await seedFileChange(serverId, daysFromNow(-60), {
    removed: [{ id: loggedGone.eosId, expiry_unix: 0 }],
  });
  await seedFileChange(serverId, daysFromNow(-5), {
    removed: [{ id: handWritten.id, expiry_unix: handWritten.temporaryExpiry }],
  });
  await seedFileChange(serverId, daysFromNow(-3), {
    removed: [{ id: handWritten.id, expiry_unix: 0 }],
  });
  return { serverId, ledgerBans, ledgerGone, ledgerBeforeBan, loggedGone, handWritten, longGone };
}

/** Stores `gone` as the checkpoint of the server's whole observation as of `at`. */
async function storeCheckpoint(
  serverId: string,
  at: Date,
  gone: Awaited<ReturnType<typeof loadBansCfgObservation>>['gone'],
): Promise<void> {
  const observation = await loadBansCfgObservation(h.db, serverId);
  if (observation.baselineAt === null) throw new Error('the server has no observation');
  const payload: BansCfgCheckpointPayload = {
    baseline_at: observation.baselineAt.toISOString(),
    present: observation.present.map((line) => ({
      id: line.id,
      expiry_unix: line.expiryUnix,
      seen_at: line.seenAt.toISOString(),
    })),
    gone: gone.map((line) => ({
      id: line.id,
      expiry_unix: line.expiryUnix,
      seen_at: line.seenAt.toISOString(),
      gone_at: line.goneAt.toISOString(),
    })),
  };
  expect(validatePayload('bans_cfg.checkpoint', payload).ok).toBe(true);
  await h.db.insert(events).values({
    eventId: uuidv7(),
    serverId,
    occurredAt: at,
    kind: BANS_CFG_CHECKPOINT_KIND,
    version: 1,
    actorKind: 'system',
    actorId: 'config-sync',
    payload,
  });
}

describe('bans_cfg.checkpoint: dropping old vanishes changes no reader (#238)', () => {
  it('keeps the horizon at least as long as every window of the readers of the observation', () => {
    expect(BANS_CFG_GONE_HORIZON_DAYS).toBeGreaterThanOrEqual(EFFECTIVE_BANS_OBSERVATION_DAYS);
    expect(BANS_CFG_GONE_HORIZON_DAYS).toBeGreaterThanOrEqual(UNMANAGED_FILE_GONE_RETENTION_DAYS);
  });

  it('shows the same effective bans from the checkpoint as from the whole log, now and a month later', async () => {
    const history = await seedServerWithHistory();
    const later = daysFromNow(30);
    const fromLogNow = await loadEffectiveBans(h.db, history.serverId, NOW);
    const fromLogLater = await loadEffectiveBans(h.db, history.serverId, later);
    const observation = await loadBansCfgObservation(h.db, history.serverId);

    const compacted = compactGoneLines(observation.gone, NOW, history.ledgerBans);
    await storeCheckpoint(history.serverId, NOW, compacted);

    expect(compacted.map((line) => line.id).sort()).toEqual(
      [
        history.ledgerGone.steamId64,
        history.loggedGone.eosId,
        history.handWritten.id,
        history.handWritten.id,
      ].sort(),
    );
    expect(observation.gone.map((line) => line.id)).toContain(history.longGone.id);
    expect(observation.gone.map((line) => line.id)).toContain(history.ledgerBeforeBan.steamId64);
    expect((await loadBansCfgObservation(h.db, history.serverId)).checkpointAt).toEqual(NOW);

    expect(await loadEffectiveBans(h.db, history.serverId, NOW)).toEqual(fromLogNow);
    expect(await loadEffectiveBans(h.db, history.serverId, later)).toEqual(fromLogLater);
  });

  it('still reports the vanish of a ledger ban whose line left the file long ago, and both vanished lines of one id', async () => {
    const history = await seedServerWithHistory();
    const observation = await loadBansCfgObservation(h.db, history.serverId);
    await storeCheckpoint(
      history.serverId,
      NOW,
      compactGoneLines(observation.gone, NOW, history.ledgerBans),
    );

    const view = await loadEffectiveBans(h.db, history.serverId, NOW);

    const ledger = view.entries.find((entry) => entry.steamId64 === history.ledgerGone.steamId64);
    expect(ledger).toMatchObject({ state: 'ledger_only', lineInFile: false });
    expect(ledger?.goneAt).toEqual(daysFromNow(-300));
    const handWritten = view.entries.filter(
      (entry) => entry.fileLine?.id === history.handWritten.id,
    );
    expect(handWritten.map((entry) => entry.goneAt?.getTime()).sort()).toEqual([
      daysFromNow(-5).getTime(),
      daysFromNow(-3).getTime(),
    ]);
    const logged = view.entries.find((entry) => entry.eosId === history.loggedGone.eosId);
    expect(logged?.goneAt).toEqual(daysFromNow(-60));
  });

  it('would lose that vanish if only the horizon decided, which is why a ledger ban in force keeps it', async () => {
    const history = await seedServerWithHistory();
    const observation = await loadBansCfgObservation(h.db, history.serverId);
    await storeCheckpoint(history.serverId, NOW, compactGoneLines(observation.gone, NOW, []));

    const view = await loadEffectiveBans(h.db, history.serverId, NOW);

    const ledger = view.entries.find((entry) => entry.steamId64 === history.ledgerGone.steamId64);
    expect(ledger).toMatchObject({ state: 'enforced', goneAt: null });
  });
});
