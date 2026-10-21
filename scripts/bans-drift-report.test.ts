import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import postgres from 'postgres';

const REPOSITORY_ROOT = path.resolve(path.dirname(process.argv[1] ?? process.cwd()), '..');
const SCRIPT = path.join(REPOSITORY_ROOT, 'scripts/bans-drift-report.ts');
const TSX = path.join(REPOSITORY_ROOT, 'node_modules/.bin/tsx');
const DATABASE_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;

if (process.env.CI && !DATABASE_URL) {
  throw new Error('CI must provide TEST_DATABASE_URL or DATABASE_URL for bans-drift-report tests');
}

const STEAM = '76561198000000771';
const EOS = '0002d8c200e54d8f8ec2706a6af59a9e';
const LEAKED_EOS = '0002d8c200e54d8f8ec2706a6af5bbbb';

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function runCli(env: Record<string, string | undefined>): CliResult {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  delete childEnv.DATABASE_URL;
  delete childEnv.TEST_DATABASE_URL;
  delete childEnv.BANS_CFG_DIR;
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) childEnv[key] = value;
  }
  const result = spawnSync(TSX, [SCRIPT], {
    cwd: REPOSITORY_ROOT,
    env: childEnv,
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('bans-drift-report configuration boundary', () => {
  it('exits 2 without DATABASE_URL and BANS_CFG_DIR', () => {
    const result = runCli({});
    assert.equal(result.status, 2);
    assert.match(result.stderr, /DATABASE_URL and BANS_CFG_DIR/);
  });
});

describe('bans-drift-report with a migrated database', { skip: !DATABASE_URL }, () => {
  let administrator: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let databaseName: string;
  let databaseUrl: string;
  let copiesDir: string;
  let serverWithCopy: string;
  let serverWithoutCopy: string;
  let serverPullingList: string;
  let serverLapsedList: string;

  before(async () => {
    const base = new URL(DATABASE_URL as string);
    base.searchParams.delete('options');
    databaseName = `bans_drift_test_${process.pid}_${Date.now()}`;
    base.pathname = '/postgres';
    administrator = postgres(base.toString(), {
      max: 1,
      prepare: false,
      onnotice: () => undefined,
    });
    await administrator.unsafe(`CREATE DATABASE "${databaseName}"`);
    base.pathname = `/${databaseName}`;
    databaseUrl = base.toString();
    const migrated = spawnSync('pnpm', ['--filter', '@squad/db', 'migrate'], {
      cwd: REPOSITORY_ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl, TEST_DATABASE_URL: databaseUrl },
      encoding: 'utf8',
      timeout: 120_000,
    });
    assert.equal(migrated.status, 0, `migration failed\n${migrated.stdout}\n${migrated.stderr}`);

    sql = postgres(databaseUrl, { max: 1, prepare: false });
    copiesDir = mkdtempSync(path.join(tmpdir(), 'bans-drift-'));
    serverWithCopy = '019e2000-0000-7000-8000-0000000000a1';
    serverWithoutCopy = '019e2000-0000-7000-8000-0000000000a2';
    serverPullingList = '019e2000-0000-7000-8000-0000000000a3';
    serverLapsedList = '019e2000-0000-7000-8000-0000000000a4';
    for (const [id, slug] of [
      [serverWithCopy, 'drift-with-copy'],
      [serverWithoutCopy, 'drift-without-copy'],
      [serverPullingList, 'drift-pulling-list'],
      [serverLapsedList, 'drift-lapsed-list'],
    ] as const) {
      await sql`INSERT INTO servers (id, display_name, slug, runtime) VALUES (${id}, ${slug}, ${slug}, 'container')`;
    }
    // Three players: reverted but still listed, active but unlisted, and a correct reverted one.
    const players = [
      { id: '019e2000-0000-7000-8000-0000000000b1', steam: STEAM, eos: EOS, name: 'OnPaper' },
      {
        id: '019e2000-0000-7000-8000-0000000000b2',
        steam: '76561198000000772',
        eos: LEAKED_EOS,
        name: 'Unlisted',
      },
      {
        id: '019e2000-0000-7000-8000-0000000000b3',
        steam: '76561198000000773',
        eos: '0002d8c200e54d8f8ec2706a6af5cccc',
        name: 'Clean',
      },
      {
        id: '019e2000-0000-7000-8000-0000000000b4',
        steam: '76561198000000774',
        eos: '0002d8c200e54d8f8ec2706a6af5dddd',
        name: 'ListPulling',
      },
      {
        id: '019e2000-0000-7000-8000-0000000000b5',
        steam: '76561198000000775',
        eos: '0002d8c200e54d8f8ec2706a6af5eeee',
        name: 'ListLapsed',
      },
    ];
    for (const player of players) {
      await sql`INSERT INTO players (id, steam_id64, canonical_name, canonical_name_normalized, eos_id)
        VALUES (${player.id}, ${player.steam}, ${player.name}, ${player.name.toLowerCase()}, ${player.eos})`;
    }
    const ban = async (
      playerId: string,
      serverId: string,
      reverted: boolean,
      context: Record<string, unknown>,
    ) => {
      await sql`INSERT INTO moderation_actions
          (player_id, server_id, action_type, reason, context, reverted_at, author_system_label)
        VALUES (${playerId}, ${serverId}, 'ban', 'test', ${sql.json(context as never)},
                ${reverted ? new Date() : null}, 'bans-drift-report-test')`;
    };
    await ban(players[0]?.id as string, serverWithCopy, true, { ban_length: '0', target: EOS });
    await ban(players[1]?.id as string, serverWithCopy, false, { ban_length: '0' });
    await ban(players[2]?.id as string, serverWithCopy, true, { ban_length: '0' });
    await ban(players[2]?.id as string, serverWithoutCopy, false, { ban_length: '0' });
    // Bans held only by the published list: no line in the file, by design, while the server pulls.
    await ban(players[3]?.id as string, serverPullingList, false, {
      ban_length: '0',
      enforced_via: 'remote_list',
    });
    await ban(players[4]?.id as string, serverLapsedList, false, {
      ban_length: '0',
      enforced_via: 'remote_list',
    });
    const token = async (id: string, serverId: string, fetchedAgoMinutes: number) => {
      await sql`INSERT INTO remote_list_tokens (id, kind, server_id, label, token_hash, last_fetched_at)
        VALUES (${id}, 'bans', ${serverId}, 'drift-test', ${`hash-${id}`},
                now() - make_interval(mins => ${fetchedAgoMinutes}))`;
    };
    await token('019e2000-0000-7000-8000-0000000000c1', serverPullingList, 1);
    await token('019e2000-0000-7000-8000-0000000000c2', serverLapsedList, 4 * 60);
    for (const id of [serverPullingList, serverLapsedList]) {
      writeFileSync(path.join(copiesDir, `${id}.cfg`), '// no ban lines\n');
    }
    writeFileSync(
      path.join(copiesDir, `${serverWithCopy}.cfg`),
      `N/A Banned:${EOS}:0 //perma\n// kept\nBanned:76561198000099999:0 // other\n`,
    );
  });

  after(async () => {
    await sql?.end({ timeout: 5 });
    await administrator?.unsafe(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await administrator?.end({ timeout: 5 });
    if (copiesDir) rmSync(copiesDir, { recursive: true, force: true });
  });

  it('reports both kinds of disagreement, skips a server without a copy and writes nothing', async () => {
    const before =
      await sql`SELECT count(*)::int AS n, count(reverted_at)::int AS reverted FROM moderation_actions`;

    const result = runCli({ DATABASE_URL: databaseUrl, BANS_CFG_DIR: copiesDir });

    assert.equal(result.status, 0, result.stderr);
    assert.match(
      result.stdout,
      /reverted_but_line_present ban=\S+ player=019e2000-0000-7000-8000-0000000000b1/,
    );
    assert.ok(result.stdout.includes(`N/A Banned:${EOS}:0 //perma`), result.stdout);
    assert.match(
      result.stdout,
      /active_but_line_missing ban=\S+ player=019e2000-0000-7000-8000-0000000000b2/,
    );
    assert.doesNotMatch(result.stdout, /player=019e2000-0000-7000-8000-0000000000b3/);
    assert.match(result.stdout, new RegExp(`SKIPPED drift-without-copy \\(${serverWithoutCopy}`));
    assert.match(
      result.stdout,
      /active_but_line_missing ban=\S+ player=019e2000-0000-7000-8000-0000000000b5/,
    );
    assert.doesNotMatch(result.stdout, /player=019e2000-0000-7000-8000-0000000000b4/);
    assert.match(result.stdout, /total findings: 3 \(read-only; nothing was changed\)/);

    const after =
      await sql`SELECT count(*)::int AS n, count(reverted_at)::int AS reverted FROM moderation_actions`;
    assert.deepEqual(after, before);
  });
});
