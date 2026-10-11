import { BridgeClient } from '@squad/bridge-client';
import { createDiag } from '@squad/diag';
import {
  createGracefulShutdownController,
  createProgressGate,
  redisSinkStream,
  startHeartbeat,
  tickStaleAfterMs,
} from '@squad/shared-config';
import Redis from 'ioredis';
import pino, { multistream } from 'pino';
import { emitStarted, emitStopped } from './lifecycle.js';
import { createRedisMemoryWatch } from './redis-memory.js';
import { runSampler } from './sampler.js';

/** Sampling period; the sampler's own default, repeated here to size the heartbeat gate. */
const SAMPLER_INTERVAL_MS = 15_000;

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`fatal: ${name} is required`);
    process.exit(1);
  }
  return v;
}

async function main(): Promise<void> {
  const redis = new Redis(requiredEnv('REDIS_URL'), {
    maxRetriesPerRequest: null,
    // Fails a command during a Redis blip instead of hanging the tick. No
    // blocking reads on this client.
    commandTimeout: 5_000,
    enableReadyCheck: true,
    retryStrategy: (times: number) => Math.min(2000, 200 * 2 ** Math.min(times, 6)),
  });

  const log = pino(
    { level: process.env.LOG_LEVEL ?? 'info', base: { service: 'worker-metrics-sampler' } },
    multistream([
      { stream: process.stdout },
      { stream: redisSinkStream({ redis, defaultSource: 'worker' }) },
    ]),
  );

  redis.on('error', (err: Error) => log.warn({ err: err.message }, 'redis error (will retry)'));
  redis.on('reconnecting', (delay: number) => log.info({ delay }, 'redis reconnecting'));

  const bridge = new BridgeClient({
    socketPath: process.env.BRIDGE_SOCKET ?? '/run/panel-host-bridge/bridge.sock',
    onLog: (m, meta) => log.debug({ src: 'bridge', ...meta }, m),
  });

  // A sampler pass that never settles stops the beats, so the key ages out and
  // `worker.heartbeat_lost` fires instead of reporting a wedged sampler healthy.
  const samplerProgress = createProgressGate({
    staleAfterMs: tickStaleAfterMs(SAMPLER_INTERVAL_MS),
  });
  const stopHeartbeat = startHeartbeat({
    redis,
    name: 'metrics-sampler',
    shouldPublish: samplerProgress.shouldPublish,
    intervalMs: 5_000,
    onError: (err) => log.warn({ err: err.message }, 'heartbeat publish failed'),
  });

  const diag = createDiag({ redis, log });
  let stopSampler = () => {};
  const shutdown = createGracefulShutdownController({
    cleanup: async (sig) => {
      log.info({ sig }, 'shutdown');
      // Watchdog: guarantee a clean exit even if graceful teardown stalls.
      const forceExit = setTimeout(() => {
        log.warn('graceful shutdown timed out; forcing exit');
        process.exit(0);
      }, 3000);
      forceExit.unref();
      stopSampler();
      await emitStopped(diag, sig).catch(() => undefined);
      stopHeartbeat();
      await redis.quit().catch(() => undefined);
      await bridge.close().catch(() => undefined);
      clearTimeout(forceExit);
    },
    onError: (err) => log.error({ err: err.message }, 'shutdown failed'),
  });

  await emitStarted(diag);
  stopSampler = runSampler({
    bridge,
    redis,
    log,
    intervalMs: SAMPLER_INTERVAL_MS,
    checkRedisMemory: createRedisMemoryWatch({ redis, diag, log }),
    onTickSettled: samplerProgress.markProgress,
  });
  await shutdown.markReady();
}

main().catch((err) => {
  console.error('fatal:', err);
  process.exit(1);
});
