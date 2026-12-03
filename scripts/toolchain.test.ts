/**
 * Invariants of the build and test toolchain that no single package's tests can see:
 *
 * - dependency policy (#48): `pnpm.overrides` are ranges, so `pnpm update` and Dependabot can
 *   still take a security fix, and the install-script allowlist lives where pnpm 9 reads it;
 * - the panel is a frontend: it has no backend of its own (garnison-backend is a separate
 *   project), so the workspace holds the web app and shared packages only, and CI starts no
 *   database service.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { parse } from 'yaml';
import { REPOSITORY_ROOT } from './test-helpers/ops.ts';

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
});

describe('a frontend-only workspace', () => {
  it('holds the web app as its only application', () => {
    assert.deepEqual(readdirSync(path.join(REPOSITORY_ROOT, 'apps')), ['web']);
  });

  it('has no package that talks to Postgres, Redis or the host bridge', () => {
    const backendDependencies = /^(postgres|pg|ioredis|redis|drizzle-orm|drizzle-kit|bullmq)$/;
    const manifests = [
      'package.json',
      'apps/web/package.json',
      ...readdirSync(path.join(REPOSITORY_ROOT, 'packages')).map(
        (name) => `packages/${name}/package.json`,
      ),
    ];
    const offenders = manifests.flatMap((file) => {
      const { dependencies = {}, devDependencies = {} } = JSON.parse(read(file)) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      return Object.keys({ ...dependencies, ...devDependencies })
        .filter((name) => backendDependencies.test(name))
        .map((name) => `${file}: ${name}`);
    });
    assert.deepEqual(offenders, []);
  });

  it('runs no database service in CI', () => {
    const ci = parse(read('.github/workflows/ci.yml')) as {
      jobs: Record<string, { services?: Record<string, unknown> }>;
    };
    for (const [name, job] of Object.entries(ci.jobs)) {
      assert.equal(job.services, undefined, `the ${name} job starts services`);
    }
  });
});
