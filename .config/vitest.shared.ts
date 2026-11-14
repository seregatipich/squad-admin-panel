/**
 * The Vitest defaults the workspace packages share. A package's
 * `vitest.config.ts` is `export default packageTestConfig(thresholds, overrides)`
 * and spells out only what differs from these defaults; a package that needs
 * none of them (no coverage thresholds, Vitest's own defaults) has no
 * `vitest.config.ts` at all. Where the config files may live is the rule in
 * docs/development/conventions.md ("Config files").
 *
 * `listTestFiles` and `partitionByIsolation` serve the packages that split their files into a
 * shared and an isolated Vitest project (docs/development/testing.md, "Test isolation").
 *
 * Only a type is imported from `vitest/config`, so nothing here has to resolve
 * at runtime from the repository root: Vitest bundles this file into each
 * package's config, and `setupFiles`/`globalSetup` paths in the overrides stay
 * relative to the package directory.
 */
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ViteUserConfig } from 'vitest/config';

/** Vitest `test` options a package may override. */
export type PackageTestOptions = Omit<NonNullable<ViteUserConfig['test']>, 'coverage'>;

/** Minimum `--coverage` percentages; `ci` enforces them on every run with coverage. */
export interface CoverageThresholds {
  lines: number;
  functions: number;
  branches: number;
  statements: number;
}

/** Every line, function, branch and statement covered. */
export const FULL_COVERAGE: CoverageThresholds = {
  lines: 100,
  functions: 100,
  branches: 100,
  statements: 100,
};

/**
 * Builds a package's Vitest config from the shared defaults.
 *
 * @param thresholds - The package's coverage floor. Never lower one to make a run pass.
 * @param overrides - `test` options that replace the defaults key by key (a replaced
 *   `exclude` must restate the shared entries it still wants).
 * @returns The config to export as the default of the package's `vitest.config.ts`.
 */
export function packageTestConfig(
  thresholds: CoverageThresholds,
  overrides: PackageTestOptions = {},
): ViteUserConfig {
  return {
    test: {
      clearMocks: false,
      exclude: ['**/node_modules/**', '**/dist/**', '**/.stryker-tmp/**'],
      testTimeout: 10_000,
      ...overrides,
      coverage: {
        provider: 'v8',
        reporter: ['text', 'lcov', 'json-summary'],
        include: ['src/**/*.ts'],
        // types.ts files hold only type declarations, no runtime code.
        exclude: ['src/**/*.test.ts', 'src/**/*.d.ts', 'src/**/types.ts'],
        thresholds,
        reportsDirectory: './coverage',
      },
    },
  };
}

/**
 * Source pattern that makes a node-package test file run isolated: it replaces or reloads a
 * module, stubs a global or an environment variable, assigns `process.env` or exits the process,
 * all of which the next file of a shared Vitest worker would inherit.
 */
export const NODE_ISOLATION =
  /vi\.(mock|doMock|unmock|resetModules|stubGlobal|stubEnv|hoisted|importActual)\(|process\.exit|process\.env\.[A-Z_]+ *=[^=]/;

/** Every test file name Vitest collects by default, as a glob `fs.globSync` understands. */
const TEST_FILE_GLOB = '**/*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

/** Directories no package keeps test files in. */
const NEVER_TESTS = new Set(['node_modules', 'dist', '.next', '.stryker-tmp', 'coverage']);

/**
 * Lists the test files of a package the way Vitest's default `include` would.
 *
 * @param cwd - Absolute path of the package.
 * @param skippedPrefixes - Package-relative POSIX prefixes whose files are not collected
 *   (the package's own `exclude`, such as `test/e2e/`).
 * @returns Package-relative POSIX paths, sorted.
 */
export function listTestFiles(cwd: string, skippedPrefixes: readonly string[] = []): string[] {
  return globSync(TEST_FILE_GLOB, {
    cwd,
    // Node passes a Dirent; some packages' @types/node still declare a string.
    exclude: (entry: string | { name: string }) =>
      NEVER_TESTS.has(typeof entry === 'string' ? entry : entry.name),
  })
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => !skippedPrefixes.some((prefix) => file.startsWith(prefix)))
    .sort();
}

/** The files of one Vitest project pair: `shared` runs without isolation, `isolated` with it. */
interface IsolationPartition {
  shared: string[];
  isolated: string[];
}

/**
 * Splits test files into the ones that may share a module graph and the ones that must not.
 *
 * `isolate: false` reuses one worker's module cache across files, which is only safe for a file
 * that mocks no module and leaves no process-wide state behind. The decision is read from the
 * source, so a new test needs no registration: a file is isolated when its source matches
 * `needsIsolation` or it is listed in `leaks` (files that pass alone but disturb a neighbour
 * through state the pattern cannot see).
 *
 * @param cwd - Absolute path of the package the files are relative to.
 * @param files - Package-relative test files, from `listTestFiles`.
 * @param needsIsolation - Source pattern that marks a file as isolated.
 * @param leaks - Package-relative files that stay isolated although the pattern misses them.
 * @returns The two sets, in the order of `files`.
 */
export function partitionByIsolation(
  cwd: string,
  files: readonly string[],
  needsIsolation: RegExp,
  leaks: readonly string[] = [],
): IsolationPartition {
  const partition: IsolationPartition = { shared: [], isolated: [] };
  for (const file of files) {
    const isolated =
      leaks.includes(file) || needsIsolation.test(readFileSync(path.join(cwd, file), 'utf8'));
    partition[isolated ? 'isolated' : 'shared'].push(file);
  }
  return partition;
}
