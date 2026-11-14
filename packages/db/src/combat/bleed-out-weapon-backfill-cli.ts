import { open, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSecretEnv } from '@squad/shared-config';
import type postgres from 'postgres';
import { createOperatorSql } from '../operator-sql.js';
import {
  type BleedOutBackfillOptions,
  backfillBleedOutWeapons,
} from './bleed-out-weapon-backfill.js';

const USAGE =
  'usage: combat:bleed-out-weapons [--from YYYY-MM] [--to YYYY-MM] [--apply --dump <file.csv>]';
const DUMP_HEADER = 'id,occurred_at,old_weapon,new_weapon\n';
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The parsed flags of `pnpm db:combat-bleed-out-weapons`; `dumpPath` is where `--apply` records the old weapons. */
export interface BleedOutBackfillArgs
  extends Pick<BleedOutBackfillOptions, 'apply' | 'fromMonth' | 'toMonth'> {
  dumpPath?: string;
}

/**
 * Parses the flags of `pnpm db:combat-bleed-out-weapons`. Without `--apply` the run is a dry run.
 *
 * @param argv - The arguments after the script name; a leading `--` is skipped.
 * @returns The requested months, whether to apply and the rollback file.
 * @throws Error naming an unknown argument, a month that is not `YYYY-MM`, `--apply` without
 *   `--dump`, or `--dump` without `--apply` (a dry run writes no rollback record, and the file
 *   would block the next `--apply --dump` with the same name).
 */
export function parseBleedOutBackfillArgs(argv: readonly string[]): BleedOutBackfillArgs {
  const flags = argv[0] === '--' ? argv.slice(1) : argv;
  const args: BleedOutBackfillArgs = {};
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === '--apply') {
      args.apply = true;
      continue;
    }
    const value = flags[++index];
    if (flag === '--from' || flag === '--to') {
      if (value === undefined || !MONTH_PATTERN.test(value)) {
        throw new Error(`${flag} needs a month as YYYY-MM; ${USAGE}`);
      }
      if (flag === '--from') args.fromMonth = value;
      else args.toMonth = value;
    } else if (flag === '--dump') {
      if (!value) throw new Error(`--dump needs a file path; ${USAGE}`);
      args.dumpPath = value;
    } else {
      throw new Error(`unknown argument ${flag}; ${USAGE}`);
    }
  }
  if (args.apply && !args.dumpPath) throw new Error(`--apply needs --dump <file.csv>; ${USAGE}`);
  if (args.dumpPath && !args.apply) {
    throw new Error(`--dump is only written with --apply; a dry run changes nothing; ${USAGE}`);
  }
  return args;
}

/**
 * Resolves the `--dump` file against the directory the operator ran `pnpm` in. `pnpm --filter`
 * starts the script inside `packages/db`, so a relative path would otherwise land there instead of
 * next to the command; pnpm reports the original directory in `INIT_CWD`.
 *
 * @param dumpPath - The path as typed after `--dump`.
 * @param env - The process environment; `INIT_CWD` wins over the current directory.
 * @returns An absolute path.
 */
export function resolveDumpPath(dumpPath: string, env: NodeJS.ProcessEnv = process.env): string {
  return resolve(env.INIT_CWD || process.cwd(), dumpPath);
}

/** Creates the rollback file with its header; exits with a message when the file already exists. */
async function createDumpFile(dumpPath: string, header: string): Promise<void> {
  try {
    await writeFile(dumpPath, header, { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    console.error(
      `${dumpPath} already exists; use a new dump file for every run and keep them all`,
    );
    process.exit(1);
  }
}

/**
 * Appends to the rollback file and flushes it to disk before returning, because the month commits
 * right after: a crash of the machine must not leave a committed month without its record.
 */
async function appendDurably(dumpPath: string, text: string): Promise<void> {
  const file = await open(dumpPath, 'a');
  try {
    await file.appendFile(text);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** The rollback-file option a repair gets: `writeDump` only when the operator passed `--dump`. */
export interface RepairDumpOption {
  writeDump?: (csvLines: string[]) => Promise<void>;
}

/**
 * Runs one combat repair for its CLI: connects with {@link createOperatorSql}, creates the rollback
 * file once the database answers, hands the repair a `writeDump` that flushes every append to disk,
 * and prints the repair's report as JSON. The connection is closed whatever happens.
 *
 * @param url - The database to repair.
 * @param dumpPath - The absolute rollback file, or `undefined` for a run without one.
 * @param header - The rollback file's first line, newline included.
 * @param repair - The repair; it spreads `dump` into its options.
 * @throws The connection, rollback-file or repair error; exits the process with code 1 instead
 *   when the rollback file already exists.
 */
export async function runRepairWithDump(
  url: string,
  dumpPath: string | undefined,
  header: string,
  repair: (sql: postgres.Sql, dump: RepairDumpOption) => Promise<unknown>,
): Promise<void> {
  const sql = createOperatorSql(url);
  try {
    // The rollback file is created only once the database answers, so a failed connection leaves
    // no file behind that would make the next attempt with the same name stop at `already exists`.
    await sql`SELECT 1`;
    if (dumpPath) await createDumpFile(dumpPath, header);
    const dump: RepairDumpOption = dumpPath
      ? {
          writeDump: (lines: string[]) =>
            appendDurably(dumpPath, lines.map((line) => `${line}\n`).join('')),
        }
      : {};
    console.log(JSON.stringify(await repair(sql, dump), null, 2));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function main(): Promise<void> {
  const url = readSecretEnv('DATABASE_URL');
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const { dumpPath: requestedDumpPath, ...options } = parseBleedOutBackfillArgs(
    process.argv.slice(2),
  );
  const dumpPath = requestedDumpPath ? resolveDumpPath(requestedDumpPath) : undefined;
  await runRepairWithDump(url, dumpPath, DUMP_HEADER, (sql, dump) =>
    backfillBleedOutWeapons(sql, { ...options, ...dump }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
