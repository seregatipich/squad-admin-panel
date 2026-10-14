/**
 * Type-aware lint gate (`pnpm lint:types`). Biome 2.2 formats and lints the
 * whole repository, but its type-aware nursery rules do not see what
 * typescript-eslint sees with a real type checker: floating promises, promises
 * handed to void callbacks, non-exhaustive switches over unions and `any` that
 * leaks out of untyped sources. Only those rules are enabled here; style and
 * everything Biome already covers stays with Biome. See
 * docs/development/code-style.md ("Type-aware lint").
 *
 * Each workspace package is linted from its own directory against its own
 * tsconfig.json (`projectService`), the program `typecheck` uses; test files are
 * part of that program but are not linted (see `ignores`).
 */
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/coverage/**',
      '**/*.d.ts',
      '**/*.test.{ts,tsx}',
      '**/test/**',
      'packages/db/src/drizzle-client.ts',
    ],
  },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { '@typescript-eslint': tseslint.plugin },
    rules: {
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }],
      '@typescript-eslint/no-for-in-array': 'error',
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/prefer-promise-reject-errors': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
    },
  },
  {
    // A rejection inside a browser timer callback is logged by the browser; it
    // cannot take a process down the way it does in the api and the workers.
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { arguments: false, attributes: false } },
      ],
    },
  },
);
