import { appendFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import {
  type BleedOutBackfillOptions,
  backfillBleedOutWeapons,
} from './bleed-out-weapon-backfill.js';

const USAGE =
  'usage: combat:bleed-out-weapons [--from YYYY-MM] [--to YYYY-MM] [--apply --dump <file.csv>]';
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
 * @throws Error naming an unknown argument, a month that is not `YYYY-MM`, or `--apply` without `--dump`.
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
  return args;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const { dumpPath, ...options } = parseBleedOutBackfillArgs(process.argv.slice(2));
  if (dumpPath) {
    await writeFile(dumpPath, 'id,occurred_at,old_weapon,new_weapon\n', {
      mode: 0o600,
      flag: 'wx',
    });
  }
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    const report = await backfillBleedOutWeapons(sql, {
      ...options,
      ...(dumpPath
        ? {
            writeDump: (lines: string[]) =>
              appendFile(dumpPath, lines.map((line) => `${line}\n`).join('')),
          }
        : {}),
    });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
