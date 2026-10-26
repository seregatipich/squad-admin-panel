import {
  appendAuditEntry,
  automationRules,
  automationRuns,
  type DatabaseClient,
  players,
} from '@squad/db';
import type {
  AutomationAuditDraft,
  AutomationMatch,
  AutomationRuleInput,
  AutomationRunDraft,
  NotifyDispatch,
  RunMatchDeps,
} from '@squad/shared-types';
import {
  dispatchRconCommand,
  isRconDispatchUndelivered,
  summarizeRconDispatch,
} from '@squad/shared-types';
import { eq, type SQL } from 'drizzle-orm';
import type Redis from 'ioredis';
import type { Logger } from 'pino';

const STEAM_ID64_PATTERN = /^\d{17}$/;

/** Loads the enabled automation rules the worker evaluates against events. */
export async function loadEnabledAutomationRules(
  db: DatabaseClient,
): Promise<AutomationRuleInput[]> {
  const rows = await db.select().from(automationRules).where(eq(automationRules.enabled, true));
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

/** How long an automation action waits for worker-rcon's result before it counts as in flight. */
const RCON_RESULT_WAIT_MS = 2_500;

/**
 * RCON request id of one rule's action fired by one event. Deterministic, so
 * when the event is redelivered after its firing (the dispatch loop's dedup
 * write or XACK failed) the re-sent command reuses the id and worker-rcon,
 * which runs a request id at most once, drops it instead of kicking or warning
 * the player twice.
 */
export function automationRconRequestId(eventId: string, ruleId: string): string {
  return `automation:${eventId}:${ruleId}`;
}

/** Appends one firing-history row to `automation_runs`. */
async function recordAutomationRun(db: DatabaseClient, draft: AutomationRunDraft): Promise<void> {
  await db.insert(automationRuns).values({
    ruleId: draft.ruleId,
    serverId: draft.serverId,
    matched: draft.matched,
    actionResult: draft.actionResult,
    dryRun: draft.dryRun,
    status: draft.status,
  });
}

/** Writes a system-actor audit entry for a rule firing. */
async function writeAutomationAuditEntry(
  db: DatabaseClient,
  draft: AutomationAuditDraft,
): Promise<void> {
  await appendAuditEntry(db, {
    actor: { kind: 'system', label: 'automation-worker' },
    actionType: draft.dryRun ? 'automation_rule.dry_run' : 'automation_rule.fire',
    targetType: 'automation_rule',
    targetId: draft.ruleId,
    context: {
      serverId: draft.serverId,
      status: draft.status,
      actionType: draft.actionType,
      intent: draft.intent,
    },
  });
}

/**
 * Derives the set of flags the `player_flag` condition can match against for a
 * connecting player, looked up by the SteamID64/EOS id in the event payload.
 * The flags are the player-state signals directly available on the `players`
 * row; an unknown player (no row) yields an empty set.
 */
export async function resolvePlayerFlags(
  db: DatabaseClient,
  ref: { steamId64: string | null; eosId: string | null },
): Promise<string[]> {
  const filters: SQL[] = [];
  // A payload value that is not a SteamID64 must not throw in BigInt() and
  // discard the whole envelope; it just stops being a lookup key.
  if (ref.steamId64 && STEAM_ID64_PATTERN.test(ref.steamId64)) {
    filters.push(eq(players.steamId64, BigInt(ref.steamId64)));
  }
  if (ref.eosId) filters.push(eq(players.eosId, ref.eosId));
  // Steam is tried before EOS, so a steam/eos conflict resolves to the same row every time.
  for (const filter of filters) {
    const rows = await db
      .select({
        steamEosConflict: players.steamEosConflict,
        roleId: players.roleId,
        roleExpiresAt: players.roleExpiresAt,
      })
      .from(players)
      .where(filter)
      .limit(1);
    const row = rows[0];
    if (!row) continue;
    const flags: string[] = [];
    if (row.steamEosConflict) flags.push('steam_eos_conflict');
    if (row.roleId) flags.push('has_role');
    if (row.roleExpiresAt && row.roleExpiresAt.getTime() < Date.now()) flags.push('role_expired');
    return flags;
  }
  return [];
}

/**
 * Builds the {@link RunMatchDeps} the pure `runMatch` executor calls to perform
 * an action and persist its outcome. `notify_admin` is delivered as a durable
 * `automation_runs` + `audit_log` record (surfaced in the panel's automation
 * history and audit log) plus a warn-level worker log line; external
 * email/web-push delivery is intentionally not wired here (see the AUTO-3 sink,
 * which would need extracting into a shared package — out of scope for #72).
 *
 * `enqueueRcon` waits for worker-rcon's result: a command dropped before the game (re-sent
 * once under a derived id), rejected by it or never queued throws, so `runMatch` records the run
 * as `failed` instead of `executed`; a command that was answered, may have run or is still in
 * flight after the wait is `executed`.
 *
 * @param rconRequestId request id for the RCON command this firing enqueues
 *   (see {@link automationRconRequestId}); a random one when omitted.
 */
export function createRunMatchDeps(
  db: DatabaseClient,
  redis: Pick<Redis, 'xadd' | 'get'>,
  log: Pick<Logger, 'warn'>,
  rconRequestId?: string,
): RunMatchDeps {
  return {
    enqueueRcon: async (dispatch) => {
      const dispatched = summarizeRconDispatch(
        await dispatchRconCommand(
          redis,
          dispatch.serverId,
          { command: dispatch.command, args: dispatch.args },
          {
            ...(rconRequestId === undefined ? {} : { requestId: rconRequestId }),
            waitMs: RCON_RESULT_WAIT_MS,
          },
        ),
      );
      if (isRconDispatchUndelivered(dispatched)) {
        throw new Error(`rcon command not delivered: ${dispatched}`);
      }
    },
    notifyAdmin: async (match: AutomationMatch, dispatch: NotifyDispatch) => {
      log.warn(
        { ruleId: match.ruleId, ruleName: match.ruleName, channels: dispatch.channels },
        `automation notify_admin: ${dispatch.message}`,
      );
      return { delivered: false, detail: { channels: dispatch.channels, via: 'audit_log' } };
    },
    recordRun: (draft) => recordAutomationRun(db, draft),
    writeAudit: (draft) => writeAutomationAuditEntry(db, draft),
  };
}
