import { createDatabaseClient, events, playerReports, players, servers } from '@squad/db';
import { eq, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDb } from '../../../../packages/db/test/helpers/describe-if.js';
import type { ParsedReport } from '../../src/log-ingest/parser/report.js';
import { handleReport } from '../../src/log-ingest/report/store.js';

/**
 * Atomicity of a new report's row and its `player_report` event, against real
 * Postgres. A trigger makes every `events` insert for this test's server fail,
 * which is the one failure that can strike between the two writes; the
 * `player_reports` row written first must then roll back with it.
 */

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');

const SERVER_ID = uuidv7();
const REPORTER_ID = uuidv7();
const REPORTER_EOS = 'cccccccccccccccccccccccccccccccc';
const FAILING_FUNCTION = `report_atomic_fail_${SERVER_ID.replaceAll('-', '')}`;

function makeReport(overrides: Partial<ParsedReport> = {}): ParsedReport {
  return {
    ts: new Date().toISOString(),
    tick: 100,
    channel: 'ChatAll',
    reporterEos: REPORTER_EOS,
    reporterSteam: null,
    reporterName: 'Atomic Reporter',
    targetRaw: 'BadGuy',
    body: 'is team killing at main',
    ...overrides,
  };
}

/** Makes every `events` insert for `SERVER_ID` raise, until {@link allowEventInserts}. */
async function failEventInserts(): Promise<void> {
  await db.execute(
    sql.raw(`
      CREATE OR REPLACE FUNCTION ${FAILING_FUNCTION}() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'events insert refused by the atomicity test';
      END;
      $$ LANGUAGE plpgsql`),
  );
  await db.execute(
    sql.raw(`
      CREATE TRIGGER ${FAILING_FUNCTION} BEFORE INSERT ON events
      FOR EACH ROW WHEN (NEW.server_id = '${SERVER_ID}')
      EXECUTE FUNCTION ${FAILING_FUNCTION}()`),
  );
}

async function allowEventInserts(): Promise<void> {
  await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${FAILING_FUNCTION} ON events`));
  await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${FAILING_FUNCTION}()`));
}

/** drizzle wraps the driver error in `Failed query`; the trigger's message is the cause. */
const REFUSED = { cause: { message: expect.stringMatching(/events insert refused/) } };

const reportRows = () =>
  db.select().from(playerReports).where(eq(playerReports.serverId, SERVER_ID));
const eventRows = () => db.select().from(events).where(eq(events.serverId, SERVER_ID));

beforeAll(async () => {
  if (!DATABASE_URL) return;
  await db.insert(servers).values({
    id: SERVER_ID,
    displayName: 'Report Atomicity Server',
    slug: `report-atomic-${SERVER_ID.slice(0, 8)}`,
  });
  await db.insert(players).values({
    id: REPORTER_ID,
    eosId: REPORTER_EOS,
    steamId64: null,
    canonicalName: 'Atomic Reporter',
    canonicalNameNormalized: 'atomic reporter',
  });
});

afterAll(async () => {
  if (!DATABASE_URL) return;
  await allowEventInserts();
  await db.delete(events).where(eq(events.serverId, SERVER_ID));
  await db.delete(playerReports).where(eq(playerReports.serverId, SERVER_ID));
  await db.delete(players).where(eq(players.id, REPORTER_ID));
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await db.$client.end();
});

beforeEach(async () => {
  if (!DATABASE_URL) return;
  await db.delete(events).where(eq(events.serverId, SERVER_ID));
  await db.delete(playerReports).where(eq(playerReports.serverId, SERVER_ID));
});

afterEach(async () => {
  if (!DATABASE_URL) return;
  await allowEventInserts();
});

describeIfDb('handleReport atomicity (real Postgres)', () => {
  // Regression: the report row and its event were two separate writes. A crash
  // between them left the row without an event, and the replay guard (row
  // exists) then skipped the line, so the event was never written.
  it('leaves neither the row nor the event behind when the event write fails', async () => {
    await failEventInserts();

    await expect(
      handleReport(db, null, { serverId: SERVER_ID, report: makeReport() }),
    ).rejects.toMatchObject(REFUSED);

    expect(await reportRows()).toEqual([]);
    expect(await eventRows()).toEqual([]);
  });

  it('writes the row and the event together once the failure is gone, on the replay of the same line', async () => {
    const report = makeReport();
    const redis = { publish: vi.fn().mockResolvedValue(1), xadd: vi.fn().mockResolvedValue('1-0') };

    await failEventInserts();
    await expect(handleReport(db, redis, { serverId: SERVER_ID, report })).rejects.toThrow();
    expect(redis.xadd).not.toHaveBeenCalled();
    expect(redis.publish).not.toHaveBeenCalled();

    await allowEventInserts();
    const result = await handleReport(db, redis, { serverId: SERVER_ID, report });

    expect(result.deduped).toBe(false);
    const rows = await reportRows();
    expect(rows.map((row) => row.id)).toEqual([result.reportId]);
    const written = await eventRows();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ kind: 'player_report', correlationId: result.reportId });
  });

  it('rolls the appended body back when the event of a repeated report fails', async () => {
    const first = await handleReport(db, null, {
      serverId: SERVER_ID,
      report: makeReport({ body: 'first line' }),
    });
    const eventsBefore = await eventRows();

    await failEventInserts();
    await expect(
      handleReport(db, null, { serverId: SERVER_ID, report: makeReport({ body: 'second line' }) }),
    ).rejects.toMatchObject(REFUSED);

    const rows = await reportRows();
    expect(rows.map((row) => ({ id: row.id, body: row.body }))).toEqual([
      { id: first.reportId, body: 'first line' },
    ]);
    expect(await eventRows()).toHaveLength(eventsBefore.length);
  });
});
