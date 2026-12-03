import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const ALLOWED = new Set([
  'next.config.mjs',
  'next.config.test.mjs',
  'test/no-all-players-href.test.ts',
]);

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'public') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx?|mjs|css|json)$/.test(name)) out.push(full);
  }
  return out;
}

describe('player pages live at /players', () => {
  it('leaves `all-players` only in the redirect and its tests', () => {
    const offenders = [
      ...walk(join(ROOT, 'src'), []),
      ...walk(join(ROOT, 'e2e'), []),
      ...['next.config.mjs'].map((f) => join(ROOT, f)),
    ]
      .map((file) => relative(ROOT, file))
      .filter((file) => !ALLOWED.has(file))
      .filter((file) => readFileSync(join(ROOT, file), 'utf8').includes('all-players'));
    expect(offenders).toEqual([]);
  });
});
