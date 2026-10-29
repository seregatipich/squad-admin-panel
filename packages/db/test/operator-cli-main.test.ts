import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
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
import { describeIfDb } from './helpers/describe-if.js';
import {
  createIsolatedPackageTestDatabase,
  type IsolatedPackageTestDatabase,
} from './helpers/isolated-database.js';

/** One operator CLI, run in its dry-run mode, and what its report must say. */
interface OperatorCliCase {
  name: string;
  source: string;
  args: string[];
  expected: Record<string, unknown>;
}

const CASES: OperatorCliCase[] = [
  {
    name: 'dossier:reconcile without --repair',
    source: '../src/dossier/reconcile-cli.ts',
    args: [],
    expected: { repaired: false },
  },
  {
    name: 'combat:bleed-out-weapons without --apply',
    source: '../src/combat/bleed-out-weapon-backfill-cli.ts',
    args: ['--from', '2026-01', '--to', '2026-02'],
    expected: { applied: false, rowsChanged: 0 },
  },
  {
    name: 'combat:non-vehicle-pawns without --apply',
    source: '../src/combat/non-vehicle-pawn-repair-cli.ts',
    args: ['--', '--from', '2026-01', '--to', '2026-02'],
    expected: { applied: false, rowsChanged: 0, eventsChanged: 0 },
  },
  {
    // This CLI has no dry-run flag; on an empty `server_daily_stats` it only reads the stored day
    // range and stops before its recompute.
    name: 'server-daily:teamkills on an empty server_daily_stats',
    source: '../src/statistics/server-daily-teamkills-cli.ts',
    args: [],
    expected: { rowsChanged: 0, reason: 'server_daily_stats is empty' },
  },
];

// The CLIs' main() had no test, so the Y5.4 switch to createOperatorSql (D-025) was unproven at the
// call sites. Each module runs main() when process.argv[1] is its own file, which this reproduces
// in-process.
describeIfDb('operator CLI main() in dry-run mode', () => {
  let database: IsolatedPackageTestDatabase;
  let rollbackDir: string;
  let savedArgv: string[];
  let savedEnv: NodeJS.ProcessEnv;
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

  beforeEach(() => {
    savedArgv = process.argv;
    savedEnv = { ...process.env };
    rollbackDir = mkdtempSync(join(tmpdir(), 'operator-cli-main-'));
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // A CLI module evaluated once (non-vehicle-pawns imports the bleed-out CLI) must be evaluated
    // again with its own argv for main() to run.
    vi.resetModules();
  });

  afterEach(() => {
    process.argv = savedArgv;
    process.env = savedEnv;
    vi.restoreAllMocks();
    rmSync(rollbackDir, { recursive: true, force: true });
  });

  it.each(CASES)('$name runs to its report', async ({ source, args, expected }) => {
    const sourcePath = fileURLToPath(new URL(source, import.meta.url));
    process.argv = [process.execPath, sourcePath, ...args];
    process.env.DATABASE_URL = database.url;
    process.env.INIT_CWD = rollbackDir;

    await import(sourcePath);

    expect(log).toHaveBeenCalledTimes(1);
    const report = JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(report).toMatchObject(expected);
    expect(readdirSync(rollbackDir)).toEqual([]);
  });
});
