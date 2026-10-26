import type { AutomationNotifyChannel, AutomationRunStatus } from './automation.js';
import type { AutomationMatch } from './automation-engine.js';
import type { RconOperatorCommandName } from './rcon-commands.js';
import { RconNotDeliveredError } from './rcon-outcome.js';

/**
 * Action execution for automation rules. Turns an {@link AutomationMatch} into a side effect
 * (an RCON command enqueued onto worker-rcon's stream, or an admin notification) and records
 * the outcome as one `automation_runs` row plus one `audit_log` entry, both through injected
 * deps, so the same code runs in the worker and in the API dry-run.
 *
 * The dry-run guard is the single `if (opts.dryRun)` branch in {@link runMatch}: a dry-run
 * records a history row (`dry_run=true`) but NEVER enqueues a command or sends a notification.
 */

export interface RconDispatch {
  serverId: string;
  command: RconOperatorCommandName;
  args: string[];
}

export interface NotifyDispatch {
  message: string;
  channels: AutomationNotifyChannel[];
}

export interface AutomationRunDraft {
  ruleId: string;
  serverId: string | null;
  matched: Record<string, unknown>;
  actionResult: Record<string, unknown> | null;
  dryRun: boolean;
  status: AutomationRunStatus;
}

export interface AutomationAuditDraft {
  ruleId: string;
  serverId: string | null;
  dryRun: boolean;
  status: AutomationRunStatus;
  actionType: AutomationMatch['actionType'];
  intent: Record<string, unknown>;
}

export interface RunMatchDeps {
  /**
   * Hands the command to worker-rcon. Resolves once it was answered, may have run or is still in
   * flight; throws when it provably did not reach the game, was rejected by it or could not be
   * queued, so `runMatch` records the run as `failed`. A {@link RconNotDeliveredError} adds
   * `retryable` to the run's `actionResult`, which the worker's rule runtime reads to decide
   * whether the rule may fire again soon.
   */
  enqueueRcon: (dispatch: RconDispatch) => Promise<void>;
  notifyAdmin: (
    match: AutomationMatch,
    dispatch: NotifyDispatch,
  ) => Promise<{ delivered: boolean; detail?: unknown }>;
  recordRun: (draft: AutomationRunDraft) => Promise<void>;
  writeAudit: (draft: AutomationAuditDraft) => Promise<void>;
}

function resolveTarget(match: AutomationMatch): string | null {
  const player = match.player;
  if (!player) return null;
  return player.steamId64 ?? player.eosId ?? null;
}

/**
 * Resolves the concrete RCON dispatch (command + args) an rcon/kick/warn action
 * would perform, or `null` when the action is a `notify_admin` (handled
 * separately). Returns `{ error }` when the action cannot be built (e.g. a kick
 * with no resolvable target, or a rule with no server).
 */
function buildRconDispatch(
  match: AutomationMatch,
): { dispatch: RconDispatch } | { error: string } | null {
  if (match.serverId === null) return { error: 'no_server' };
  // eslint-disable-next-line @typescript-eslint/switch-exhaustiveness-check -- notify_admin never reaches RCON and an unknown action type must not dispatch
  switch (match.actionType) {
    case 'rcon_command': {
      return {
        dispatch: {
          serverId: match.serverId,
          command: match.action.command,
          args: match.action.args,
        },
      };
    }
    case 'kick': {
      const target = resolveTarget(match);
      if (!target) return { error: 'no_target' };
      return {
        dispatch: {
          serverId: match.serverId,
          command: 'AdminKick',
          args: [target, match.action.reason],
        },
      };
    }
    case 'warn': {
      const target = resolveTarget(match);
      if (!target) return { error: 'no_target' };
      return {
        dispatch: {
          serverId: match.serverId,
          command: 'AdminWarn',
          args: [target, match.action.message],
        },
      };
    }
    default:
      return null;
  }
}

function describeIntent(match: AutomationMatch): Record<string, unknown> {
  if (match.actionType === 'notify_admin') {
    return {
      kind: 'notify_admin',
      message: match.action.message,
      channels: match.action.channels,
    };
  }
  const built = buildRconDispatch(match);
  if (built && 'dispatch' in built) {
    return {
      kind: 'rcon',
      command: built.dispatch.command,
      args: built.dispatch.args,
      serverId: built.dispatch.serverId,
    };
  }
  return { kind: match.actionType, error: built?.error ?? 'unbuildable' };
}

/** Executes (or, for a dry-run, only simulates) one matched rule and persists its history row and audit entry; returns the recorded draft. */
export async function runMatch(
  deps: RunMatchDeps,
  match: AutomationMatch,
  opts: { dryRun: boolean },
): Promise<AutomationRunDraft> {
  const intent = describeIntent(match);

  let status: AutomationRunStatus;
  let actionResult: Record<string, unknown> | null;

  if (opts.dryRun) {
    // Dry-run guard: evaluate and record, but never touch RCON or the sink.
    status = 'matched';
    actionResult = { skipped: true, dryRun: true, intent };
  } else if (match.actionType === 'notify_admin') {
    try {
      const outcome = await deps.notifyAdmin(match, {
        message: match.action.message,
        channels: match.action.channels,
      });
      if (outcome.delivered) {
        status = 'executed';
        actionResult = { executed: true, intent, delivered: true, detail: outcome.detail };
      } else {
        // Nothing reached an operator, so the history must not claim it did.
        status = 'skipped';
        actionResult = {
          intent,
          reason: 'not_delivered',
          delivered: false,
          detail: outcome.detail,
        };
      }
    } catch (err) {
      status = 'failed';
      actionResult = { intent, error: err instanceof Error ? err.message : String(err) };
    }
  } else {
    const built = buildRconDispatch(match);
    if (!built || 'error' in built) {
      status = 'skipped';
      actionResult = { intent, reason: built?.error ?? 'unbuildable' };
    } else {
      try {
        await deps.enqueueRcon(built.dispatch);
        status = 'executed';
        actionResult = { executed: true, intent };
      } catch (err) {
        status = 'failed';
        actionResult = {
          intent,
          error: err instanceof Error ? err.message : String(err),
          // Only an undelivered command says whether a later attempt can behave differently.
          ...(err instanceof RconNotDeliveredError ? { retryable: err.retryable } : {}),
        };
      }
    }
  }

  const draft: AutomationRunDraft = {
    ruleId: match.ruleId,
    serverId: match.serverId,
    matched: match.matched,
    actionResult,
    dryRun: opts.dryRun,
    status,
  };
  await deps.recordRun(draft);
  await deps.writeAudit({
    ruleId: match.ruleId,
    serverId: match.serverId,
    dryRun: opts.dryRun,
    status,
    actionType: match.actionType,
    intent,
  });
  return draft;
}
