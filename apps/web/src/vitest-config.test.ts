import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listTestFiles } from '../../../.config/vitest.shared';
import config from '../vitest.config';

interface IsolationProject {
  test: { name: string; include: string[]; isolate: boolean; sequence: { groupOrder: number } };
}

/** What every package must isolate, written out here so narrowing the config's own pattern fails. */
const MODULE_MOCKING = /vi\.(mock|doMock|unmock|resetModules|hoisted)\(/;

const WEB_ROOT = path.resolve(import.meta.dirname, '..');
const projects = (config.test?.projects ?? []) as IsolationProject[];
const shared = projects.find((project) => project.test.name === 'shared')?.test;
const isolated = projects.find((project) => project.test.name === 'isolated')?.test;

describe('web test isolation projects', () => {
  it('shares one module graph per worker only in the shared project, which runs first', () => {
    expect(shared?.isolate).toBe(false);
    expect(isolated?.isolate).toBe(true);
    expect(shared?.sequence.groupOrder).toBeLessThan(isolated?.sequence.groupOrder ?? 0);
  });

  it('runs every file that mocks a module in the isolated project, and every other file in the shared one', () => {
    const files = listTestFiles(WEB_ROOT, ['e2e/', 'test/e2e/']);
    const mocking = files.filter((file) =>
      MODULE_MOCKING.test(readFileSync(path.join(WEB_ROOT, file), 'utf8')),
    );

    expect(mocking.length).toBeGreaterThan(0);
    expect(mocking.filter((file) => !isolated?.include.includes(file))).toEqual([]);
    expect([...(shared?.include ?? []), ...(isolated?.include ?? [])].sort()).toEqual(files);
  });
});
