import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listTestFiles } from '../../../.config/vitest.shared.js';
import config from '../vitest.config.js';

interface WorkerProject {
  test: { name: string; include: string[]; isolate: boolean };
}

/** What every package must isolate, written out here so narrowing the config's own pattern fails. */
const MODULE_MOCKING = /vi\.(mock|doMock|unmock|resetModules|hoisted)\(/;

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const projects = ((config.test?.projects ?? []) as WorkerProject[]).map((project) => project.test);

describe('workers test isolation projects', () => {
  it('shares one module graph per Vitest worker only in the projects without an -isolated suffix', () => {
    const named = projects.filter((project) => project.name !== 'layout');
    expect(named.length).toBeGreaterThan(0);
    for (const project of named) {
      const expected =
        project.name.endsWith('-isolated') || project.name === 'clan-priority-expirer';
      expect(project.isolate, project.name).toBe(expected);
    }
  });

  it('runs every file that mocks a module in an isolating project', () => {
    const files = listTestFiles(PACKAGE_ROOT, ['dist/']).filter((file) => file.startsWith('test/'));
    const mocking = files.filter((file) =>
      MODULE_MOCKING.test(readFileSync(path.join(PACKAGE_ROOT, file), 'utf8')),
    );
    const sharing = new Set(
      projects.filter((project) => project.isolate === false).flatMap((project) => project.include),
    );

    expect(mocking.length).toBeGreaterThan(0);
    expect(mocking.filter((file) => sharing.has(file))).toEqual([]);
  });

  it('still runs every worker test file in some project', () => {
    const included = new Set(projects.flatMap((project) => project.include));
    const workerTests = listTestFiles(PACKAGE_ROOT, ['dist/']).filter(
      (file) => file.split('/').length > 2 && file.startsWith('test/'),
    );

    expect(workerTests.filter((file) => !included.has(file))).toEqual([]);
  });
});
