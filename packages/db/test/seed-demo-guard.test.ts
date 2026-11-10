import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEMO_ADMIN_STEAM_ID, seedDemoRefusal } from '../src/seed-demo.js';

/**
 * The demo seeder grants Owner to a fixed SteamID and prints an Owner session token, so it must
 * refuse to run against production and stay out of the shipped dist/.
 */

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const LOCAL_URL = 'postgres://admin:secret@127.0.0.1:5432/admin';

describe('seedDemoRefusal', () => {
  it('allows a local database outside production', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'postgres']) {
      expect(seedDemoRefusal({ DATABASE_URL: `postgres://u:p@${host}:5432/db` }), host).toBeNull();
    }
  });

  it('refuses when DATABASE_URL is missing or unparsable', () => {
    expect(seedDemoRefusal({})).toMatch(/DATABASE_URL is required/);
    expect(seedDemoRefusal({ DATABASE_URL: 'not a url' })).toMatch(/not a valid URL/);
  });

  it('refuses under NODE_ENV=production even for a local database', () => {
    expect(seedDemoRefusal({ DATABASE_URL: LOCAL_URL, NODE_ENV: 'production' })).toMatch(
      /NODE_ENV=production/,
    );
    expect(
      seedDemoRefusal({
        DATABASE_URL: LOCAL_URL,
        NODE_ENV: 'production',
        SEED_DEMO_ALLOW_REMOTE: '1',
      }),
    ).toMatch(/NODE_ENV=production/);
  });

  it('refuses a non-local database host unless explicitly allowed', () => {
    const remote = { DATABASE_URL: 'postgres://u:p@db.example.com:5432/panel' };
    expect(seedDemoRefusal(remote)).toMatch(/db\.example\.com/);
    expect(seedDemoRefusal({ ...remote, SEED_DEMO_ALLOW_REMOTE: '1' })).toBeNull();
  });
});

describe('seed-demo script', () => {
  it('exits non-zero without touching a remote database', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/seed-demo.ts'], {
      cwd: PACKAGE_DIR,
      env: { ...process.env, DATABASE_URL: 'postgres://u:p@db.example.invalid:5432/panel' },
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/refusing to seed demo data/);
  });

  it('uses a demo Owner SteamID below the individual-account range, owned by no real player', () => {
    // 76561197960265728 is the first individual Steam64 ID.
    expect(DEMO_ADMIN_STEAM_ID).toBeLessThan(76561197960265728n);
  });

  it('is left out of the build, so dist/ and the API image never ship it', () => {
    // The build's root files, as tsc resolves the config; a full `--listFilesOnly` program walk
    // took over 60 s on a loaded host.
    const { files } = JSON.parse(
      execFileSync(
        process.execPath,
        [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.build.json', '--showConfig'],
        { cwd: PACKAGE_DIR, encoding: 'utf8' },
      ),
    ) as { files: string[] };
    expect(files).toContain('./src/index.ts');
    expect(files.filter((file) => file.includes('seed-demo'))).toEqual([]);
    // No root file pulls it back into the program through an import.
    const importers = files.filter((file) =>
      /from '[./]+seed-demo(\.js)?'/.test(readFileSync(join(PACKAGE_DIR, file), 'utf8')),
    );
    expect(importers).toEqual([]);
  });
});
