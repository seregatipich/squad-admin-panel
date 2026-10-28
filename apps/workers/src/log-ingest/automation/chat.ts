/**
 * AUTO-1 (#72) chat_keyword condition path.
 *
 * Chat is not published to the Redis event stream the automation worker reads,
 * so the `chat_keyword` condition is evaluated here, inline in worker-log-ingest
 * where chat lines are handled (called from `../index.ts`'s `onChat` and
 * `../chat/rcon-chat.ts`). Event-driven conditions (player_count,
 * time_of_day, player_flag) are evaluated in `worker-automation`.
 *
 * A matching rule executes its action through the shared, pure `runMatch`
 * (`@squad/shared-types`) — enqueuing an RCON command / warn / kick, or logging
 * a notify — and records the firing to `automation_runs` + `audit_log`.
 *
 * Each rule fires at most once per player per server within
 * `AUTOMATION_CHAT_COOLDOWN_SECONDS`: a player repeating the keyword must not
 * grow the append-only `audit_log` or flood worker-rcon's capped stream.
 */
import { appendAuditEntry, automationRules, automationRuns, type DatabaseClient } from '@squad/db';
import {
  type AutomationRunDraft,
  createInvalidActionReporter,
  dispatchRconCommand,
  evaluate,
  type InvalidActionLog,
  isRconDispatchUndelivered,
  type RunMatchDeps,
  runMatch,
  summarizeRconDispatch,
} from '@squad/shared-types';
import { and, eq } from 'drizzle-orm';
import { chatSenderIdentity } from '../chat/dedupe.js';
import type { ParsedChat } from '../parser/chat.js';

/**
 * Minimal redis surface for an RCON command: enqueue it onto worker-rcon's stream (`xadd`) and
 * read the stored result (`get`).
 */
export interface RconEnqueue {
  xadd(key: string, ...args: (string | number)[]): Promise<unknown>;
  get(key: string): Promise<string | null>;
}

/**
 * Redis surface for chat-triggered handlers: the RCON enqueue plus the
 * `SET NX EX` used to claim a per-player cooldown.
 */
export interface ChatRedis extends RconEnqueue {
  set(key: string, value: string, mode: 'EX', seconds: number, flag: 'NX'): Promise<unknown>;
}

/** How long an automation RCON command waits for worker-rcon's result before it counts as pending. */
const AUTOMATION_RCON_WAIT_MS = 2_500;

/** Minimum gap between two firings of one rule for one player on one server. */
const AUTOMATION_CHAT_COOLDOWN_SECONDS = 60;

/** How long the loaded rule set is reused before the next chat line reloads it. */
const AUTOMATION_CHAT_RULES_TTL_MS = 5_000;

type ChatKeywordRules = Awaited<ReturnType<typeof loadChatKeywordRules>>;

let cachedRules: { rules: ChatKeywordRules; loadedAt: number } | null = null;
let loadingRules: Promise<ChatKeywordRules> | null = null;

/** Drops the cached rule set so the next chat line reloads it from the database. */
export function invalidateAutomationChatRules(): void {
  cachedRules = null;
}

/**
 * Returns the enabled `chat_keyword` rules, reusing one load for
 * {@link AUTOMATION_CHAT_RULES_TTL_MS} so chat volume does not translate into
 * one `automation_rules` SELECT per line. Concurrent callers share one load.
 */
async function getChatKeywordRules(db: DatabaseClient): Promise<ChatKeywordRules> {
  if (cachedRules && Date.now() - cachedRules.loadedAt < AUTOMATION_CHAT_RULES_TTL_MS) {
    return cachedRules.rules;
  }
  loadingRules ??= loadChatKeywordRules(db)
    .then((rules) => {
      cachedRules = { rules, loadedAt: Date.now() };
      return rules;
    })
    .finally(() => {
      loadingRules = null;
    });
  return loadingRules;
}

async function loadChatKeywordRules(db: DatabaseClient) {
  const rows = await db
    .select()
    .from(automationRules)
    .where(
      and(eq(automationRules.enabled, true), eq(automationRules.conditionType, 'chat_keyword')),
    );
  return rows.map((row) => ({
    id: row.id,
    serverId: row.serverId,
    name: row.name,
    conditionType: row.conditionType,
    condition: row.condition,
    actionType: row.actionType,
    action: row.action,
    enabled: row.enabled,
  }));
}

/**
 * `redis === null` and `notify_admin` have no delivery path here; both throw so
 * `runMatch` records the run as `failed` instead of a false `executed`.
 */
function createDeps(db: DatabaseClient, redis: RconEnqueue | null): RunMatchDeps {
  return {
    enqueueRcon: async (dispatch) => {
      if (!redis) throw new Error('redis unavailable: RCON command not enqueued');
      const dispatched = summarizeRconDispatch(
        await dispatchRconCommand(
          redis,
          dispatch.serverId,
          { ...dispatch, source: 'worker:log-ingest:automation' },
          { waitMs: AUTOMATION_RCON_WAIT_MS },
        ),
      );
      if (isRconDispatchUndelivered(dispatched)) {
        throw new Error(`rcon command not delivered: ${dispatched}`);
      }
    },
    notifyAdmin: async () => {
      throw new Error('notify_admin has no delivery transport in worker-log-ingest');
    },
    recordRun: async (draft: AutomationRunDraft) => {
      await db.insert(automationRuns).values({
        ruleId: draft.ruleId,
        serverId: draft.serverId,
        matched: draft.matched,
        actionResult: draft.actionResult,
        dryRun: draft.dryRun,
        status: draft.status,
      });
    },
    writeAudit: async (draft) => {
      await appendAuditEntry(db, {
        actor: { kind: 'system', label: 'automation-chat' },
        actionType: 'automation_rule.fire',
        targetType: 'automation_rule',
        targetId: draft.ruleId,
        context: {
          serverId: draft.serverId,
          status: draft.status,
          actionType: draft.actionType,
          intent: draft.intent,
        },
      });
    },
  };
}

/** One throttle for the whole process: a rule with an invalid action is reported once per hour, not per chat line. */
const reportInvalidAction = createInvalidActionReporter();

/**
 * Evaluates the enabled `chat_keyword` rules against one chat line and fires
 * every match that is not on cooldown for this player
 * (`automation:chat-cooldown:<rule>:<server>:<player>`, claimed with
 * `SET NX EX`). A matched rule whose action no longer validates is skipped and
 * reported to `log`. Returns the recorded drafts (for tests). Never throws — a
 * failure is the caller's to log, matching the other `onChat` handlers.
 */
export async function handleAutomationChat(
  db: DatabaseClient,
  redis: ChatRedis | null,
  { serverId, chat, log }: { serverId: string; chat: ParsedChat; log: InvalidActionLog },
): Promise<AutomationRunDraft[]> {
  const rules = await getChatKeywordRules(db);
  if (rules.length === 0) return [];
  const matches = evaluate(
    {
      serverId,
      now: new Date(chat.ts),
      chatMessage: chat.message,
      player: {
        playerId: null,
        steamId64: chat.steamId64,
        eosId: chat.eosId,
        name: chat.playerName,
      },
    },
    rules,
    { onInvalidAction: (rule) => reportInvalidAction(log, rule) },
  );
  if (matches.length === 0) return [];
  const deps = createDeps(db, redis);
  const drafts: AutomationRunDraft[] = [];
  const identity = chatSenderIdentity(chat);
  for (const match of matches) {
    if (redis) {
      const cooldownKey = `automation:chat-cooldown:${match.ruleId}:${serverId}:${identity}`;
      const claimed = await redis.set(
        cooldownKey,
        '1',
        'EX',
        AUTOMATION_CHAT_COOLDOWN_SECONDS,
        'NX',
      );
      if (!claimed) continue;
    }
    drafts.push(await runMatch(deps, match, { dryRun: false }));
  }
  return drafts;
}
