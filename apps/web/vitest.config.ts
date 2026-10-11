import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  test: {
    clearMocks: false,
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**', '**/.next/**', 'test/e2e/**'],
    passWithNoTests: true,
    // Worker threads start faster than the default child processes and use
    // about half their system CPU: ~20% less wall time for the full suite,
    // a few percent under --coverage, where instrumentation dominates.
    pool: 'threads',
    // Tests run in node unless the file opts into a DOM with
    // `// @vitest-environment happy-dom`, which sets up several times faster
    // than jsdom. A file falls back to `jsdom` only where happy-dom behaves
    // differently, and says why next to the pragma.
    // jest-dom matchers, the <dialog> polyfill and the unstubbed-fetch guard,
    // loaded once per test file instead of being imported/copied by each file.
    setupFiles: ['./src/test-setup.ts'],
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
      ],
      thresholds: {
        lines: 85,
        functions: 72,
        branches: 83,
        statements: 85,
      },
      reportsDirectory: './coverage',
    },
  },
});
