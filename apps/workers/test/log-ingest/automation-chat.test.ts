import { auditLog, automationRules, automationRuns, createDatabaseClient } from '@squad/db';
import { rconCommandStream } from '@squad/shared-types';
import { and, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { describeIfDbAndRedis } from '../../../../packages/db/test/helpers/describe-if.js';
import {
  handleAutomationChat,
  invalidateAutomationChatRules,
} from '../../src/log-ingest/automation/chat.js';
import { parseChatLine } from '../../src/log-ingest/parser/chat.js';
import type { FakeRconAnswer } from '../_shared/fake-rcon-redis.js';
import { startFakeRconWorker } from '../_shared/fake-rcon-worker.js';

const DATABASE_URL = process.env.DATABASE_URL;

const db = createDatabaseClient(DATABASE_URL ?? 'postgres://unused/unused');
const redis = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/3', {
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

const log = { warn: vi.fn() };
const KEYWORD = `trg-${Date.now()}`;
const SERVER_ID = uuidv7();
let ruleId: string;

async function readRconRequests(serverId: string): Promise<{ command: string; args: string[] }[]> {
  const entries = (await redis.xrange(rconCommandStream(serverId), '-', '+')) as [
    string,
    string[],
  ][];
  return entries.map(([, fields]) => {
    const idx = fields.indexOf('request');
    return JSON.parse(fields[idx + 1]!);
  });
}

function chatLine(sender: string, text: string): string {
  return `[2026.04.23-11.30.20:485][123]LogSquad: ChatMessage: ${sender} : ChatAll : ${text}`;
}

beforeAll(async () => {
  const [row] = await db
    .insert(automationRules)
    .values({
      serverId: null,
      name: `chat-warn-${KEYWORD}`,
      conditionType: 'chat_keyword',
      condition: { keyword: KEYWORD },
      actionType: 'warn',
      action: { message: 'watch your language' },
      enabled: true,
    })
    .returning({ id: automationRules.id });
  ruleId = row?.id as string;
});

/** What the stand-in worker-rcon answers each queued command with; a test overrides it. */
let rconAnswer: (index: number) => FakeRconAnswer;
let rconWorker: ReturnType<typeof startFakeRconWorker>;

beforeEach(() => {
  rconAnswer = () => ({ ok: true, response: '' });
  rconWorker = startFakeRconWorker(redis, SERVER_ID, (index) => rconAnswer(index));
});

afterEach(async () => {
  await rconWorker.stop();
});

afterAll(async () => {
  const cooldownKeys = await redis.keys(`automation:chat-cooldown:${ruleId}:*`);
  if (cooldownKeys.length > 0) await redis.del(...cooldownKeys);
  if (ruleId) await db.delete(automationRules).where(eq(automationRules.id, ruleId));
  await redis.del(rconCommandStream(SERVER_ID)).catch(() => undefined);
  await redis.quit().catch(() => undefined);
});

describeIfDbAndRedis('handleAutomationChat (AUTO-1 chat_keyword)', () => {
  it('fires a matching chat_keyword rule: AdminWarn enqueued + run + audit', async () => {
    const chat = parseChatLine(chatLine('76561198012345678 Tester', `well ${KEYWORD} indeed`));
    expect(chat).not.toBeNull();

    const drafts = await handleAutomationChat(db, redis, {
      serverId: SERVER_ID,
      chat: chat as never,
      log,
    });
    expect(drafts.some((d) => d.ruleId === ruleId && d.status === 'executed')).toBe(true);

    const requests = await readRconRequests(SERVER_ID);
    const warn = requests.find((r) => r.command === 'AdminWarn');
    expect(warn).toBeDefined();
    expect(warn?.args[0]).toBe('76561198012345678');
    expect(warn?.args[1]).toBe('watch your language');

    const runs = await db
      .select()
      .from(automationRuns)
      .where(and(eq(automationRuns.ruleId, ruleId), eq(automationRuns.dryRun, false)));
    expect(runs.some((r) => r.status === 'executed')).toBe(true);

    const audits = await db.select().from(auditLog).where(eq(auditLog.targetId, ruleId));
    expect(audits.some((a) => a.actionType === 'automation_rule.fire')).toBe(true);
  });

  it('does not fire when the keyword is absent', async () => {
    await redis.del(rconCommandStream(SERVER_ID));
    const chat = parseChatLine(chatLine('76561198012345678 Tester', 'nothing to trigger here'));
    const drafts = await handleAutomationChat(db, redis, {
      serverId: SERVER_ID,
      chat: chat as never,
      log,
    });
    expect(drafts).toHaveLength(0);
    const requests = await readRconRequests(SERVER_ID);
    expect(requests).toHaveLength(0);
  });

  it('fires a rule at most once per player per cooldown window, however often the keyword is repeated (#62)', async () => {
    await redis.del(rconCommandStream(SERVER_ID));
    const chat = parseChatLine(chatLine('76561198012349999 Spammer', `${KEYWORD} ${KEYWORD}`));
    expect(chat).not.toBeNull();

    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(
        await handleAutomationChat(db, redis, { serverId: SERVER_ID, chat: chat as never, log }),
      );
    }

    expect(results[0]?.some((d) => d.ruleId === ruleId)).toBe(true);
    expect(results.slice(1).every((drafts) => drafts.length === 0)).toBe(true);
    const warns = (await readRconRequests(SERVER_ID)).filter(
      (r) => r.command === 'AdminWarn' && r.args[0] === '76561198012349999',
    );
    expect(warns).toHaveLength(1);
  });

  it('reuses the loaded rule set within the TTL and reloads after invalidation (#903)', async () => {
    const lateKeyword = `late-${Date.now()}`;
    const chat = parseChatLine(chatLine('76561198012340001 Cacher', `${lateKeyword} please`));
    const [late] = await db
      .insert(automationRules)
      .values({
        serverId: null,
        name: `chat-late-${lateKeyword}`,
        conditionType: 'chat_keyword',
        condition: { keyword: lateKeyword },
        actionType: 'warn',
        action: { message: 'late' },
        enabled: true,
      })
      .returning({ id: automationRules.id });
    try {
      const cached = await handleAutomationChat(db, redis, {
        serverId: SERVER_ID,
        chat: chat as never,
        log,
      });
      expect(cached).toHaveLength(0);

      invalidateAutomationChatRules();
      const reloaded = await handleAutomationChat(db, redis, {
        serverId: SERVER_ID,
        chat: chat as never,
        log,
      });
      expect(reloaded.some((d) => d.ruleId === late?.id)).toBe(true);
    } finally {
      const keys = await redis.keys(`automation:chat-cooldown:${late?.id}:*`);
      if (keys.length > 0) await redis.del(...keys);
      if (late) {
        await db.delete(automationRuns).where(eq(automationRuns.ruleId, late.id));
        await db.delete(automationRules).where(eq(automationRules.id, late.id));
      }
      invalidateAutomationChatRules();
    }
  });

  // #192: the run used to be recorded as `executed` as soon as the XADD succeeded.
  it.each([
    ['dropped as stale by worker-rcon', { ok: false, error: 'stale' } as const, 'not_sent'],
    [
      'rejected by the game',
      { ok: true, response: 'ERROR: Unable to find player with name or id (x)' } as const,
      'rejected',
    ],
  ])('records a failed run when the command was %s', async (_name, answer, label) => {
    rconAnswer = () => answer;
    const steam = `7656119801235${label === 'rejected' ? '1111' : '2222'}`;
    const chat = parseChatLine(chatLine(`${steam} Dropped`, `${KEYWORD} please`));

    const drafts = await handleAutomationChat(db, redis, {
      serverId: SERVER_ID,
      chat: chat as never,
      log,
    });

    const draft = drafts.find((d) => d.ruleId === ruleId);
    expect(draft?.status).toBe('failed');
    expect(draft?.actionResult).toMatchObject({
      error: `rcon command not delivered: ${label}`,
    });
  });

  it.each([
    ['answered without a known rejection', () => ({ ok: true, response: 'Warned' }) as const, '1'],
    ['timed out on the socket', () => ({ ok: false, error: 'rcon exec timeout' }) as const, '2'],
    ['met a closed socket', () => ({ ok: false, error: 'rcon socket closed' }) as const, '3'],
    ['was not answered by worker-rcon in time', () => null, '4'],
  ])(
    'records an executed run, not a failed one, when the command %s',
    async (_name, answer, suffix) => {
      rconAnswer = answer;
      const chat = parseChatLine(chatLine(`7656119801236000${suffix} Unsure`, `${KEYWORD} now`));

      const drafts = await handleAutomationChat(db, redis, {
        serverId: SERVER_ID,
        chat: chat as never,
        log,
      });

      expect(drafts.find((d) => d.ruleId === ruleId)?.status).toBe('executed');
    },
    15_000,
  );

  it('records one failed run, not one per repeated keyword, for a command the game rejects', async () => {
    rconAnswer = () => ({ ok: true, response: 'ERROR: Unable to parse argument' });
    const sender = '76561198012370001';
    const chat = parseChatLine(chatLine(`${sender} Repeater`, `${KEYWORD} again`));
    await redis.del(rconCommandStream(SERVER_ID));

    const statuses: string[] = [];
    for (let i = 0; i < 3; i++) {
      const drafts = await handleAutomationChat(db, redis, {
        serverId: SERVER_ID,
        chat: chat as never,
        log,
      });
      statuses.push(...drafts.map((d) => d.status));
    }

    expect(statuses).toEqual(['failed']);
    const warns = (await readRconRequests(SERVER_ID)).filter((r) => r.args[0] === sender);
    expect(warns).toHaveLength(1);
  });

  it('records a failed run, not executed, when Redis is unavailable (#904)', async () => {
    const chat = parseChatLine(chatLine('76561198012340002 NoRedis', `${KEYWORD} again`));
    const drafts = await handleAutomationChat(db, null, {
      serverId: SERVER_ID,
      chat: chat as never,
      log,
    });
    const draft = drafts.find((d) => d.ruleId === ruleId);
    expect(draft?.status).toBe('failed');
    expect(draft?.actionResult).toMatchObject({ error: expect.stringContaining('redis') });
  });

  // A rule saved with a display name before layer ids were required (#260) no longer parses.
  it('skips a matched rule whose action no longer validates and warns once, naming the rule (#260)', async () => {
    const staleKeyword = `stale-${Date.now()}`;
    const chat = parseChatLine(chatLine('76561198012340003 Stale', `${staleKeyword} now`));
    const [stale] = await db
      .insert(automationRules)
      .values({
        serverId: null,
        name: `chat-stale-${staleKeyword}`,
        conditionType: 'chat_keyword',
        condition: { keyword: staleKeyword },
        actionType: 'rcon_command',
        action: { command: 'AdminSetNextLayer', args: ['Narva RAAS v1'] },
        enabled: true,
      })
      .returning({ id: automationRules.id });
    log.warn.mockClear();
    try {
      invalidateAutomationChatRules();
      for (let i = 0; i < 3; i++) {
        const drafts = await handleAutomationChat(db, redis, {
          serverId: SERVER_ID,
          chat: chat as never,
          log,
        });
        expect(drafts.some((d) => d.ruleId === stale?.id)).toBe(false);
      }
      const warnings = log.warn.mock.calls.filter(
        ([fields]) => (fields as { ruleId?: string }).ruleId === stale?.id,
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]?.[0]).toMatchObject({
        issues: [expect.stringContaining('Squad layer id')],
      });
    } finally {
      if (stale) await db.delete(automationRules).where(eq(automationRules.id, stale.id));
      invalidateAutomationChatRules();
    }
  });
});
