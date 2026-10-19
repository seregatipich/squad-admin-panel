import { BridgeClient } from '@squad/bridge-client';
import { BRIDGE_SOCKET_DISABLED, resolveBridgeSocket } from '@squad/shared-config';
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
    const socketPath = resolveBridgeSocket(process.env.BRIDGE_SOCKET, process.env.NODE_ENV);
    if (socketPath === BRIDGE_SOCKET_DISABLED) {
      log.warn('host bridge disabled: BRIDGE_SOCKET is unset outside production');
    }
    const bridge = new BridgeClient({
      socketPath,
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
