import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { defined } from './helpers/defined.js';

// Durable guard for GHSA-q8mj-m7cp-5q26 (#244) and GHSA-4x5r-pxfx-6jf8 (#245):
// both packages are transitive-only devDependencies with no first-party call
// path, so the only honest regression proof is that a future `pnpm install`
// cannot silently drop the pnpm.overrides entry (qs) or re-widen the lockfile
// back below the patched floor (@babel/core) without this test going red.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCKFILE = readFileSync(path.resolve(__dirname, '../../../pnpm-lock.yaml'), 'utf-8');

describe('root pnpm-lock.yaml security-patched transitive versions', () => {
  it('locks qs outside the vulnerable range >=6.11.1 <=6.15.1 (GHSA-q8mj-m7cp-5q26, #244)', () => {
    const packageVersions = [...LOCKFILE.matchAll(/^\s+qs@([\d.]+):/gm)].map((m) => m[1]);
    const dependencyVersions = [...LOCKFILE.matchAll(/^\s+qs: ([\d.]+)/gm)].map((m) => m[1]);
    expect(packageVersions.length).toBeGreaterThan(0);
    for (const version of [...packageVersions, ...dependencyVersions]) {
      expect(version).not.toBe('6.15.1');
    }
  });

  it('resolves every @babel/core to a patched version (7.x >= 7.29.6, or 8.x) (GHSA-4x5r-pxfx-6jf8, #245)', () => {
    // Stryker's instrumenter pulls the 8.x line next to the 7.x one, so more than one major is fine;
    // what must never be locked is a 7.x release below the patched floor.
    const versions = [
      ...new Set([...LOCKFILE.matchAll(/'@babel\/core@([\d.]+)'/g)].map((m) => m[1])),
    ];
    expect(versions.length).toBeGreaterThan(0);
    for (const version of versions) {
      const [major = Number.NaN, minor = Number.NaN, patch = Number.NaN] = defined(version)
        .split('.')
        .map(Number);
      const patched = major > 7 || (major === 7 && (minor > 29 || (minor === 29 && patch >= 6)));
      expect(patched, `@babel/core@${version} is below the patched floor`).toBe(true);
    }
  });
});
