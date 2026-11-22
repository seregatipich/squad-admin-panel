/**
 * The one Vitest config of `@squad/workers`: a test project per worker, named after
 * its directory, so each suite keeps the setup it ran with as a package of its own.
 *
 * Three shapes of suite:
 * - `plainWorker`: nothing beyond the repo `.env` defaults (`load-env.ts`).
 * - `ban-sync`: adds a Redis logical database per Vitest worker slot.
 * - `cloneDbWorker`: a global setup migrates one template database per run and
 *   project (`test/_shared/global-setup.ts`); every worker slot gets its own clone
 *   of it and its own Redis database, so the project's files run in parallel
 *   without sharing rows, streams or heartbeat keys. The shared
 *   `database-isolation.regression.test.ts` runs inside each of these projects.
 *
 * Projects do not inherit the root `test` options (no `extends: true`, whose merge
 * would concatenate `include` and `setupFiles`), so each one is spelled out below.
 *
 * Each worker is two projects: `<name>` runs the files that mock no module and leave no
 * process-wide state behind with `isolate: false`, so a Vitest worker imports the shared code
 * once instead of once per file; `<name>-isolated` runs the rest with a fresh module graph per
 * file (see `NODE_ISOLATION`). `--project '<name>*'` selects both.
 *
 * Coverage is global; per-worker thresholds are keyed by the worker's `src` glob.
 */
import { defineConfig, type TestProjectInlineConfiguration } from 'vitest/config';
import {
  listTestFiles,
  NODE_ISOLATION,
  partitionByIsolation,
} from '../../.config/vitest.shared.js';

// Every worker slot holds its own database clone, Redis database and connection
// pools, so the slot count is what a run costs the shared servers; CI lowers it
// through VITEST_MAX_FORKS when several packages run at once. It also stays at or
// below the seven Redis databases `redis-per-worker.ts` hands out.
const maxWorkers = Number(process.env.VITEST_MAX_FORKS) || 4;

const LOAD_ENV = 'test/_shared/load-env.ts';
const REDIS_PER_WORKER = 'test/_shared/redis-per-worker.ts';
const GLOBAL_SETUP = 'test/_shared/global-setup.ts';
const CLONE_PER_WORKER = '../../packages/db/test/helpers/clone-per-worker.ts';
const DATABASE_ISOLATION_TEST = 'test/_shared/database-isolation.regression.test.ts';

type ProjectTestOptions = NonNullable<TestProjectInlineConfiguration['test']>;

const ALL_TEST_FILES = listTestFiles(__dirname, ['dist/']);

/**
 * The projects running `test/<name>/` with the options every worker suite shares: one for the
 * files that may share a Vitest worker, one for the files that may not.
 *
 * @param name - The worker's directory under `src/` and `test/`.
 * @param options - Options added to (or replacing) the shared ones.
 * @param extraFiles - Package-relative files run in addition to `test/<name>/`.
 * @returns The inline project configurations; a set without files is left out. A worker whose
 *   options say `isolate: true` stays one project, so its files are never split across two.
 */
function workerProject(
  name: string,
  options: ProjectTestOptions,
  extraFiles: readonly string[] = [],
): TestProjectInlineConfiguration[] {
  const files = [
    ...ALL_TEST_FILES.filter((file) => file.startsWith(`test/${name}/`)),
    ...extraFiles,
  ];
  const { shared, isolated } =
    options.isolate === true
      ? { shared: files, isolated: [] }
      : partitionByIsolation(__dirname, files, NODE_ISOLATION);
  const project = (suffix: string, include: string[], isolate: boolean) => ({
    test: {
      name: `${name}${suffix}`,
      include,
      exclude: ['**/node_modules/**', '**/dist/**'],
      clearMocks: false,
      testTimeout: 40_000,
      isolate,
      ...options,
    },
  });
  return [project('', shared, false), project('-isolated', isolated, true)].filter(
    (candidate) => candidate.test.include.length > 0,
  );
}

/** A worker whose suite needs only the repo `.env` defaults. */
function plainWorker(name: string, options: ProjectTestOptions = {}) {
  return workerProject(name, { setupFiles: [LOAD_ENV], ...options });
}

/** A worker whose files run on per-slot clones of a migrated template database. */
function cloneDbWorker(name: string, options: ProjectTestOptions = {}) {
  return workerProject(
    name,
    {
      pool: 'forks',
      maxWorkers,
      globalSetup: [GLOBAL_SETUP],
      hookTimeout: 120_000,
      setupFiles: [LOAD_ENV, CLONE_PER_WORKER, REDIS_PER_WORKER],
      sequence: { concurrent: false },
      ...options,
    },
    [DATABASE_ISOLATION_TEST],
  );
}

/** Coverage options of the workers that enforce thresholds, per `src/<worker>/**` glob. */
const COVERAGE_THRESHOLDS = {
  'src/log-ingest/**': { lines: 31, functions: 68, branches: 74, statements: 31 },
  'src/metrics-sampler/**': { lines: 34, functions: 62, branches: 55, statements: 34 },
  'src/rcon/**': { lines: 85, functions: 68, branches: 77, statements: 85 },
};

export default defineConfig({
  test: {
    maxWorkers,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts', 'src/**/types.ts'],
      thresholds: COVERAGE_THRESHOLDS,
      reportsDirectory: './coverage',
    },
    projects: [
      // Package-wide checks such as test/worker-boundaries.test.ts.
      { test: { name: 'layout', include: ['test/*.test.ts'] } },
      ...plainWorker('audit-archiver'),
      ...cloneDbWorker('automation'),
      // Each worker slot gets its own Redis database: `contract.test.ts` and
      // `shutdown.regression.test.ts` both spawn the worker, which shares one
      // heartbeat key and one manual-queue stream across processes.
      ...workerProject('ban-sync', {
        pool: 'forks',
        maxWorkers,
        setupFiles: [LOAD_ENV, REDIS_PER_WORKER],
      }),
      // The integration files share one database: a tick enqueues a sync for
      // every active server, which races another file deleting its server.
      ...plainWorker('clan-priority-expirer', { fileParallelism: false, isolate: true }),
      ...plainWorker('config-sync'),
      ...plainWorker('diag-flush'),
      ...plainWorker('discord'),
      // `contract.test.ts` boots the real worker, whose startup partition tick
      // recreates the partitions `partition.test.ts` drops and asserts on; on
      // per-slot clones the two only meet one after another in the same slot.
      ...cloneDbWorker('event-partition'),
      ...plainWorker('leaderboard-aggregator'),
      ...cloneDbWorker('log-ingest', { testTimeout: 10_000 }),
      ...plainWorker('metrics-sampler', { testTimeout: 10_000 }),
      ...plainWorker('presence-daily'),
      ...cloneDbWorker('rcon', { testTimeout: 10_000 }),
      ...cloneDbWorker('role-expirer'),
      // `contract.test.ts` boots the real scheduler, whose startup tick dispatches
      // every due task in its database; on per-slot clones it never sees another
      // running file's tasks.
      ...cloneDbWorker('scheduler'),
      ...plainWorker('steam-refresh'),
    ],
  },
});
