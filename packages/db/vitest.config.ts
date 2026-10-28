import { packageTestConfig } from '../../.config/vitest.shared.js';

// Every worker slot holds its own database clone and connection pools, so the slot count is what a
// run costs the Postgres connection budget; CI lowers it through VITEST_MAX_FORKS when several
// packages share one server.
const maxWorkers = Number(process.env.VITEST_MAX_FORKS) || 4;

export default packageTestConfig(
  { lines: 72, functions: 35, branches: 45, statements: 72 },
  {
    include: [
      '**/*.{test,spec}.?(c|m)[jt]s?(x)',
      '../../apps/workers/test/_shared/database-isolation.regression.test.ts',
    ],
    // Files run in parallel: the global setup migrates one template per run and every worker slot
    // works on its own clone of it, so files that run at the same time never share rows.
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/helpers/clone-per-worker.ts'],
    pool: 'forks',
    maxWorkers,
    hookTimeout: 120_000,
    testTimeout: 20_000,
    sequence: { concurrent: false },
  },
);
