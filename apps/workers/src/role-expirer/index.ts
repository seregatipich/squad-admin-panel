import { createWorkerLog, positiveIntEnv, runWorker } from '@squad/worker-kit';
import { createRoleExpiryReminderDeps, runRoleExpiryReminderTick } from './reminders.js';
import { createRoleExpiryDeps, runRoleExpiryTick } from './tick.js';

const log = createWorkerLog('role-expirer');

const TICK_INTERVAL_MS = positiveIntEnv('ROLE_EXPIRER_INTERVAL_MS', 60_000);
/** Daily VIPSUB-4 reminder pass — window crossings fire at most once, so once a day is enough. */
const REMINDER_INTERVAL_MS = positiveIntEnv('ROLE_EXPIRY_REMINDER_INTERVAL_MS', 86_400_000);

runWorker({
  name: 'role-expirer',
  log,
  entrypoint: import.meta.url,
  postgres: { drizzle: true },
  setup: ({ db, redis, diag }) => {
    const runtimeDeps = createRoleExpiryDeps(db, redis);
    const reminderDeps = createRoleExpiryReminderDeps(db, redis);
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
        {
          intervalMs: REMINDER_INTERVAL_MS,
          failureMessage: 'role-expirer reminder tick failed',
          firstRunFailure: 'log',
          run: async () => {
            const result = await runRoleExpiryReminderTick({ ...reminderDeps, diag });
            log.info(result, 'role-expirer reminder tick');
          },
        },
      ],
    };
  },
});
