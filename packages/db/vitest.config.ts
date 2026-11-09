import {
  listTestFiles,
  NODE_ISOLATION,
  packageTestConfig,
  partitionByIsolation,
} from '../../.config/vitest.shared.js';

// Every worker slot holds its own database clone and connection pools, so the slot count is what a
// run costs the Postgres connection budget; CI lowers it through VITEST_MAX_FORKS when several
// packages share one server.
const maxWorkers = Number(process.env.VITEST_MAX_FORKS) || 4;

// The harness guard every database-backed package runs once (see the file's own header).
const FOREIGN_TEST = '../../apps/workers/test/_shared/database-isolation.regression.test.ts';

const { shared, isolated } = partitionByIsolation(
  __dirname,
  [...listTestFiles(__dirname), FOREIGN_TEST],
  NODE_ISOLATION,
);

export default packageTestConfig(
  { lines: 72, functions: 35, branches: 45, statements: 72 },
  {
    // Files run in parallel: the global setup migrates one template per run and every worker slot
    // works on its own clone of it, so files that run at the same time never share rows.
    globalSetup: ['./test/global-setup.ts'],
    setupFiles: ['./test/helpers/clone-per-worker.ts'],
    pool: 'forks',
    maxWorkers,
    hookTimeout: 120_000,
    testTimeout: 20_000,
    sequence: { concurrent: false },
    // Importing the schema and the drizzle migrator is a large part of every file's cost, so the
    // files that leave nothing behind share one module graph per worker slot. The shared project
    // keeps the name `db`: `database-isolation.regression.test.ts` derives its template name from it.
    projects: [
      { extends: true, test: { name: 'db', include: shared, isolate: false } },
      { extends: true, test: { name: 'db-isolated', include: isolated, isolate: true } },
    ],
  },
);
