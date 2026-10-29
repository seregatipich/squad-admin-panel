import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, connect as tcpConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';
import { CLIENT_CONNECTION_CHECK_INTERVAL_MS } from '../src/client.js';
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
} from './helpers/isolated-database.js';

/** One operator CLI, run in its dry-run mode, and what its report must say. */
interface OperatorCliCase {
  name: string;
  source: string;
  /** Imports the CLI; a literal specifier keeps it in the module graph `vitest related` reads. */
  load: () => Promise<unknown>;
  args: string[];
  expected: Record<string, unknown>;
}

const CASES: OperatorCliCase[] = [
  {
    name: 'dossier:reconcile without --repair',
    source: '../src/dossier/reconcile-cli.ts',
    load: () => import('../src/dossier/reconcile-cli.js'),
    args: [],
    expected: { repaired: false },
  },
  {
    name: 'combat:bleed-out-weapons without --apply',
    source: '../src/combat/bleed-out-weapon-backfill-cli.ts',
    load: () => import('../src/combat/bleed-out-weapon-backfill-cli.js'),
    args: ['--from', '2026-01', '--to', '2026-02'],
    expected: { applied: false, rowsChanged: 0 },
  },
  {
    name: 'combat:non-vehicle-pawns without --apply',
    source: '../src/combat/non-vehicle-pawn-repair-cli.ts',
    load: () => import('../src/combat/non-vehicle-pawn-repair-cli.js'),
    args: ['--', '--from', '2026-01', '--to', '2026-02'],
    expected: { applied: false, rowsChanged: 0, eventsChanged: 0 },
  },
  {
    // This CLI has no dry-run flag; on an empty `server_daily_stats` it only reads the stored day
    // range and stops before its recompute.
    name: 'server-daily:teamkills on an empty server_daily_stats',
    source: '../src/statistics/server-daily-teamkills-cli.ts',
    load: () => import('../src/statistics/server-daily-teamkills-cli.js'),
    args: [],
    expected: { rowsChanged: 0, reason: 'server_daily_stats is empty' },
  },
];

/** The startup-packet bytes that ask the server for the D-025 connection check. */
const CONNECTION_CHECK_PARAMETER = `client_connection_check_interval\0${CLIENT_CONNECTION_CHECK_INTERVAL_MS}\0`;

/**
 * A TCP relay to the test database that keeps the first chunk every client sends: postgres.js
 * opens without TLS here, so that chunk is the startup packet with the parameters the server
 * applies to the session.
 */
async function startRecordingRelay(
  target: URL,
): Promise<{ url: string; sent: string[]; close: () => Promise<void> }> {
  const sent: string[] = [];
  const server: Server = createServer((client) => {
    const index = sent.push('') - 1;
    const upstream = tcpConnect(Number(target.port || 5432), target.hostname);
    client.once('data', (chunk: Buffer) => {
      sent[index] = chunk.toString('latin1');
    });
    client.pipe(upstream).pipe(client);
    const drop = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', drop);
    upstream.on('error', drop);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String(typeof address === 'object' && address ? address.port : 0);
  return {
    url: url.toString(),
    sent,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// The CLIs' main() had no test, and they built postgres() without the connection check every pooled
// session carries (D-025). Each module runs main() when process.argv[1] is its own file, which this
// reproduces in-process, behind a relay that records what the CLI asked the server for.
describeIfDb('operator CLI main() in dry-run mode', () => {
  let database: IsolatedPackageTestDatabase;
  let relay: Awaited<ReturnType<typeof startRecordingRelay>>;
  let rollbackDir: string;
  let savedArgv: string[];
  let log: MockInstance<typeof console.log>;

  beforeAll(async () => {
    database = await createIsolatedPackageTestDatabase(
      process.env.DATABASE_URL as string,
      'operator_cli_main',
    );
  });

  afterAll(async () => {
    await database?.drop();
  });

  beforeEach(async () => {
    savedArgv = process.argv;
    relay = await startRecordingRelay(new URL(database.url));
    rollbackDir = mkdtempSync(join(tmpdir(), 'operator-cli-main-'));
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // A CLI module evaluated once (non-vehicle-pawns imports the bleed-out CLI) must be evaluated
    // again with its own argv for main() to run.
    vi.resetModules();
  });

  afterEach(async () => {
    process.argv = savedArgv;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(rollbackDir, { recursive: true, force: true });
    await relay.close();
  });

  it.each(CASES)('$name runs to its report', async ({ source, load, args, expected }) => {
    process.argv = [process.execPath, fileURLToPath(new URL(source, import.meta.url)), ...args];
    vi.stubEnv('DATABASE_URL', relay.url);
    vi.stubEnv('INIT_CWD', rollbackDir);

    await load();

    expect(log).toHaveBeenCalledTimes(1);
    const report = JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(report).toMatchObject(expected);
    expect(readdirSync(rollbackDir)).toEqual([]);
    expect(relay.sent).toHaveLength(1);
    expect(relay.sent[0]).toContain(CONNECTION_CHECK_PARAMETER);
  });

  it('writes the non-vehicle-pawns rollback file with its header line', async () => {
    const source = '../src/combat/non-vehicle-pawn-repair-cli.ts';
    const args = ['--from', '2026-01', '--to', '2026-02', '--apply', '--dump', 'rollback.csv'];
    process.argv = [process.execPath, fileURLToPath(new URL(source, import.meta.url)), ...args];
    vi.stubEnv('DATABASE_URL', relay.url);
    vi.stubEnv('INIT_CWD', rollbackDir);

    await import('../src/combat/non-vehicle-pawn-repair-cli.js');

    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ applied: true });
    expect(readFileSync(join(rollbackDir, 'rollback.csv'), 'utf8')).toBe(
      'table,id,occurred_at,old_attacker_vehicle\n',
    );
  });
});
