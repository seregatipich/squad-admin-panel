import { combatEvents, createDatabaseClient, matches, servers } from '@squad/db';
import type { EventEnvelope } from '@squad/shared-types';
import { asc, eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import { CombatLookups } from '../../src/log-ingest/combat/lookups.js';
import { handleMatchCommand } from '../../src/log-ingest/match/store.js';
import { LogIngestor } from '../../src/log-ingest/parser/ingest.js';
import type { MatchCommand } from '../../src/log-ingest/parser/match.js';

/**
 * Regression for #191: Squad prints `Match State Changed` under both LogGameMode and
 * LogGameState a few milliseconds apart. Every round used to produce two `match.started`
 * and two `match.ended` events and two `matches` rows: a zero-second ghost holding the
 * layer and the real round with `layer = NULL`.
 *
 * Also covers the #186 cases of a re-attached ingestor that never saw the round start.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = uuidv7();
const SEED_THRESHOLD = 20;

const NEW_GAME =
  '[2026.09.15-15.37.50:900][100]LogWorld: Bringing World /Game/Maps/Narva/Gameplay_Layers/Narva_AAS_v1 up for play (max tick rate 50)';
const START_MODE =
  '[2026.09.15-15.37.50:981][110]LogGameMode: Display: Match State Changed from WaitingToStart to InProgress';
const START_STATE =
  '[2026.09.15-15.37.50:983][110]LogGameState: Match State Changed from WaitingToStart to InProgress';
const START_SAME_MS_STATE =
  '[2026.09.15-15.37.50:981][110]LogGameState: Match State Changed from WaitingToStart to InProgress';
const END_MODE =
  '[2026.09.15-16.06.20:701][900]LogGameMode: Display: Match State Changed from InProgress to WaitingPostMatch';
const END_STATE =
  '[2026.09.15-16.06.20:796][900]LogGameState: Match State Changed from InProgress to WaitingPostMatch';
const TICKETS_1 =
  '[2026.09.15-16.06.20:710][900]LogSquadGameEvents: Display: Team 1, 7th Brigade ( Russian Ground Forces ) has won the match with 120 Tickets on layer Narva AAS v1 (level Narva)!';

function rows() {
  return db
    .select()
    .from(matches)
    .where(eq(matches.serverId, SERVER_ID))
    .orderBy(asc(matches.startedAt));
}

/** Feeds raw lines through a fresh ingestor and applies the resulting match commands in order. */
async function drive(lines: string[]): Promise<EventEnvelope[]> {
  const commands: MatchCommand[] = [];
  const events: EventEnvelope[] = [];
  const ingestor = new LogIngestor({
    serverId: SERVER_ID,
    beaconPort: 15000,
    onMatch: (command) => commands.push(command),
  });
  for (const line of lines) events.push(...ingestor.ingest(line));
  await commands.reduce(
    (chain, command) =>
      chain.then(() =>
        handleMatchCommand(db, { get: async () => null }, command, {
          seedThreshold: SEED_THRESHOLD,
        }),
      ),
    Promise.resolve(),
  );
  return events;
}

beforeAll(async () => {
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Match State Dedupe Server',
    slug: `match-dedupe-${SERVER_ID.slice(0, 8)}`,
  });
});

afterAll(async () => {
  await db.delete(combatEvents).where(eq(combatEvents.serverId, SERVER_ID));
  await db.delete(matches).where(eq(matches.serverId, SERVER_ID));
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

beforeEach(async () => {
  await db.delete(combatEvents).where(eq(combatEvents.serverId, SERVER_ID));
  await db.delete(matches).where(eq(matches.serverId, SERVER_ID));
});

describeIfDb('match state lines printed under two categories (#191)', () => {
  it.each([
    ['LogGameMode first', [START_MODE, START_STATE, END_MODE, END_STATE]],
    ['LogGameState first', [START_STATE, START_MODE, END_STATE, END_MODE]],
  ])('%s: one row with the layer, one started and one ended event', async (_name, lines) => {
    const events = await drive([NEW_GAME, ...lines]);

    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      layer: 'Narva_AAS_v1',
      map: 'Narva',
      gameMode: 'AAS',
      endReason: 'ended',
    });
    expect(stored[0]?.durationSeconds).toBeGreaterThan(1700);
    expect(events.filter((event) => event.type === 'match.started')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'match.ended')).toHaveLength(1);
  });

  it('keeps the round when both start lines carry the same millisecond', async () => {
    await drive([NEW_GAME, START_MODE, START_SAME_MS_STATE, END_STATE]);

    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.layer).toBe('Narva_AAS_v1');
    expect(stored[0]?.durationSeconds).toBeGreaterThan(1700);
  });

  it.each([
    ['LogGameState', [START_STATE, END_STATE]],
    ['LogGameMode', [START_MODE, END_MODE]],
  ])('a build that logs only %s still produces one round', async (_name, lines) => {
    const events = await drive([NEW_GAME, ...lines]);

    expect(await rows()).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual(['match.started', 'match.ended']);
  });

  it('starts the sequence over after a new world', async () => {
    await drive([NEW_GAME, START_MODE, START_STATE, END_MODE, END_STATE]);
    await drive([
      '[2026.09.15-16.10.00:000][1]LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play (max tick rate 50)',
      '[2026.09.15-16.12.00:100][1]LogGameMode: Display: Match State Changed from WaitingToStart to InProgress',
      '[2026.09.15-16.12.00:102][1]LogGameState: Match State Changed from WaitingToStart to InProgress',
    ]);

    const stored = await rows();
    expect(stored.map((row) => row.layer)).toEqual(['Narva_AAS_v1', 'Harju_RAAS_v1']);
    expect(stored[1]?.endedAt).toBeNull();
  });

  it('does not store the human layer name of the ticket line as the layer', async () => {
    await drive([START_MODE, START_STATE, TICKETS_1, END_MODE, END_STATE]);

    const [row] = await rows();
    expect(row?.layer).toBeNull();
    expect(row?.team1Tickets).toBe(120);
  });

  it('writes the layer on close when the open row was created without one', async () => {
    await handleMatchCommand(
      db,
      null,
      {
        kind: 'open',
        serverId: SERVER_ID,
        startedAt: '2026-09-15T15:37:50.981Z',
        layer: null,
      },
      { seedThreshold: SEED_THRESHOLD },
    );

    await handleMatchCommand(
      db,
      null,
      {
        kind: 'close',
        serverId: SERVER_ID,
        startedAt: '2026-09-15T15:37:50.981Z',
        endedAt: '2026-09-15T16:06:20.701Z',
        team1Faction: null,
        team2Faction: null,
        team1Tickets: null,
        team2Tickets: null,
        winner: null,
        layer: 'Narva_AAS_v1',
      },
      { seedThreshold: SEED_THRESHOLD },
    );

    const [closed] = await rows();
    expect(closed).toMatchObject({ layer: 'Narva_AAS_v1', map: 'Narva', gameMode: 'AAS' });
  });

  it('reports an open dropped by the unique start index', async () => {
    const dropped: string[] = [];
    const command: MatchCommand = {
      kind: 'open',
      serverId: SERVER_ID,
      startedAt: '2026-09-15T15:37:50.981Z',
      layer: null,
    };
    const options = {
      seedThreshold: SEED_THRESHOLD,
      onOpenConflict: (opened: { startedAt: string }) => dropped.push(opened.startedAt),
    };
    await handleMatchCommand(db, null, command, options);
    await handleMatchCommand(db, null, command, options);

    expect(dropped).toEqual(['2026-09-15T15:37:50.981Z']);
  });
});

describeIfDb('an ingestor that lost the round start (#186)', () => {
  const OPEN_NEW_ROUND = [
    '[2026.09.15-17.00.00:000][1]LogWorld: Bringing World /Game/Maps/Harju/Gameplay_Layers/Harju_RAAS_v1 up for play (max tick rate 50)',
    '[2026.09.15-17.00.10:000][1]LogGameState: Match State Changed from WaitingToStart to InProgress',
  ];

  it('closes the open round when a re-attached ingestor sees its end line', async () => {
    await drive([NEW_GAME, START_MODE, START_STATE]);
    expect((await rows())[0]?.endedAt).toBeNull();

    await drive([END_MODE, END_STATE]);

    const [row] = await rows();
    expect(row?.endReason).toBe('ended');
    expect(row?.durationSeconds).toBeGreaterThan(1700);
  });

  it('does not close the live round on a replayed end line of the previous round', async () => {
    await drive([NEW_GAME, START_MODE, START_STATE, END_MODE, END_STATE]);
    await drive(OPEN_NEW_ROUND);

    // A re-attach replays the log tail, which still holds the previous round's end line.
    await drive([END_MODE, END_STATE]);

    const stored = await rows();
    expect(stored).toHaveLength(2);
    expect(stored[1]?.endedAt).toBeNull();
    expect(stored.every((row) => (row.durationSeconds ?? 0) >= 0)).toBe(true);
  });

  it('closes the open round on a server exit seen by a fresh ingestor', async () => {
    await drive([NEW_GAME, START_MODE, START_STATE]);

    await drive([
      '[2026.09.15-16.00.00:000][1]LogCore: FUnixPlatformMisc::RequestExit(bForce=false, ReturnCode=134)',
    ]);

    const [row] = await rows();
    expect(row?.endReason).toBe('server_crashed');
  });
});

describeIfDb('combat lines next to a round whose end was lost (#186)', () => {
  const T0 = new Date('2026-09-08T17:00:00.000Z');
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

  it('does not attach a line to an older open row once a newer round has ended', async () => {
    const [ghost] = await db
      .insert(matches)
      .values({ id: uuidv7(), serverId: SERVER_ID, startedAt: at(0) })
      .returning();
    await db.insert(matches).values({
      id: uuidv7(),
      serverId: SERVER_ID,
      startedAt: at(30),
      endedAt: at(60),
      endReason: 'ended',
      durationSeconds: 1800,
    });

    const lookups = new CombatLookups();

    expect(await lookups.matchId(db, SERVER_ID, at(45))).not.toBe(ghost?.id);
    expect(await lookups.matchId(db, SERVER_ID, at(90))).toBeNull();
    expect(await lookups.matchId(db, SERVER_ID, at(10))).toBe(ghost?.id);
  });
});
