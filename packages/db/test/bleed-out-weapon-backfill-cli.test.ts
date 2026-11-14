import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  parseBleedOutBackfillArgs,
  resolveDumpPath,
} from '../src/combat/bleed-out-weapon-backfill-cli.js';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
} from './helpers/isolated-database.js';

const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

describe('parseBleedOutBackfillArgs', () => {
  it('is a dry run over every month when no flag is given', () => {
    expect(parseBleedOutBackfillArgs([])).toEqual({});
  });

  it('reads the month bounds in any order', () => {
    expect(parseBleedOutBackfillArgs(['--to', '2026-10', '--from', '2026-09'])).toEqual({
      fromMonth: '2026-09',
      toMonth: '2026-10',
    });
  });

  it('reads --apply with its dump file and skips the -- that pnpm forwards', () => {
    expect(parseBleedOutBackfillArgs(['--', '--apply', '--dump', 'weapons.csv'])).toEqual({
      apply: true,
      dumpPath: 'weapons.csv',
    });
  });

  it('refuses --apply without a rollback file', () => {
    expect(() => parseBleedOutBackfillArgs(['--apply'])).toThrow(/--apply needs --dump/);
  });

  it('refuses --dump without --apply, which would only leave a file that blocks the next run', () => {
    expect(() => parseBleedOutBackfillArgs(['--dump', 'weapons.csv'])).toThrow(
      /--dump is only written with --apply/,
    );
  });

  it('refuses an unknown argument instead of running a different window', () => {
    expect(() => parseBleedOutBackfillArgs(['--aply'])).toThrow(/unknown argument --aply/);
  });

  it('refuses a missing or malformed month and a missing dump path', () => {
    expect(() => parseBleedOutBackfillArgs(['--from'])).toThrow(/needs a month/);
    expect(() => parseBleedOutBackfillArgs(['--to', '2026-13'])).toThrow(/needs a month/);
    expect(() => parseBleedOutBackfillArgs(['--from', '2026-9'])).toThrow(/needs a month/);
    expect(() => parseBleedOutBackfillArgs(['--dump'])).toThrow(/needs a file path/);
  });
});

describe('resolveDumpPath', () => {
  it('resolves a relative file against the directory pnpm was started in', () => {
    expect(resolveDumpPath('weapons.csv', { INIT_CWD: '/srv/panel' })).toBe(
      '/srv/panel/weapons.csv',
    );
  });

  it('keeps an absolute path as it is', () => {
    expect(resolveDumpPath('/var/backups/weapons.csv', { INIT_CWD: '/srv/panel' })).toBe(
      '/var/backups/weapons.csv',
    );
  });

  it('falls back to the current directory when pnpm did not set INIT_CWD', () => {
    expect(resolveDumpPath('weapons.csv', {})).toBe(join(process.cwd(), 'weapons.csv'));
  });
});

/** Runs the script from `packages/db` the way `pnpm --filter @squad/db` does. */
function runCli(args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/combat/bleed-out-weapon-backfill-cli.ts', ...args],
    {
      cwd: PACKAGE_DIR,
      env: { ...process.env, ...env },
      encoding: 'utf8',
    },
  );
}

describe('db:combat-bleed-out-weapons leaves no file behind when it does not run', () => {
  let startedIn: string;

  beforeAll(() => {
    startedIn = mkdtempSync(join(tmpdir(), 'bleed-out-cli-none-'));
    // The first spawn compiles the CLI and its imports into tsx's cache: 12 s against 2.5 s for
    // the next ones on a loaded host. It is paid here, under the hook timeout, not by a case.
    runCli(['--unknown'], { INIT_CWD: startedIn });
  });

  afterAll(() => {
    rmSync(startedIn, { recursive: true, force: true });
  });

  it('creates no dump file when --dump comes without --apply', () => {
    const result = runCli(['--dump', 'dry.csv'], {
      DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
      INIT_CWD: startedIn,
    });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('--dump is only written with --apply');
    expect(existsSync(join(startedIn, 'dry.csv'))).toBe(false);
  });

  it('creates no dump file when the database cannot be reached', () => {
    const result = runCli(['--apply', '--dump', 'unreachable.csv'], {
      DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
      INIT_CWD: startedIn,
    });

    expect(result.status).not.toBe(0);
    expect(existsSync(join(startedIn, 'unreachable.csv'))).toBe(false);
  });
});

describeIfDb('db:combat-bleed-out-weapons --dump', () => {
  let database: IsolatedPackageTestDatabase;
  let startedIn: string;

  beforeAll(async () => {
    database = await createIsolatedPackageTestDatabase(
      process.env.DATABASE_URL as string,
      'bleed_out_cli',
    );
    startedIn = mkdtempSync(join(tmpdir(), 'bleed-out-cli-'));
  });

  afterAll(async () => {
    rmSync(startedIn, { recursive: true, force: true });
    await database?.drop();
  });

  // `pnpm --filter @squad/db` runs the script inside packages/db and reports the directory the
  // operator typed the command in as INIT_CWD.
  const run = () =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'src/combat/bleed-out-weapon-backfill-cli.ts',
        '--apply',
        '--dump',
        'weapons-before.csv',
      ],
      {
        cwd: PACKAGE_DIR,
        env: { ...process.env, DATABASE_URL: database.url, INIT_CWD: startedIn },
        encoding: 'utf8',
      },
    );

  it('writes the rollback file next to the command, not inside packages/db', () => {
    const result = run();

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(startedIn, 'weapons-before.csv'), 'utf8')).toBe(
      'id,occurred_at,old_weapon,new_weapon\n',
    );
    expect(existsSync(join(PACKAGE_DIR, 'weapons-before.csv'))).toBe(false);
  });

  it('can reuse the name of a dump file that an unreachable database never wrote', () => {
    const failed = runCli(['--apply', '--dump', 'retry.csv'], {
      DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
      INIT_CWD: startedIn,
    });
    const retried = runCli(['--apply', '--dump', 'retry.csv'], {
      DATABASE_URL: database.url,
      INIT_CWD: startedIn,
    });

    expect(failed.status).not.toBe(0);
    expect(retried.status, retried.stderr).toBe(0);
    expect(readFileSync(join(startedIn, 'retry.csv'), 'utf8')).toBe(
      'id,occurred_at,old_weapon,new_weapon\n',
    );
  });

  it('refuses to reuse a dump file and says to use a new one', () => {
    const result = run();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('already exists');
    expect(result.stderr).toContain('new dump file');
  });

  it('records the old and the new weapon of a changed death in the rollback file', async () => {
    const sql = postgres(database.url, { max: 1, onnotice: () => undefined });
    try {
      const serverId = randomUUID();
      await sql`INSERT INTO servers (id, display_name, slug) VALUES (${serverId}, 'Cli', ${`cli-${serverId}`})`;
      const newPlayer = async (steamId64: string): Promise<string> => {
        const id = randomUUID();
        const hex = id.replaceAll('-', '');
        await sql`
          INSERT INTO players (id, eos_id, steam_id64, canonical_name, canonical_name_normalized)
          VALUES (${id}, ${hex}, ${steamId64}::bigint, ${hex}, ${hex})`;
        return id;
      };
      const attacker = await newPlayer('76561199000000001');
      const victim = await newPlayer('76561199000000002');
      const woundAt = '2026-07-02T12:00:00.000Z';
      const deathAt = '2026-07-02T12:00:10.000Z';
      for (const [type, at, weapon] of [
        ['wound', woundAt, 'BP_AK74M'],
        ['death', deathAt, 'BP_Soldier_RU_Medic'],
      ] as const) {
        await sql`
          INSERT INTO combat_events (event_type, server_id, attacker_player_id, victim_player_id, weapon, is_teamkill, occurred_at)
          VALUES (${type}, ${serverId}, ${attacker}, ${victim}, ${weapon}, false, ${at})`;
        await sql`
          INSERT INTO events (event_id, server_id, occurred_at, kind, payload)
          VALUES (${randomUUID()}, ${serverId}, ${at}, ${`combat_${type}`}, ${sql.json({
            attacker_player_id: attacker,
            victim_player_id: victim,
            victim_name: 'Victim',
            weapon,
          })})`;
      }
      const [death] = await sql<{ id: string }[]>`
        SELECT id FROM combat_events WHERE event_type = 'death' AND server_id = ${serverId}`;

      const result = runCli(['--apply', '--dump', 'with-rows.csv'], {
        DATABASE_URL: database.url,
        INIT_CWD: startedIn,
      });

      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(join(startedIn, 'with-rows.csv'), 'utf8')).toBe(
        `id,occurred_at,old_weapon,new_weapon\n${death?.id},2026-07-02T12:00:10.000000Z,BP_Soldier_RU_Medic,BP_AK74M\n`,
      );
    } finally {
      await sql.end({ timeout: 5 });
    }
  });
});
