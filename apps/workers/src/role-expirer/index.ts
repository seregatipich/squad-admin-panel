import { createWorkerLog, positiveIntEnv, runWorker } from '@squad/worker-kit';
import { createRoleExpiryDeps, runRoleExpiryTick } from './tick.js';

const log = createWorkerLog('role-expirer');

const TICK_INTERVAL_MS = positiveIntEnv('ROLE_EXPIRER_INTERVAL_MS', 60_000);

runWorker({
  name: 'role-expirer',
  log,
  entrypoint: import.meta.url,
  postgres: { drizzle: true },
  setup: ({ db, redis, diag }) => {
    const runtimeDeps = createRoleExpiryDeps(db, redis);
    return {
      ticks: [
        {
          intervalMs: TICK_INTERVAL_MS,
          failureMessage: 'role-expirer tick failed',
          run: async () => {
            const result = await runRoleExpiryTick({ ...runtimeDeps, diag });
            log.info(result, 'role-expirer tick');
          },
        },
      ],
    };
  },
});
