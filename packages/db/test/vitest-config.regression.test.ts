// Регрессия: DB integration tests используют общие fixtures public-схемы. Файлы идут параллельно
// только потому, что каждый слот воркера получает свой клон мигрированного шаблона — без этой пары
// настроек параллельные файлы снова делили бы одну базу.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listTestFiles } from '../../../.config/vitest.shared.js';
import vitestConfig from '../vitest.config.js';

/** What every package must isolate, written out here so narrowing the config's own pattern fails. */
const MODULE_MOCKING = /vi\.(mock|doMock|unmock|resetModules|hoisted)\(/;

type TestConfig = {
  globalSetup?: string[];
  setupFiles?: string[];
  fileParallelism?: boolean;
  maxWorkers?: number;
  sequence?: { concurrent?: boolean };
  testTimeout?: number;
  hookTimeout?: number;
  projects?: { test: { name: string; include: string[]; isolate: boolean } }[];
};

const cfg = (vitestConfig as { test?: TestConfig }).test;

describe('vitest config invariants', () => {
  it('migrates one package template before tests run', () => {
    expect(cfg?.globalSetup).toContain('./test/global-setup.ts');
  });

  it('gives every worker slot its own clone of the template', () => {
    expect(cfg?.setupFiles).toContain('./test/helpers/clone-per-worker.ts');
  });

  it('runs files in parallel now that no two concurrent files share a database', () => {
    expect(cfg?.fileParallelism).not.toBe(false);
  });

  it('bounds the worker slots, and so the clones, by VITEST_MAX_FORKS', () => {
    expect(cfg?.maxWorkers).toBe(Number(process.env.VITEST_MAX_FORKS) || 4);
  });

  it('sequence.concurrent is false', () => {
    expect(cfg?.sequence?.concurrent).toBe(false);
  });

  it('testTimeout has headroom for coverage runs under root workspace load', () => {
    expect(cfg?.testTimeout).toBeGreaterThanOrEqual(20_000);
  });

  it('global setup has enough time to create and migrate the package database', () => {
    expect(cfg?.hookTimeout).toBeGreaterThanOrEqual(120_000);
  });

  it('runs every file that mocks a module or touches the environment in the isolated project, and every file in exactly one project', () => {
    const root = path.resolve(import.meta.dirname, '..');
    const files = listTestFiles(root);
    const mocking = files.filter((file) =>
      MODULE_MOCKING.test(readFileSync(path.join(root, file), 'utf8')),
    );
    const projects = new Map(cfg?.projects?.map((project) => [project.test.name, project.test]));
    const shared = projects.get('db');
    const isolated = projects.get('db-isolated');

    expect(shared?.isolate).toBe(false);
    expect(isolated?.isolate).toBe(true);
    expect(mocking.length).toBeGreaterThan(0);
    expect(mocking.filter((file) => !isolated?.include.includes(file))).toEqual([]);
    expect([...(shared?.include ?? []), ...(isolated?.include ?? [])].sort()).toEqual(
      [...files, '../../apps/workers/test/_shared/database-isolation.regression.test.ts'].sort(),
    );
  });
});
