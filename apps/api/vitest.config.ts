import {
  NODE_ISOLATION,
  packageTestConfig,
  partitionByIsolation,
} from '../../.config/vitest.shared.js';
import { API_ROOT, listApiTestFiles } from './vitest.test-sets.js';

// Bounded worker count keeps parallel database clones within the Postgres
// connection budget; overridable via VITEST_MAX_FORKS so a memory-constrained
// CI runner can lower it. Capped at eight because each pool slot owns one of
// the eight Redis logical DBs 8..15, counted from the base DB of TEST_REDIS_URL
// (see workerRedisDatabase in isolated-db.ts).
const maxWorkers = Math.min(Number(process.env.VITEST_MAX_FORKS) || 4, 8);

/**
 * Files that pass alone but fail when they share a worker, although `NODE_ISOLATION` misses them.
 * - `alt-candidates.test.ts`: its EXPLAIN assertion on `player_ip_history_ip_idx` failed in one of
 *   two runs in a shared worker and always passes alone (suspected cause: planner statistics).
 * - `database-plugin.test.ts`: asserts the privileged-role warning, which `warnIfPrivilegedRole`
 *   logs once per process and role, so any earlier file of the worker that created a database
 *   client has already used it up.
 */
export const LEAKS = ['test/integration/alt-candidates.test.ts', 'test/database-plugin.test.ts'];

const { shared, isolated } = partitionByIsolation(
  API_ROOT,
  listApiTestFiles(),
  NODE_ISOLATION,
  LEAKS,
);

// Importing the application and its schema is half of every file's cost, so the files that
// leave nothing behind share one module graph per worker (`isolate: false`) and only the rest
// pay for a fresh one. The projects inherit everything else from the root options below.
export default packageTestConfig(
  { lines: 70, functions: 70, branches: 60, statements: 70 },
  {
    exclude: ['**/node_modules/**', '**/dist/**', 'test/e2e/**'],
    globalSetup: ['./test/integration/global-setup.ts'],
    setupFiles: ['./test/integration/worker-setup.ts'],
    hookTimeout: 120_000,
    isolate: true,
    sequence: { concurrent: false, hooks: 'stack' },
    pool: 'forks',
    maxWorkers,
    projects: [
      { extends: true, test: { name: 'shared', include: shared, isolate: false } },
      { extends: true, test: { name: 'isolated', include: isolated, isolate: true } },
    ],
  },
);
