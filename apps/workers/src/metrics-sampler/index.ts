import { BridgeClient } from '@squad/bridge-client';
import { runWorker } from '@squad/worker-kit';
import { createRedisMemoryWatch } from './redis-memory.js';
import { createSampler } from './sampler.js';

/** Sampling period. */
const SAMPLER_INTERVAL_MS = 15_000;

runWorker({
  name: 'metrics-sampler',
  entrypoint: import.meta.url,
  redis: { logSource: 'worker' },
  // Guarantees a clean exit even if the graceful teardown stalls.
  shutdownWatchdogMs: 3_000,
  setup: ({ log, redis, diag }) => {
    const bridge = new BridgeClient({
      socketPath: process.env.BRIDGE_SOCKET ?? '/run/panel-host-bridge/bridge.sock',
      onLog: (message, meta) => log.debug({ src: 'bridge', ...meta }, message),
    });
    return {
      ticks: [
        {
          intervalMs: SAMPLER_INTERVAL_MS,
          run: createSampler({
            bridge,
            redis,
            log,
            checkRedisMemory: createRedisMemoryWatch({ redis, diag, log }),
          }),
          failureMessage: 'metrics sampling pass failed',
          // A bridge call that never answers must not keep the worker from becoming ready.
          firstRunFailure: 'log',
        },
      ],
      cleanup: () => bridge.close().catch(() => undefined),
    };
  },
});
