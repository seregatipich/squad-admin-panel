import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #196: "is this ledger ban in force" has one rule, `isBanInForce` of `@squad/shared-config`.
 * Readers used to carry their own copy (a SQL cast of `context ->> 'expires_at'`, a `ban_length`
 * parse), and the copies disagreed about an expired temporary ban. This guard fails when a
 * source file under `apps/api/src` or `apps/workers/src` reads the expiry keys of a ledger row
 * in SQL again. The one exception is the publisher's prefilter, which mirrors the rule for
 * performance and is checked against it by `public-banlist-query.test.ts`.
 */

const ROOT = path.resolve(__dirname, '../../..');
const SOURCE_DIRS = ['apps/api/src', 'apps/workers/src'];
const EXPIRY_KEY_IN_SQL = /->>\s*'(expires_at|ban_length)'/;
const ALLOWED = new Set(['apps/api/src/routes/public-banlist.ts']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('ledger ban expiry rule', () => {
  it('is not re-implemented in SQL outside the publisher prefilter', () => {
    const offenders = SOURCE_DIRS.flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
      .map((file) => path.relative(ROOT, file))
      .filter((file) => !ALLOWED.has(file))
      .filter((file) => EXPIRY_KEY_IN_SQL.test(readFileSync(path.join(ROOT, file), 'utf-8')));
    expect(offenders).toEqual([]);
  });

  it('still finds the prefilter it allows, so the allowlist cannot go stale', () => {
    const prefilter = readFileSync(
      path.join(ROOT, 'apps/api/src/routes/public-banlist.ts'),
      'utf-8',
    );
    expect(EXPIRY_KEY_IN_SQL.test(prefilter)).toBe(true);
  });
});
