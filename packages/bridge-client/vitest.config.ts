import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    clearMocks: false,
    exclude: ['**/node_modules/**', '**/dist/**'],
    testTimeout: 10_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: ['src/**/*.ts'],
      // types.ts is excluded because it holds only type declarations (no runtime code).
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts', 'src/**/types.ts'],
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      },
      reportsDirectory: './coverage',
    },
  },
});
