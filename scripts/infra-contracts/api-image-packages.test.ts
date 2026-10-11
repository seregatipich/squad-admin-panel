import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Contract for docker/api.Dockerfile's builder stage: `turbo run build --filter=@squad/api...`
 * builds the api and every workspace package it depends on, directly or through another
 * workspace package, so each of them must be copied into the stage. A package missing there
 * fails the image build ("tsconfig.json does not exist") and with it every `dev` deploy, as
 * happened when the api gained a dev dependency on @squad/worker-kit.
 */

const REPO_ROOT = resolve(__dirname, '../..');

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

/** Workspace directory of a `@squad/<name>` package under packages/, or `null` for an app. */
function packageDirectory(name: string): string | null {
  const directory = name.replace('@squad/', '');
  try {
    readFileSync(resolve(REPO_ROOT, 'packages', directory, 'package.json'));
    return directory;
  } catch {
    return null;
  }
}

/**
 * Every packages/<dir> the api depends on, transitively through workspace dependencies. Dev
 * dependencies count: turbo's `--filter=@squad/api...` builds them too.
 */
function apiWorkspacePackages(): string[] {
  const seen = new Set<string>();
  const queue = ['apps/api'];
  while (queue.length > 0) {
    const location = queue.shift() as string;
    const manifest = JSON.parse(
      readFileSync(resolve(REPO_ROOT, location, 'package.json'), 'utf8'),
    ) as Manifest;
    const declared = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const [name, range] of Object.entries(declared)) {
      if (!range.startsWith('workspace:')) continue;
      const directory = packageDirectory(name);
      if (directory === null || seen.has(directory)) continue;
      seen.add(directory);
      queue.push(`packages/${directory}`);
    }
  }
  return [...seen].sort();
}

describe('docker/api.Dockerfile builder stage', () => {
  const dockerfile = readFileSync(resolve(REPO_ROOT, 'docker/api.Dockerfile'), 'utf8');
  const copied = new Set(
    [...dockerfile.matchAll(/^COPY (packages\/[\w-]+) \1$/gm)].map((match) => match[1]),
  );

  it('finds the workspace packages the api depends on', () => {
    expect(apiWorkspacePackages()).toContain('db');
    expect(apiWorkspacePackages()).toContain('shared-config');
  });

  it.each(apiWorkspacePackages())('copies packages/%s into the build', (directory) => {
    expect(copied.has(`packages/${directory}`)).toBe(true);
  });
});
