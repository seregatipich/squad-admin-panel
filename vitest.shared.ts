/**
 * The Vitest defaults the workspace packages share. A package's
 * `vitest.config.ts` is `export default packageTestConfig(thresholds, overrides)`
 * and spells out only what differs from these defaults; a package that needs
 * none of them (no coverage thresholds, Vitest's own defaults) has no
 * `vitest.config.ts` at all. Where the config files may live is the rule in
 * docs/development/conventions.md ("Config files").
 *
 * Only a type is imported from `vitest/config`, so nothing here has to resolve
 * at runtime from the repository root: Vitest bundles this file into each
 * package's config, and `setupFiles`/`globalSetup` paths in the overrides stay
 * relative to the package directory.
 */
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
