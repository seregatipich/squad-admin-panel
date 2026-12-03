import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { listTestFiles, partitionByIsolation } from '../../.config/vitest.shared.js';

/**
 * Source pattern that makes a file run isolated: it replaces or reloads a module, which
 * `isolate: false` would leave in place for the next file of the worker. Stubbed globals
 * (`vi.stubGlobal`) stay shared because `src/test-setup.ts` resets `fetch` for every file.
 */
const MODULE_MOCK = /vi\.(mock|doMock|unmock|resetModules|hoisted|importActual)\(/;

const { shared, isolated } = partitionByIsolation(
  __dirname,
  listTestFiles(__dirname, ['e2e/', 'test/e2e/']),
  MODULE_MOCK,
);

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // Tests run in real mode: the mock seam resolves to its stub (see next.config.mjs).
      '@local-mocks': path.resolve(__dirname, './src/lib/local-mocks-absent'),
    },
  },
  test: {
    clearMocks: false,
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**', '**/.next/**', 'test/e2e/**'],
    passWithNoTests: true,
    // A stuck test must fail loudly instead of hanging the gate. The slowest test of the full suite
    // takes ~1 s and the slowest file ~2 s, so these limits leave a wide margin on a loaded box.
    testTimeout: 15_000,
    hookTimeout: 15_000,
    teardownTimeout: 10_000,
    // Worker threads start faster than the default child processes and use
    // about half their system CPU: ~20% less wall time for the full suite,
    // a few percent under --coverage, where instrumentation dominates.
    pool: 'threads',
    // A file that mocks no module shares its worker's module graph (`isolate: false`), saving the
    // environment and import cost of a fresh one per file; the files that mock modules are
    // isolated and run after the shared group, because mixing the two in the same workers cost
    // more CPU than the split saved.
    projects: [
      {
        extends: true,
        test: { name: 'shared', include: shared, isolate: false, sequence: { groupOrder: 0 } },
      },
      {
        extends: true,
        test: { name: 'isolated', include: isolated, isolate: true, sequence: { groupOrder: 1 } },
      },
    ],
    // Tests run in node unless the file opts into a DOM with
    // `// @vitest-environment happy-dom`, which sets up several times faster
    // than jsdom. A file falls back to `jsdom` only where happy-dom behaves
    // differently, and says why next to the pragma.
    // Shared setup, loaded once per test file instead of being imported/copied
    // by each file: the read-cache reset runs everywhere, while jest-dom
    // matchers, the testing-library timeout, the <dialog> polyfill and the
    // unstubbed-fetch guard apply only when the file runs in a DOM environment
    // (src/test-setup.ts checks `typeof document`), so node-environment files
    // never load testing-library or react-dom.
    setupFiles: ['./src/test-setup.ts'],
    // Suites of the full nav tree see every section; src/lib/features.test.ts turns the gate on.
    env: { SAP_SHOW_ALL_SECTIONS: '1' },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.test.ts',
        'src/**/*.test.tsx',
        'src/**/*.d.ts',
        'src/**/types.ts',
        'src/test-setup.ts',
        'src/test-support.ts',
      ],
      thresholds: {
        lines: 85,
        functions: 72,
        branches: 80,
        statements: 85,
      },
      reportsDirectory: './coverage',
    },
  },
});
