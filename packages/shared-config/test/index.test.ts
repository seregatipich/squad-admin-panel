import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as root from '../src/index.js';

describe('shared-config index re-exports', () => {
  it('re-exports every runtime export of every source module, as the same binding', async () => {
    const modules = readdirSync(new URL('../src/', import.meta.url))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && file !== 'index.ts')
      .map((file) => file.slice(0, -'.ts'.length));
    expect(modules.length).toBeGreaterThan(0);

    for (const name of modules) {
      const module = (await import(`../src/${name}.ts`)) as Record<string, unknown>;
      for (const [key, value] of Object.entries(module)) {
        expect(
          (root as Record<string, unknown>)[key],
          `${key} from ${name}.ts is not re-exported by index.ts`,
        ).toBe(value);
      }
    }
  });

  it('keeps the contract values the web app depends on', () => {
    expect(Array.isArray(root.PERMISSION_KEYS)).toBe(true);
    expect(Array.isArray(root.ALLOWED_CONFIG_FILES)).toBe(true);
  });
});
