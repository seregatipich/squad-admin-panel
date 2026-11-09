import { pathToFileURL } from 'node:url';
import { readSecretEnv } from '@squad/shared-config';
import { resolveDumpPath, runRepairWithDump } from './bleed-out-weapon-backfill-cli.js';
import {
  NON_VEHICLE_PAWN_DUMP_HEADER,
  type NonVehiclePawnOptions,
  repairNonVehiclePawns,
} from './non-vehicle-pawn-repair.js';

const USAGE =
  'usage: combat:non-vehicle-pawns [--from YYYY-MM] [--to YYYY-MM] [--apply --dump <file.csv>]';
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The parsed flags of `pnpm db:combat-non-vehicle-pawns`; `dumpPath` is where `--apply` records the old values. */
export interface NonVehiclePawnArgs
  extends Pick<NonVehiclePawnOptions, 'apply' | 'fromMonth' | 'toMonth'> {
  dumpPath?: string;
}

/**
 * Parses the flags of `pnpm db:combat-non-vehicle-pawns`. Without `--apply` the run is a dry run.
 *
 * @param argv - The arguments after the script name; a leading `--` is skipped.
 * @returns The requested months, whether to apply and the rollback file.
 * @throws Error naming an unknown argument, a month that is not `YYYY-MM`, `--apply` without
 *   `--dump`, or `--dump` without `--apply` (a dry run writes no rollback record, and the file
 *   would block the next `--apply --dump` with the same name).
 */
export function parseNonVehiclePawnArgs(argv: readonly string[]): NonVehiclePawnArgs {
  const flags = argv[0] === '--' ? argv.slice(1) : argv;
  const args: NonVehiclePawnArgs = {};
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

async function main(): Promise<void> {
  const url = readSecretEnv('DATABASE_URL');
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const { dumpPath: requestedDumpPath, ...options } = parseNonVehiclePawnArgs(
    process.argv.slice(2),
  );
  const dumpPath = requestedDumpPath ? resolveDumpPath(requestedDumpPath) : undefined;
  await runRepairWithDump(url, dumpPath, `${NON_VEHICLE_PAWN_DUMP_HEADER}\n`, (sql, dump) =>
    repairNonVehiclePawns(sql, { ...options, ...dump }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
