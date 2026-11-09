// Parallel test files must not race on a shared DB + Redis: each isolated file gets its own worker database name
// and a Redis logical DB keyed by its pool slot (worker-setup.ts), and each integration test clones its own database
// (harness.ts). The worker database is cloned before the file loads only when the file names it; every other file
// defers the clone to ensureWorkerDatabase(). These invariants keep tests within a file sequential, provision and
// release the file-level resources, sweep interrupted-run orphans, and bound worker count so parallel clones do
// not exhaust Postgres connections.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import vitestConfig, { LEAKS } from '../vitest.config.js';
import { API_ROOT, listApiTestFiles } from '../vitest.test-sets.js';
import {
  sourceUsesWorkerDatabase,
  testDbUrl,
  testFileUsesWorkerDatabase,
  workerDatabaseName,
} from './integration/isolated-db.js';

const turboConfig = JSON.parse(
  readFileSync(new URL('../../../turbo.json', import.meta.url), 'utf8'),
) as { globalPassThroughEnv?: string[] };
const strykerConfig = JSON.parse(
  readFileSync(
    new URL('../../../packages/shared-config/stryker.config.json', import.meta.url),
    'utf8',
  ),
) as { concurrency?: number };

/** What every package must isolate, written out here so narrowing the config's own pattern fails. */
const MODULE_MOCKING = /vi\.(mock|doMock|unmock|resetModules|hoisted)\(/;

const cfg = (
  vitestConfig as {
    test?: {
      isolate?: boolean;
      sequence?: { concurrent?: boolean; hooks?: string };
      maxWorkers?: number;
      globalSetup?: string[];
      setupFiles?: string[];
      projects?: { test: { name: string; include: string[]; isolate: boolean } }[];
    };
  }
).test;

describe('vitest config invariants', () => {
  it('sequence.concurrent is false', () => {
    expect(cfg?.sequence?.concurrent).toBe(false);
  });

  it('keeps setup state isolated and releases its resources after file hooks', () => {
    expect(cfg?.isolate).toBe(true);
    expect(cfg?.sequence?.hooks).toBe('stack');
  });

  it('runs every file that mocks modules or is a known leak in the isolated project, and every file in exactly one project', () => {
    const projects = new Map(cfg?.projects?.map((project) => [project.test.name, project.test]));
    const shared = projects.get('shared');
    const isolated = projects.get('isolated');
    expect(shared?.isolate).toBe(false);
    expect(isolated?.isolate).toBe(true);

    const expectedIsolated = listApiTestFiles().filter(
      (file) =>
        LEAKS.includes(file) ||
        MODULE_MOCKING.test(readFileSync(path.join(API_ROOT, file), 'utf8')),
    );
    expect(expectedIsolated.length).toBeGreaterThan(0);
    expect(expectedIsolated.filter((file) => !isolated?.include.includes(file))).toEqual([]);
    expect([...(shared?.include ?? []), ...(isolated?.include ?? [])].sort()).toEqual(
      listApiTestFiles(),
    );
  });

  it('worker count is bounded to protect the connection budget', () => {
    const maxWorkers = cfg?.maxWorkers;
    expect(typeof maxWorkers).toBe('number');
    expect(maxWorkers).toBeGreaterThan(0);
    // Eight pool slots map onto the eight Redis logical DBs 8..15 one-to-one.
    expect(maxWorkers).toBeLessThanOrEqual(8);
  });

  it('forwards the local worker override through Turbo without changing cache keys', () => {
    expect(turboConfig.globalPassThroughEnv).toContain('VITEST_MAX_FORKS');
  });

  it('bounds mutation workers on a shared development machine', () => {
    expect(strykerConfig.concurrency).toBe(2);
  });

  it('provisions file-level isolation via setupFiles', () => {
    expect(cfg?.setupFiles).toContain('./test/integration/worker-setup.ts');
  });

  it('sweeps orphan test databases via globalSetup', () => {
    expect(cfg?.globalSetup).toContain('./test/integration/global-setup.ts');
  });
});

describe('worker database provisioning', () => {
  it('clones the worker database before a file that names DATABASE_URL loads', async () => {
    // This file names process.env.DATABASE_URL (here), so worker-setup.ts had
    // to clone the database both variables point at before collecting it.
    const name = workerDatabaseName();
    const workerUrl = process.env.TEST_DATABASE_URL;
    if (!name || !workerUrl) throw new Error('worker-setup.ts did not assign a worker database');
    expect(new URL(workerUrl).pathname).toBe(`/${name}`);
    expect(process.env.DATABASE_URL).toBe(workerUrl);

    const admin = postgres(testDbUrl, { max: 1, onnotice: () => undefined });
    try {
      const [row] = await admin<{ exists: boolean }[]>`
        SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = ${name}) AS exists`;
      expect(row?.exists).toBe(true);
    } finally {
      await admin.end();
    }
  });

  it('does not count a suite gated with describeIfDb as a use', () => {
    expect(
      sourceUsesWorkerDatabase(
        [
          "import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';",
          "import { buildIntegrationApp } from './integration/harness.js';",
          'const h = await buildIntegrationApp({ seedOwner: { steamId64: 1n } });',
        ].join('\n'),
      ),
    ).toBe(false);
    expect(sourceUsesWorkerDatabase('')).toBe(false);
  });

  it.each([
    ['a direct DATABASE_URL read', 'const dbUrl = process.env.DATABASE_URL;'],
    ['a TEST_DATABASE_URL read', "const url = process.env['TEST_DATABASE_URL'];"],
    ['hostDbUrl()', 'const sql = postgres(hostDbUrl());'],
    ['the reusePublicSchema harness', 'await buildIntegrationApp({ reusePublicSchema: true });'],
    [
      'a read next to the describeIfDb gate',
      [
        "import { describeIfDb } from '../../../packages/db/test/helpers/describe-if.js';",
        'beforeAll(() => { sql = postgres(process.env.DATABASE_URL!); });',
      ].join('\n'),
    ],
  ])('counts %s as a use', (_label, source) => {
    expect(sourceUsesWorkerDatabase(source)).toBe(true);
  });

  it('classifies test files by path and falls back to cloning when it cannot tell', () => {
    const here = fileURLToPath(import.meta.url);
    const lazyLifecycleSuite = fileURLToPath(
      new URL('./integration/worker-resource-cleanup.test.ts', import.meta.url),
    );

    expect(testFileUsesWorkerDatabase(here)).toBe(true);
    expect(testFileUsesWorkerDatabase(lazyLifecycleSuite)).toBe(false);
    expect(testFileUsesWorkerDatabase(undefined)).toBe(true);
    expect(testFileUsesWorkerDatabase(`${here}.missing`)).toBe(true);
  });
});
