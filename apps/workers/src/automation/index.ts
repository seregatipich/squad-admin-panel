import { DEFAULT_ITERATION_ALLOWANCE_MS } from '@squad/shared-config';
import type { AutomationRuleInput } from '@squad/shared-types';
import { createInvalidActionReporter, runMatch } from '@squad/shared-types';
import { runWorker } from '@squad/worker-kit';
import { runDispatchLoop } from './dispatch.js';
import {
  automationRconRequestId,
  createRunMatchDeps,
  loadEnabledAutomationRules,
  resolvePlayerFlags,
} from './rules/deps.js';
import { processAutomationEnvelope } from './rules/runtime.js';

/** How long the enabled-rules snapshot is reused before reloading from the DB. */
const RULES_CACHE_TTL_MS = 15_000;

/**
 * Automation worker: runs a Redis-stream consumer that hands every
 * EventEnvelope (published by worker-log-ingest / worker-rcon) to the AUTO-1
 * rule engine. See `dispatch.ts` for the consumer loop.
 */
runWorker({
  name: 'automation',
  entrypoint: import.meta.url,
  postgres: { service: true },
  // The consumer blocks on this client for up to a second; the timeout stays well above that.
  redis: { commandTimeoutMs: 15_000 },
  lifecycleDiag: false,
  setup: ({ log, db, redis }) => {
    // AUTO-1 (#72): evaluate the trigger rules against each event. Enabled rules
    // are cached briefly so a busy event stream does not hammer the DB.
    let rulesCache: { at: number; rules: AutomationRuleInput[] } | null = null;
    const loadRules = async (): Promise<AutomationRuleInput[]> => {
      if (rulesCache && Date.now() - rulesCache.at < RULES_CACHE_TTL_MS) return rulesCache.rules;
      const rules = await loadEnabledAutomationRules(db);
      rulesCache = { at: Date.now(), rules };
      return rules;
    };
    // `XREADGROUP ... BLOCK` holds its connection; on the shared client the heartbeat, the diag
    // emits and the rule engine's Redis calls would queue behind every blocking read.
    const consumerRedis = redis.duplicate();
    consumerRedis.on('error', (err: Error) =>
      log.warn({ err: err.message }, 'stream consumer redis error (will retry)'),
    );
    const reportInvalidAction = createInvalidActionReporter();
    const runtimeDeps = {
      loadRules,
      resolvePlayerFlags: (ref: { steamId64: string | null; eosId: string | null }) =>
        resolvePlayerFlags(db, ref),
      runMatch: (
        match: Parameters<typeof runMatch>[1],
        opts: { dryRun: boolean },
        eventId: string,
      ) =>
        runMatch(
          createRunMatchDeps(db, redis, log, automationRconRequestId(eventId, match.ruleId)),
          match,
          opts,
        ),
      redis,
      log,
      onInvalidAction: (rule: AutomationRuleInput) => reportInvalidAction(log, rule),
    };

    return {
      ticks: [],
      cleanup: async () => {
        await consumerRedis.quit().catch(() => undefined);
      },
      loops: [
        {
          name: 'dispatch',
          run: ({ shouldStop, markProgress }) =>
            runDispatchLoop({
              redis: consumerRedis,
              log,
              shouldStop,
              onIteration: markProgress,
              onEnvelope: (envelope) =>
                processAutomationEnvelope(runtimeDeps, envelope).then(() => undefined),
            }),
          staleAfterMs: DEFAULT_ITERATION_ALLOWANCE_MS,
        },
      ],
    };
  },
});
