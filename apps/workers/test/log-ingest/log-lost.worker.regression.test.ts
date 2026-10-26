// Regression for #186: the built worker-log-ingest process runs the log_lost sweep at start, so a
// round whose log feed died is closed without any later round opening.
import { type ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { combatEvents, createDatabaseClient, matches, servers } from '@squad/db';
import { BRIDGE_SOCKET_DISABLED } from '@squad/shared-config';
import { eq } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';

const ENTRY_PATH = path.resolve(import.meta.dirname, '../../dist/log-ingest/index.js');
const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const SERVER_ID = uuidv7();
const LIVE_SERVER_ID = uuidv7();

let child: ChildProcess | null = null;
let stderr = '';

function isRunning(proc: ChildProcess): boolean {
  return proc.exitCode === null && proc.signalCode === null;
}

beforeAll(async () => {
  await db.insert(servers).values([
    { id: SERVER_ID, displayName: 'Lost Log Server', slug: `lost-log-${SERVER_ID}` },
    { id: LIVE_SERVER_ID, displayName: 'Live Log Server', slug: `live-log-${LIVE_SERVER_ID}` },
  ]);
});

afterEach(async () => {
  const proc = child;
  child = null;
  if (!proc || !isRunning(proc)) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  proc.kill('SIGTERM');
  await Promise.race([exited, sleep(8_000)]);
  if (isRunning(proc)) proc.kill('SIGKILL');
});

afterAll(async () => {
  for (const serverId of [SERVER_ID, LIVE_SERVER_ID]) {
    await db.delete(combatEvents).where(eq(combatEvents.serverId, serverId));
    await db.delete(matches).where(eq(matches.serverId, serverId));
    await db.delete(servers).where(eq(servers.id, serverId));
  }
  await db.$client.end();
});

describeIfDbAndRedis('worker-log-ingest log_lost sweep', () => {
  it('closes the silent open round at its last combat line and leaves a freshly logged one open', async () => {
    const silentRound = uuidv7();
    const liveRound = uuidv7();
    const recent = new Date(Date.now() - 60 * 60 * 1000);
    await db.insert(matches).values([
      { id: silentRound, serverId: SERVER_ID, startedAt: new Date('2026-09-15T20:00:17Z') },
      { id: liveRound, serverId: LIVE_SERVER_ID, startedAt: new Date(recent.getTime() - 60_000) },
    ]);
    await db.insert(combatEvents).values([
      {
        eventType: 'damage',
        serverId: SERVER_ID,
        matchUuid: silentRound,
        occurredAt: new Date('2026-09-15T20:25:45.557Z'),
      },
      { eventType: 'damage', serverId: LIVE_SERVER_ID, matchUuid: liveRound, occurredAt: recent },
    ]);

    child = spawn('node', [ENTRY_PATH], {
      env: {
        ...process.env,
        DATABASE_URL,
        REDIS_URL,
        BRIDGE_SOCKET: BRIDGE_SOCKET_DISABLED,
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = `${stderr}${String(chunk)}`.slice(-4000);
    });

    const deadline = Date.now() + 30_000;
    let row = (await db.select().from(matches).where(eq(matches.id, silentRound)))[0];
    while (row?.endedAt === null && Date.now() < deadline) {
      if (!isRunning(child)) throw new Error(`worker exited early\n${stderr}`);
      await sleep(100);
      row = (await db.select().from(matches).where(eq(matches.id, silentRound)))[0];
    }

    expect(row?.endedAt?.toISOString(), stderr).toBe('2026-09-15T20:25:45.557Z');
    expect(row?.endReason).toBe('log_lost');
    expect(row?.durationSeconds).toBe(25 * 60 + 28);
    const [live] = await db.select().from(matches).where(eq(matches.id, liveRound));
    expect(live?.endedAt).toBeNull();
  }, 45_000);
});
