import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GRAMMAR_MODULE = 'packages/shared-config/src/bans-cfg.ts';

// A regex source that matches the ban token: "Banned:" followed by a group, class or escape.
const BAN_MATCHER = /Banned:(?:\(|\[|\\)/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.next'
        ? []
        : sourceFiles(path);
    }
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

describe('Bans.cfg grammar', () => {
  it('lives in exactly one module: no second `Banned:` matcher under apps/*/src or packages/*/src', () => {
    const roots = ['apps', 'packages'].flatMap((top) =>
      readdirSync(join(REPO_ROOT, top)).map((name) => join(REPO_ROOT, top, name, 'src')),
    );
    const offenders = roots
      .flatMap((root) => {
        try {
          return sourceFiles(root);
        } catch {
          return [];
        }
      })
      .map((file) => relative(REPO_ROOT, file))
      .filter((file) => file !== GRAMMAR_MODULE)
      .filter((file) => BAN_MATCHER.test(readFileSync(join(REPO_ROOT, file), 'utf8')));

    expect(offenders).toEqual([]);
  });

  it('recognises the old per-module matchers (the guard is not vacuous)', () => {
    expect(BAN_MATCHER.test('/^(?<prefix>.*?)Banned:(?<steamId>\\d{17}):(?<expiry>\\d+)/')).toBe(
      true,
    );
    expect(BAN_MATCHER.test('/Banned:[0-9]+/')).toBe(true);
    expect(BAN_MATCHER.test('`Banned:${id}:${expiry}`')).toBe(false);
  });
});
