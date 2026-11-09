import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    clearMocks: false,
    // bridge-go-parity reads apps/bridge, which the Stryker sandbox does not copy.
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'test/role-colors.test.ts',
      'test/bridge-go-parity.test.ts',
    ],
    testTimeout: 10_000,
  },
});
