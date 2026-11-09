/**
 * Invariants of the build and test toolchain that no single package's tests can see:
 *
 * - dependency policy (#48): `pnpm.overrides` are ranges, so `pnpm update` and Dependabot can
 *   still take a security fix, and the install-script allowlist lives where pnpm 9 reads it;
 *   the CI service containers run the image digests the stand deploys;
 * - the @squad/bridge package scripts skip only when Go is missing (or, for the tests, not
 *   Linux) and propagate a real Go failure, also under CI (#46, #120);
 * - the shared worker test code is a turbo input of the worker test tasks, so an edit there
 *   does not replay a stale cached result (#119);
 * - the worker test setup never invents a Redis, and every worker or package suite that opens
 *   its own Postgres or Redis connection is gated by describeIfDb / describeIfRedis, so a
 *   missing service skips locally and fails under CI (#120).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { REPOSITORY_ROOT, run, temporaryRoot } from './test-helpers/ops.ts';

function read(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), 'utf8');
}

describe('dependency policy', () => {
  const manifest = JSON.parse(read('package.json')) as {
    packageManager?: string;
    pnpm?: { overrides?: Record<string, string>; onlyBuiltDependencies?: string[] };
  };

  it('overrides dependencies with version ranges, never an exact version', () => {
    const exact = Object.entries(manifest.pnpm?.overrides ?? {}).filter(([, spec]) =>
      /^\d/.test(spec),
    );
    assert.deepEqual(exact, []);
  });

  it('keeps the install-script allowlist in package.json, where pnpm 9 reads it', () => {
    assert.match(manifest.packageManager ?? '', /^pnpm@9\./);
    assert.ok(Array.isArray(manifest.pnpm?.onlyBuiltDependencies));
    assert.doesNotMatch(
      read('pnpm-workspace.yaml'),
      /^\s*(onlyBuiltDependencies|neverBuiltDependencies|ignoredBuiltDependencies)\s*:/m,
    );
  });

  it('tests against the Postgres and Redis images the stand deploys', () => {
    // infrastructure/docker/compose.stand.yml takes both services from the base file it extends.
    const stand = (
      parse(read('infrastructure/docker/compose.base.yml'), { maxAliasCount: -1 }) as {
        services: Record<string, { image: string }>;
      }
    ).services;
    const ci = parse(read('.github/workflows/ci.yml')) as {
      jobs: Record<string, { services?: Record<string, { image: string }> }>;
    };
    const serviceImages = Object.values(ci.jobs).flatMap((job) =>
      Object.entries(job.services ?? {}),
    );
    assert.ok(serviceImages.length > 0);
    for (const [name, service] of serviceImages) {
      assert.equal(service.image, stand[name]?.image, name);
    }
  });
});

describe('database migrator script', () => {
  it('builds every workspace package migrate.ts imports, so a fresh checkout migrates without a prior build', () => {
    const imported = [
      ...read('packages/db/src/migrate.ts').matchAll(/from '(@squad\/[a-z-]+)'/g),
    ].map((match) => match[1]);
    const script: string = JSON.parse(read('packages/db/package.json')).scripts.migrate;
    assert.ok(imported.length > 0, 'migrate.ts imports a workspace package');
    for (const name of imported) {
      assert.match(
        script,
        new RegExp(`--filter ${name}\\.\\.\\. build( |$)`),
        `${name} and its dependencies are built first`,
      );
    }
  });
});

describe('@squad/bridge package scripts', () => {
  const scripts = (
    JSON.parse(read('apps/bridge/package.json')) as { scripts: Record<string, string> }
  ).scripts;

  /** A PATH directory holding only `sh` and, when given, a `go` stand-in. */
  function goPath(goBody: string | null): string {
    const directory = path.join(temporaryRoot('squad-bridge-go'), 'bin');
    mkdirSync(directory, { recursive: true });
    symlinkSync('/bin/sh', path.join(directory, 'sh'));
    // `#!/bin/sh`, not `env bash`: the PATH holds nothing to look bash up in.
    if (goBody !== null)
      writeFileSync(path.join(directory, 'go'), `#!/bin/sh\n${goBody}\n`, { mode: 0o755 });
    return directory;
  }

  function runScript(name: string, pathDirectory: string, ci: boolean) {
    const command = scripts[name];
    assert.ok(command, `no ${name} script`);
    // Nothing but the stand-ins: a host Go in /usr/bin must not answer for a missing one.
    return run('/bin/sh', ['-c', command], {
      cwd: path.join(REPOSITORY_ROOT, 'apps/bridge'),
      env: { PATH: pathDirectory, CI: ci ? 'true' : '' },
    });
  }

  const failingLinuxGo = 'if [ "$1" = env ]; then echo linux; exit 0; fi\nexit 1';
  const darwinGo = 'if [ "$1" = env ]; then echo darwin; exit 0; fi\nexit 1';

  it('fails every script when go itself fails', () => {
    const directory = goPath(failingLinuxGo);
    for (const name of ['build', 'typecheck', 'test', 'test:unit', 'lint']) {
      assert.notEqual(runScript(name, directory, false).status, 0, name);
    }
  });

  it('skips build, typecheck and test:unit when go is not on PATH, but not under CI', () => {
    const directory = goPath(null);
    for (const name of ['build', 'typecheck', 'test:unit']) {
      assert.equal(runScript(name, directory, false).status, 0, name);
    }
    const underCi = runScript('test:unit', directory, true);
    assert.notEqual(underCi.status, 0);
    assert.match(underCi.stderr, /CI is set: refusing to skip/);
  });

  it('skips test:unit on a non-Linux go, but not under CI', () => {
    const directory = goPath(darwinGo);
    assert.equal(runScript('test:unit', directory, false).status, 0);
    assert.notEqual(runScript('test:unit', directory, true).status, 0);
  });
});

describe('worker test infrastructure', () => {
  const SHARED = 'apps/workers/test/_shared';

  it(
    'hashes the shared worker test code into the worker test task',
    {
      skip:
        !existsSync(path.join(REPOSITORY_ROOT, 'node_modules/.bin/turbo')) &&
        'turbo is not installed',
    },
    () => {
      const worker = '@squad/workers';
      const contract = path.join(REPOSITORY_ROOT, SHARED, 'contract.ts');
      const original = readFileSync(contract, 'utf8');
      const hash = (): string => {
        const result = run(path.join(REPOSITORY_ROOT, 'node_modules/.bin/turbo'), [
          'run',
          'test',
          `--filter=${worker}`,
          '--dry=json',
        ]);
        assert.equal(result.status, 0, result.stderr);
        const plan = JSON.parse(result.stdout) as { tasks: { taskId: string; hash: string }[] };
        const task = plan.tasks.find((entry) => entry.taskId === `${worker}#test`);
        assert.ok(task, `turbo planned no ${worker}#test`);
        return task.hash;
      };
      const before = hash();
      try {
        appendFileSync(contract, '\n// turbo input probe\n');
        assert.notEqual(hash(), before);
      } finally {
        writeFileSync(contract, original);
      }
      assert.equal(hash(), before);
    },
  );

  /** Runs the worker vitest setup files in a fresh process and returns the Redis variables they leave. */
  function redisAfterSetup(env: Record<string, string>): Record<string, string | null> {
    const probe = path.join(temporaryRoot('squad-worker-setup'), 'probe.mts');
    writeFileSync(
      probe,
      [
        `await import(${JSON.stringify(path.join(REPOSITORY_ROOT, SHARED, 'load-env.ts'))});`,
        `await import(${JSON.stringify(path.join(REPOSITORY_ROOT, SHARED, 'redis-per-worker.ts'))});`,
        'console.log(JSON.stringify({',
        '  REDIS_URL: process.env.REDIS_URL ?? null,',
        '  TEST_REDIS_URL: process.env.TEST_REDIS_URL ?? null,',
        '  TEST_REDIS_DB: process.env.TEST_REDIS_DB ?? null,',
        '}));',
      ].join('\n'),
    );
    // Only PATH plus what the case sets, so the caller's own REDIS_URL cannot leak in.
    const result = spawnSync(path.join(REPOSITORY_ROOT, 'node_modules/.bin/tsx'), [probe], {
      cwd: REPOSITORY_ROOT,
      env: { PATH: process.env.PATH ?? '', ...env },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout.trim().split('\n').pop() ?? '{}');
  }

  it('leaves REDIS_URL unset without a configured Redis, also under CI, so describeIfRedis decides', () => {
    const unset = { REDIS_URL: null, TEST_REDIS_URL: null, TEST_REDIS_DB: null };
    assert.deepEqual(redisAfterSetup({}), unset);
    assert.deepEqual(redisAfterSetup({ CI: 'true' }), unset);
  });

  it('gives a configured Redis the logical database of the Vitest worker slot', () => {
    assert.deepEqual(
      redisAfterSetup({ REDIS_URL: 'redis://:secret@10.0.0.5:6380/0', VITEST_POOL_ID: '3' }),
      {
        REDIS_URL: 'redis://:secret@10.0.0.5:6380/3',
        TEST_REDIS_URL: 'redis://:secret@10.0.0.5:6380/3',
        TEST_REDIS_DB: '3',
      },
    );
    // Slots beyond the seven worker databases wrap; TEST_REDIS_URL wins as the base.
    const wrapped = redisAfterSetup({ REDIS_URL: 'redis://127.0.0.1:6379', VITEST_POOL_ID: '9' });
    assert.equal(wrapped.REDIS_URL, 'redis://127.0.0.1:6379/2');
    const preferred = redisAfterSetup({
      REDIS_URL: 'redis://127.0.0.1:6379/0',
      TEST_REDIS_URL: 'redis://127.0.0.1:6400/15',
      VITEST_POOL_ID: '1',
    });
    assert.equal(preferred.REDIS_URL, 'redis://127.0.0.1:6400/1');
  });

  it('gates every worker and package suite that opens its own Postgres or Redis connection', () => {
    // contract.test.ts files are gated by their shared harness; helpers and global setup are no suites.
    const testFiles = (directory: string): string[] =>
      readdirSync(directory).flatMap((entry) => {
        if (['node_modules', 'dist', 'helpers'].includes(entry)) return [];
        const file = path.join(directory, entry);
        if (statSync(file).isDirectory()) return testFiles(file);
        return entry.endsWith('.test.ts') && entry !== 'contract.test.ts' ? [file] : [];
      });
    const directories = [
      path.join(REPOSITORY_ROOT, 'apps/workers/test'),
      ...readdirSync(path.join(REPOSITORY_ROOT, 'packages')).map((name) =>
        path.join(REPOSITORY_ROOT, 'packages', name, 'test'),
      ),
    ].filter((directory) => existsSync(directory));
    assert.ok(directories.some((directory) => directory.endsWith('apps/workers/test')));
    assert.ok(directories.some((directory) => directory.endsWith('packages/db/test')));

    const ungated = directories
      .flatMap(testFiles)
      .filter((file) => {
        const source = readFileSync(file, 'utf8');
        return (
          /new (?:Redis|IORedis)\(|createDatabaseClient\(|\bpostgres\(/.test(source) &&
          !/describe-if(?:\.js)?['"]/.test(source)
        );
      })
      .map((file) => path.relative(REPOSITORY_ROOT, file));
    assert.deepEqual(ungated, []);
  });
});
