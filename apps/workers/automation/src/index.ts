import { createDatabaseClient } from '@squad/db';
import {
  createProgressGate,
  DEFAULT_ITERATION_ALLOWANCE_MS,
  startHeartbeat,
} from '@squad/shared-config';
import type { AutomationRuleInput } from '@squad/shared-types';
import { runMatch } from '@squad/shared-types';
import Redis from 'ioredis';
import pino from 'pino';
import { runDispatchLoop } from './dispatch.js';
import { BUILTIN_PLUGINS, loadPlugins } from './loader.js';
import { PluginRegistry } from './registry.js';
import {
  automationRconRequestId,
  createRunMatchDeps,
  loadEnabledAutomationRules,
  resolvePlayerFlags,
} from './rules/deps.js';
import { processAutomationEnvelope } from './rules/runtime.js';

/** How long the enabled-rules snapshot is reused before reloading from the DB. */
const RULES_CACHE_TTL_MS = 15_000;

const log = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: 'worker-automation' },
});

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    log.fatal(`${name} is required`);
    process.exit(1);
  }
  return value;
}

/**
 * Plugin/event-hook host worker (INT-4). Loads the compiled-in plugin set,
 * then runs a Redis-stream consumer that dispatches every EventEnvelope
 * (published by worker-log-ingest / worker-rcon) to plugins subscribed to
 * its kind. See `dispatch.ts` for the consumer loop and permission gate.
 */
async function main() {
  const db = createDatabaseClient(requiredEnv('DATABASE_URL'));
  const redis = new Redis(requiredEnv('REDIS_URL'), {
    maxRetriesPerRequest: null,
    // Fails a command during a Redis blip instead of hanging the loop. Above the
    // longest XREADGROUP BLOCK (<= 5 s), which the duplicated connections inherit.
    commandTimeout: 15_000,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(2000, 200 * 2 ** Math.min(times, 6)),
  });
  redis.on('error', (err: Error) => log.warn({ err: err.message }, 'redis error (will retry)'));
  redis.on('reconnecting', (delay: number) => log.info({ delay }, 'redis reconnecting'));

  const registry = new PluginRegistry();
  loadPlugins(registry, BUILTIN_PLUGINS);
  log.info({ plugins: registry.list().map((p) => p.id) }, 'plugins loaded');

  // AUTO-1 (#72): evaluate the trigger rules against each event. Enabled rules
  // are cached briefly so a busy event stream does not hammer the DB.
  let rulesCache: { at: number; rules: AutomationRuleInput[] } | null = null;
  const loadRules = async (): Promise<AutomationRuleInput[]> => {
    if (rulesCache && Date.now() - rulesCache.at < RULES_CACHE_TTL_MS) return rulesCache.rules;
    const rules = await loadEnabledAutomationRules(db);
    rulesCache = { at: Date.now(), rules };
    return rules;
  };
  const runtimeDeps = {
    loadRules,
    resolvePlayerFlags: (ref: { steamId64: string | null; eosId: string | null }) =>
      resolvePlayerFlags(db, ref),
    runMatch: (match: Parameters<typeof runMatch>[1], opts: { dryRun: boolean }, eventId: string) =>
      runMatch(
        createRunMatchDeps(db, redis, log, automationRconRequestId(eventId, match.ruleId)),
        match,
        opts,
      ),
    redis,
    log,
  };

  let stopped = false;
  // The loop polls `shouldStop` once per iteration, so a poll is proof of
  // progress; a loop wedged inside an iteration stops the beats and the key
  // ages out instead of reporting a healthy consumer.
  const loopProgress = createProgressGate({ staleAfterMs: DEFAULT_ITERATION_ALLOWANCE_MS });
  const dispatchLoop = runDispatchLoop({
    redis,
    registry,
    log,
    shouldStop: () => {
      loopProgress.markProgress();
      return stopped;
    },
    onEnvelope: (envelope) =>
      processAutomationEnvelope(runtimeDeps, envelope).then(() => undefined),
  }).catch((err) => {
    // The loop contains its own failures, so reaching this is a bug. Exit
    // rather than keep a heartbeat that reports a worker which no longer
    // consumes anything; the container restart policy brings it back (#1292).
    log.fatal({ err: (err as Error).message }, 'dispatch loop crashed; exiting');
    process.exit(1);
  });

  const stopHeartbeat = startHeartbeat({
    redis,
    name: 'automation',
    shouldPublish: loopProgress.shouldPublish,
    statusFn: () => `plugins=${registry.list().length}`,
    onError: (err) => log.warn({ err: err.message }, 'heartbeat publish failed'),
  });

  const shutdown = async (sig: NodeJS.Signals) => {
    if (stopped) return;
    stopped = true;
    log.info({ sig }, 'shutdown');
    stopHeartbeat();
    await dispatchLoop;
    await redis.quit().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', (sig) => void shutdown(sig));
  process.on('SIGTERM', (sig) => void shutdown(sig));

  log.info('worker-automation ready');
}

main().catch((err) => {
  log.fatal({ err: (err as Error).message }, 'fatal');
  process.exit(1);
});
