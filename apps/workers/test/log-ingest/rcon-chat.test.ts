import { setTimeout as sleep } from 'node:timers/promises';
import {
  automationRules,
  automationRuns,
  createDatabaseClient,
  players,
  serverSettings,
  servers,
} from '@squad/db';
import {
  RCON_CHAT_GROUP,
  type RconChatEntry,
  rconChatStream,
  rconCommandStream,
} from '@squad/shared-types';
import { and, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import { invalidateAutomationChatRules } from '../../src/log-ingest/automation/chat.js';
import { claimChatLine } from '../../src/log-ingest/chat/dedupe.js';
import { runRconChatConsumer } from '../../src/log-ingest/chat/rcon-chat.js';
import { startFakeRconWorker } from '../_shared/fake-rcon-worker.js';
import { waitFor } from '../_shared/wait-for.js';

/**
 * #2: `chat_keyword` automations never fired, because current Squad builds deliver chat only as
 * an RCON broadcast, which worker-rcon receives, while the handler lives in
 * worker-log-ingest and was called only from the log tail. This feeds chat
 * entries the way worker-rcon publishes them (`rcon:chat:<serverId>`) to a
 * real consumer with real Postgres and Redis, and checks the effects: an
 * `AdminWarn` in `rcon:commands:<id>` and an automation run; `!stats`,
 * `!rules` and `!report` cause no command.
 */

const DATABASE_URL = process.env.DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const redis = new Redis(REDIS_URL ?? 'redis://127.0.0.1:6379/3', {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});
const blocking = new Redis(REDIS_URL ?? 'redis://127.0.0.1:6379/3', {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

const SERVER_ID = uuidv7();
const PLAYER_ID = uuidv7();
const EOS = '0257a10186d9414496bf20d22d3860bb';
const STEAM = '76561198000002571';
const KEYWORD = `rconkw-${Date.now()}`;
let ruleId = '';
let stopping = false;
let loop: Promise<void> | undefined;
const log = { warn: vi.fn(), error: vi.fn() };
let failSelect = false;
/** The consumer's database: the real one, whose `select` throws while `failSelect` is set. */
const failingDb = new Proxy(db, {
  get(target, prop, receiver) {
    if (prop === 'select' && failSelect) throw new Error('select unavailable');
    return Reflect.get(target, prop, receiver);
  },
});

function entry(message: string, overrides: Partial<RconChatEntry> = {}): RconChatEntry {
  return {
    v: 1,
    ts: new Date().toISOString(),
    channel: 'ChatAll',
    eos_id: EOS,
    steam_id64: STEAM,
    player_name: 'Alpha Player',
    message,
    ...overrides,
  };
}

async function feed(serverId: string, chat: RconChatEntry): Promise<void> {
  await redis.xadd(rconChatStream(serverId), '*', 'entry', JSON.stringify(chat));
}

async function requests(serverId: string): Promise<{ command: string; args: string[] }[]> {
  const rows = (await redis.xrange(rconCommandStream(serverId), '-', '+')) as [string, string[]][];
  return rows.map(([, fields]) => JSON.parse(fields[fields.indexOf('request') + 1] as string));
}

async function clearCooldowns(): Promise<void> {
  const keys = (
    await Promise.all(
      [`chat:handled:${SERVER_ID}:*`, `automation:chat-cooldown:${ruleId}:*`].map((pattern) =>
        redis.keys(pattern),
      ),
    )
  ).flat();
  if (keys.length > 0) await redis.del(...keys);
}

beforeAll(async () => {
  if (!DATABASE_URL || !REDIS_URL) return;
  await redis.connect();
  await blocking.connect();
  await db
    .insert(servers)
    .values({ id: SERVER_ID, displayName: 'Chat feed server', slug: `chat-feed-${SERVER_ID}` });
  await db.insert(serverSettings).values({
    serverId: SERVER_ID,
    installPath: `/tmp/${SERVER_ID}`,
    gamePort: 7787,
    queryPort: 27165,
    beaconPort: 15000,
    rconPort: 21114,
  });
  await db.insert(players).values({
    id: PLAYER_ID,
    eosId: EOS,
    steamId64: BigInt(STEAM),
    canonicalName: 'Alpha Player',
    canonicalNameNormalized: 'alpha player',
  });
  const [rule] = await db
    .insert(automationRules)
    .values({
      serverId: SERVER_ID,
      name: `rcon-chat-${KEYWORD}`,
      conditionType: 'chat_keyword',
      condition: { keyword: KEYWORD },
      actionType: 'warn',
      action: { message: 'watch your language' },
      enabled: true,
    })
    .returning({ id: automationRules.id });
  ruleId = rule?.id as string;
  invalidateAutomationChatRules();

  // The streams exist before the reader's first look, so its groups start at
  // the end and only what the tests publish is delivered.
  await feed(SERVER_ID, entry('hello'));
  loop = runRconChatConsumer({ db: failingDb, redis, log }, blocking, () => stopping);
  await waitFor(async () => {
    const groups = (await redis.xinfo('GROUPS', rconChatStream(SERVER_ID))) as unknown[][];
    return groups.some((group) => group.includes(RCON_CHAT_GROUP));
  });
});

/**
 * Answers the replies the handlers queue, like worker-rcon: they wait for the result before the
 * chat entry is acknowledged.
 */
let rconWorkers: Array<ReturnType<typeof startFakeRconWorker>> = [];

beforeAll(() => {
  if (!DATABASE_URL || !REDIS_URL) return;
  rconWorkers = [startFakeRconWorker(redis, SERVER_ID)];
});

afterEach(async () => {
  if (!DATABASE_URL || !REDIS_URL) return;
  await db.delete(automationRuns).where(eq(automationRuns.ruleId, ruleId));
  await redis.del(rconCommandStream(SERVER_ID));
  await clearCooldowns();
});

afterAll(async () => {
  if (!DATABASE_URL || !REDIS_URL) return;
  stopping = true;
  await loop;
  await Promise.all(rconWorkers.map((worker) => worker.stop()));
  await db.delete(automationRules).where(eq(automationRules.id, ruleId));
  await db.delete(players).where(eq(players.id, PLAYER_ID));
  await db.delete(serverSettings).where(eq(serverSettings.serverId, SERVER_ID));
  await redis.del(rconChatStream(SERVER_ID));
  await db.delete(servers).where(eq(servers.id, SERVER_ID));
  await blocking.quit();
  await redis.quit();
  await db.$client.end();
});

describeIfDbAndRedis('chat received over RCON reaches the chat handlers (#2)', () => {
  it('fires a chat_keyword automation rule', async () => {
    await feed(SERVER_ID, entry(`well ${KEYWORD} indeed`));
    await waitFor(async () => (await requests(SERVER_ID)).length === 1);

    const [warn] = await requests(SERVER_ID);
    expect(warn).toMatchObject({ command: 'AdminWarn', args: [STEAM, 'watch your language'] });
    // The run row is written after the command is enqueued, so the warning
    // can be visible a moment before the row is.
    const loadRuns = () =>
      db
        .select()
        .from(automationRuns)
        .where(and(eq(automationRuns.ruleId, ruleId), eq(automationRuns.dryRun, false)));
    await waitFor(async () => (await loadRuns()).length === 1);
    expect((await loadRuns()).map((run) => run.status)).toEqual(['executed']);
  });

  it('sends no RCON command for !stats, !rules or !report and still fires chat_keyword', async () => {
    await feed(SERVER_ID, entry('!stats'));
    await feed(SERVER_ID, entry('!rules'));
    await feed(SERVER_ID, entry('!report BadGuyRcon hacking'));
    await feed(SERVER_ID, entry(`well ${KEYWORD} indeed`));
    await waitFor(async () => (await requests(SERVER_ID)).length >= 1);
    await sleep(500);
    expect(await requests(SERVER_ID)).toEqual([
      expect.objectContaining({ command: 'AdminWarn', args: [STEAM, 'watch your language'] }),
    ]);
  });

  it('handles a line once when an earlier delivery already claimed it', async () => {
    const chat = entry(`well ${KEYWORD} indeed`);
    // The earlier delivery claims the line before it reacts.
    expect(
      await claimChatLine(redis, SERVER_ID, {
        ts: chat.ts,
        channel: chat.channel,
        eosId: chat.eos_id,
        steamId64: chat.steam_id64,
        playerName: chat.player_name,
        message: chat.message,
      }),
    ).toBe(true);
    await feed(SERVER_ID, chat);
    await sleep(500);
    expect(await requests(SERVER_ID)).toHaveLength(0);
  });

  it('reports a repeat as already handled after the feed handled the line', async () => {
    const chat = entry(`well ${KEYWORD} indeed`);
    await feed(SERVER_ID, chat);
    await waitFor(async () => (await requests(SERVER_ID)).length === 1);
    expect(
      await claimChatLine(redis, SERVER_ID, {
        ts: new Date(Date.parse(chat.ts) + 1500).toISOString(),
        channel: chat.channel,
        eosId: chat.eos_id,
        steamId64: chat.steam_id64,
        playerName: chat.player_name,
        message: chat.message,
      }),
    ).toBe(false);
  });

  it('logs a failing automation handler and still acks the entry', async () => {
    invalidateAutomationChatRules();
    failSelect = true;
    try {
      await feed(SERVER_ID, entry(`well ${KEYWORD} indeed`));
      await waitFor(async () => log.error.mock.calls.length > 0);
    } finally {
      failSelect = false;
      invalidateAutomationChatRules();
    }
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: 'select unavailable', serverId: SERVER_ID }),
      'rcon chat automation handling failed',
    );
    await sleep(200);
    const pending = (await redis.xpending(rconChatStream(SERVER_ID), RCON_CHAT_GROUP)) as [number];
    expect(pending[0]).toBe(0);
  });

  it('ignores ordinary chat', async () => {
    await feed(SERVER_ID, entry('good game everyone'));
    await sleep(500);
    expect(await requests(SERVER_ID)).toHaveLength(0);
  });

  it('drops a malformed entry, keeps reading, and leaves nothing pending', async () => {
    await redis.xadd(rconChatStream(SERVER_ID), '*', 'entry', '{broken');
    await redis.xadd(rconChatStream(SERVER_ID), '*', 'entry', JSON.stringify({ v: 2 }));
    await feed(SERVER_ID, entry(`well ${KEYWORD} indeed`));
    await waitFor(async () => (await requests(SERVER_ID)).length === 1);
    await sleep(200);
    const pending = (await redis.xpending(rconChatStream(SERVER_ID), RCON_CHAT_GROUP)) as [number];
    expect(pending[0]).toBe(0);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ stream: rconChatStream(SERVER_ID) }),
      'malformed stream entry; acked without handling',
    );
  });
});
