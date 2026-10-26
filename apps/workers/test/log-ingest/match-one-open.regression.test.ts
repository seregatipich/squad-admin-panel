import { combatEvents, createDatabaseClient, events, matches, servers } from '@squad/db';
import { asc, eq, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { closeLogLostMatches, LogFeedMonitor } from '../../src/log-ingest/match/log-lost.js';
import { handleMatchCommand, openMatch } from '../../src/log-ingest/match/store.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import type { MatchCommand } from '../../src/log-ingest/parser/match.js';

/**
 * Regression for #186 defect 3: the database allows at most one open round per server
 * (`matches_one_open_per_server_key`), a replayed older round is stored already closed, and a round
 * whose log feed went silent is closed as `log_lost` at the last evidence, never at `now()`.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = uuidv7();
const OTHER_SERVER_ID = uuidv7();
const SEED_THRESHOLD = 20;
const HOUR_MS = 60 * 60 * 1000;
const SILENCE_MS = 24 * HOUR_MS;

const ROUND_1 = '2026-09-15T18:00:00.000Z';
const ROUND_2 = '2026-09-15T19:00:00.000Z';

function rowsOf(serverId = SERVER_ID) {
  return db
    .select()
    .from(matches)
    .where(eq(matches.serverId, serverId))
    .orderBy(asc(matches.startedAt));
}

function open(startedAt: string): MatchCommand {
  return { kind: 'open', serverId: SERVER_ID, startedAt, layer: 'Narva_AAS_v1' };
}

function applyCommand(command: MatchCommand) {
  return handleMatchCommand(db, { get: async () => null }, command, {
    seedThreshold: SEED_THRESHOLD,
  });
}

async function insertOpenMatch(serverId: string, startedAt: string): Promise<string> {
  const id = uuidv7();
  await db.insert(matches).values({ id, serverId, startedAt: new Date(startedAt) });
  return id;
}

async function insertEvent(serverId: string, kind: string, occurredAt: string) {
  await db.insert(events).values({
    eventId: uuidv7(),
    serverId,
    occurredAt: new Date(occurredAt),
    kind,
    payload: {},
  });
}

async function insertCombat(serverId: string, occurredAt: string) {
  await db.insert(combatEvents).values({
    eventType: 'damage',
    serverId,
    occurredAt: new Date(occurredAt),
  });
}

beforeAll(async () => {
  await db.insert(servers).values([
    {
      id: SERVER_ID,
      displayName: 'One Open Server',
      slug: `one-open-${SERVER_ID}`,
    },
    {
      id: OTHER_SERVER_ID,
      displayName: 'One Open Other Server',
      slug: `one-open-${OTHER_SERVER_ID}`,
    },
  ]);
});

afterAll(async () => {
  for (const serverId of [SERVER_ID, OTHER_SERVER_ID]) {
    await db.delete(events).where(eq(events.serverId, serverId));
    await db.delete(combatEvents).where(eq(combatEvents.serverId, serverId));
    await db.delete(matches).where(eq(matches.serverId, serverId));
    await db.delete(servers).where(eq(servers.id, serverId));
  }
  await db.$client.end();
});

beforeEach(async () => {
  for (const serverId of [SERVER_ID, OTHER_SERVER_ID]) {
    await db.delete(events).where(eq(events.serverId, serverId));
    await db.delete(combatEvents).where(eq(combatEvents.serverId, serverId));
    await db.delete(matches).where(eq(matches.serverId, serverId));
  }
});

describeIfDb('one open round per server (#186)', () => {
  it('stores a replayed older round already closed when a newer round is open, without throwing', async () => {
    await applyCommand(open(ROUND_2));

    await applyCommand(open(ROUND_1));

    const [replayed, live] = await rowsOf();
    expect(replayed?.startedAt.toISOString()).toBe(ROUND_1);
    expect(replayed?.endedAt?.toISOString()).toBe(ROUND_2);
    expect(replayed?.endReason).toBe('server_restarted');
    expect(replayed?.durationSeconds).toBe(3600);
    expect(live?.endedAt).toBeNull();
    expect(await db.select().from(matches).where(isNull(matches.endedAt))).toHaveLength(1);
  });

  it('stores several replayed older rounds closed, each at the start of the next known round', async () => {
    const live = '2026-09-15T20:00:00.000Z';
    await applyCommand(open(live));

    await applyCommand(open(ROUND_2));
    await applyCommand(open(ROUND_1));

    const stored = await rowsOf();
    expect(stored.map((row) => row.startedAt.toISOString())).toEqual([ROUND_1, ROUND_2, live]);
    expect(stored.map((row) => row.endedAt?.toISOString() ?? null)).toEqual([ROUND_2, live, null]);
    expect(stored.every((row) => (row.durationSeconds ?? 0) >= 0)).toBe(true);
  });

  it('keeps one open row for two opens a few milliseconds apart', async () => {
    await applyCommand(open('2026-09-15T18:00:00.981Z'));
    await applyCommand(open('2026-09-15T18:00:00.983Z'));

    const stored = await rowsOf();
    expect(stored).toHaveLength(2);
    expect(stored.filter((row) => row.endedAt === null)).toHaveLength(1);
    expect(stored[0]?.endReason).toBe('server_restarted');
  });

  it('keeps one open row when a re-attached ingestor replays the previous round start and end', async () => {
    await applyCommand(open(ROUND_2));
    const ingestor = new LogIngestor({
      serverId: SERVER_ID,
      beaconPort: 15000,
      onMatch: (command) => void applyCommand(command),
    });
    ingestor.ingest(
      '[2026.09.15-18.00.00:100][1]LogGameMode: Display: Match State Changed from WaitingToStart to InProgress',
    );
    ingestor.ingest(
      '[2026.09.15-18.40.00:100][1]LogGameMode: Display: Match State Changed from InProgress to WaitingPostMatch',
    );
    await vi.waitFor(async () => expect(await rowsOf()).toHaveLength(2));

    const stored = await rowsOf();
    expect(
      stored.filter((row) => row.endedAt === null).map((row) => row.startedAt.toISOString()),
    ).toEqual([ROUND_2]);
    expect(stored.every((row) => (row.durationSeconds ?? 0) >= 0)).toBe(true);
  });

  it('rejects a second open row at the database', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);

    await expect(insertOpenMatch(SERVER_ID, ROUND_2)).rejects.toMatchObject({
      cause: { code: '23505', constraint_name: 'matches_one_open_per_server_key' },
    });
    await insertOpenMatch(OTHER_SERVER_ID, ROUND_2);
  });

  it('drops a racing open instead of throwing when the start already exists', async () => {
    await openMatch(db, {
      serverId: SERVER_ID,
      startedAt: ROUND_1,
      layer: null,
      onlineCount: null,
      seedThreshold: SEED_THRESHOLD,
    });
    const onOpenConflict = vi.fn();

    await handleMatchCommand(db, null, open(ROUND_1), {
      seedThreshold: SEED_THRESHOLD,
      onOpenConflict,
    });

    expect(onOpenConflict).toHaveBeenCalledOnce();
    expect(await rowsOf()).toHaveLength(1);
  });
});

describeIfDb('closeLogLostMatches (#186)', () => {
  const NOW = new Date('2026-09-20T12:00:00.000Z');
  const sweepFeed = () => new LogFeedMonitor(() => NOW.getTime() - HOUR_MS);

  it('closes a silent open round as log_lost at the last combat line, never at now()', async () => {
    const id = await insertOpenMatch(SERVER_ID, ROUND_1);
    await insertCombat(SERVER_ID, '2026-09-15T18:25:45.557Z');

    const closed = await closeLogLostMatches(db, {
      silenceMs: SILENCE_MS,
      feed: sweepFeed(),
      now: NOW,
    });

    expect(closed).toEqual([{ matchId: id, serverId: SERVER_ID }]);
    const [row] = await rowsOf();
    expect(row?.endedAt?.toISOString()).toBe('2026-09-15T18:25:45.557Z');
    expect(row?.endReason).toBe('log_lost');
    expect(row?.winner).toBeNull();
    expect(row?.durationSeconds).toBe(25 * 60 + 45);
  });

  it('takes the newest of the log-only events and the combat lines as the last evidence', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    await insertCombat(SERVER_ID, '2026-09-15T18:10:00.000Z');
    await insertEvent(SERVER_ID, 'ban.join_refused', '2026-09-15T19:30:00.000Z');
    await insertEvent(SERVER_ID, 'match.started', '2026-09-15T18:00:00.100Z');
    // An RCON-polled event proves the panel is alive, not that the log feed is.
    await insertEvent(SERVER_ID, 'rcon.players_polled', '2026-09-19T00:00:00.000Z');

    await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: sweepFeed(), now: NOW });

    const [row] = await rowsOf();
    expect(row?.endedAt?.toISOString()).toBe('2026-09-15T19:30:00.000Z');
    expect(row?.endReason).toBe('log_lost');
  });

  it('closes a round with no evidence at all at its own start', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);

    await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: sweepFeed(), now: NOW });

    const [row] = await rowsOf();
    expect(row?.endedAt?.toISOString()).toBe(ROUND_1);
    expect(row?.durationSeconds).toBe(0);
    expect(row?.endReason).toBe('log_lost');
  });

  it('leaves a round open while the log has spoken within the silence threshold', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    await insertCombat(SERVER_ID, new Date(NOW.getTime() - SILENCE_MS + HOUR_MS).toISOString());

    expect(
      await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: sweepFeed(), now: NOW }),
    ).toEqual([]);

    expect((await rowsOf())[0]?.endedAt).toBeNull();
  });

  it('does not close a seed-length round that is still being logged', async () => {
    // 14.7 h is the longest seed round seen; its lines keep arriving.
    await insertOpenMatch(SERVER_ID, '2026-09-20T00:00:00.000Z');
    await insertCombat(SERVER_ID, '2026-09-20T11:00:00.000Z');

    expect(
      await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: sweepFeed(), now: NOW }),
    ).toEqual([]);
  });

  it('judges each server by its own log and ignores closed rounds', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    await insertOpenMatch(OTHER_SERVER_ID, ROUND_1);
    await insertCombat(OTHER_SERVER_ID, '2026-09-20T11:30:00.000Z');
    await db.insert(matches).values({
      id: uuidv7(),
      serverId: OTHER_SERVER_ID,
      startedAt: new Date('2026-09-01T00:00:00.000Z'),
      endedAt: new Date('2026-09-01T01:00:00.000Z'),
      endReason: 'ended',
      durationSeconds: 3600,
    });

    const closed = await closeLogLostMatches(db, {
      silenceMs: SILENCE_MS,
      feed: sweepFeed(),
      now: NOW,
    });

    expect(closed.map((row) => row.serverId)).toEqual([SERVER_ID]);
    expect((await rowsOf(OTHER_SERVER_ID)).map((row) => row.endReason)).toEqual(['ended', null]);
  });

  it('is idempotent: a second sweep closes nothing', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);

    expect(
      await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: sweepFeed(), now: NOW }),
    ).toHaveLength(1);
    expect(
      await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: sweepFeed(), now: NOW }),
    ).toEqual([]);
  });

  it('keeps the round of a quiet server whose log feed still delivers lines', async () => {
    // Nothing parsed for the whole silence window (no kills, no match or ban lines), but the tail
    // keeps delivering engine lines: the server is alive, the round is live.
    await insertOpenMatch(SERVER_ID, ROUND_1);
    const feed = sweepFeed();
    feed.attach(SERVER_ID);
    feed.recordLine(SERVER_ID, new Date(NOW.getTime() - 30_000));

    expect(await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed, now: NOW })).toEqual([]);

    expect((await rowsOf())[0]?.endedAt).toBeNull();
  });

  it('closes the round of a dead feed whose tail only re-reads old lines, at the newest of them', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    await insertCombat(SERVER_ID, '2026-09-15T18:10:00.000Z');
    const feed = sweepFeed();
    feed.attach(SERVER_ID);
    feed.recordLine(SERVER_ID, new Date('2026-09-15T18:20:00.000Z'));
    feed.recordLine(SERVER_ID, new Date('2026-09-15T18:15:00.000Z'));

    const closed = await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed, now: NOW });

    expect(closed.map((row) => row.serverId)).toEqual([SERVER_ID]);
    const [row] = await rowsOf();
    expect(row?.endedAt?.toISOString()).toBe('2026-09-15T18:20:00.000Z');
    expect(row?.durationSeconds).toBe(20 * 60);
  });

  it("judges the feed per server: one live feed does not keep another server's round open", async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    await insertOpenMatch(OTHER_SERVER_ID, ROUND_1);
    const feed = sweepFeed();
    feed.recordLine(OTHER_SERVER_ID, new Date(NOW.getTime() - 1_000));

    const closed = await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed, now: NOW });

    expect(closed.map((row) => row.serverId)).toEqual([SERVER_ID]);
  });

  it("does not close a round before the process has read the server's log for the grace period", async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    const justStarted = new LogFeedMonitor(() => NOW.getTime() - 60_000);

    expect(
      await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: justStarted, now: NOW }),
    ).toEqual([]);
  });

  it('never ends a round in the future when a line carries a clock ahead of now', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    const feed = sweepFeed();
    feed.recordLine(SERVER_ID, new Date(NOW.getTime() + 2 * HOUR_MS));

    expect(await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed, now: NOW })).toEqual([]);
  });

  it('closes the round of a dead feed whose newest line carried a clock far ahead, at the time it was received', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    const receivedAt = NOW.getTime() - 30 * HOUR_MS;
    const feed = new LogFeedMonitor(() => receivedAt);
    feed.attach(SERVER_ID);
    feed.recordLine(SERVER_ID, new Date('2031-01-01T00:00:00.000Z'));

    const closed = await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed, now: NOW });

    expect(closed.map((row) => row.serverId)).toEqual([SERVER_ID]);
    const [row] = await rowsOf();
    expect(row?.endedAt?.toISOString()).toBe(new Date(receivedAt).toISOString());
  });

  it('lets the next round open after the sweep closed the lost one', async () => {
    await insertOpenMatch(SERVER_ID, ROUND_1);
    await closeLogLostMatches(db, { silenceMs: SILENCE_MS, feed: sweepFeed(), now: NOW });

    await applyCommand(open('2026-09-20T13:00:00.000Z'));

    const [lost, current] = await rowsOf();
    expect(lost?.endReason).toBe('log_lost');
    expect(current?.endedAt).toBeNull();
  });
});
