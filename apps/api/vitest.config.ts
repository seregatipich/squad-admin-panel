import { packageTestConfig } from '../../.config/vitest.shared.js';

// Bounded worker count keeps parallel database clones within the Postgres
// connection budget; overridable via VITEST_MAX_FORKS so a memory-constrained
// CI runner can lower it. Capped at eight because each pool slot owns one of
// the eight Redis logical DBs 8..15, counted from the base DB of TEST_REDIS_URL
// (see workerRedisDatabase in isolated-db.ts).
const maxWorkers = Math.min(Number(process.env.VITEST_MAX_FORKS) || 4, 8);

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
  },
);
