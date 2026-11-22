import { pathToFileURL } from 'node:url';
import { readSecretEnv } from '@squad/shared-config';
import { createOperatorSql } from '../operator-sql.js';
import { recomputeServerDailyTeamkills } from './daily.js';

const USAGE = 'usage: server-daily-teamkills [--from YYYY-MM-DD] [--to YYYY-MM-DD]';
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The days to correct; a missing bound means the first or last stored day. */
export interface TeamkillBackfillWindow {
  fromDay?: string;
  toDay?: string;
}

/**
 * Parses the flags of `pnpm db:server-daily-teamkills` into a day window.
 *
 * @param argv - The arguments after the script name; a leading `--` is skipped, because
 *   `pnpm db:server-daily-teamkills -- --from X` forwards it literally.
 * @returns The requested bounds; a bound that was not given is left out.
 * @throws Error naming an unknown argument, a flag without a value or a day that is not `YYYY-MM-DD`.
 */
export function parseTeamkillBackfillArgs(argv: readonly string[]): TeamkillBackfillWindow {
  const flags = argv[0] === '--' ? argv.slice(1) : argv;
  const window: TeamkillBackfillWindow = {};
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index];
    const day = flags[index + 1];
    if (flag !== '--from' && flag !== '--to') {
      throw new Error(`unknown argument ${flag}; ${USAGE}`);
    }
    if (day === undefined || !DAY_PATTERN.test(day) || Number.isNaN(Date.parse(day))) {
      throw new Error(`${flag} needs a day as YYYY-MM-DD; ${USAGE}`);
    }
    if (flag === '--from') window.fromDay = day;
    else window.toDay = day;
  }
  return window;
}

async function main(): Promise<void> {
  const url = readSecretEnv('DATABASE_URL');
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const requested = parseTeamkillBackfillArgs(process.argv.slice(2));
  const sql = createOperatorSql(url);
  try {
    const [stored] = await sql<{ first_day: string | null; last_day: string | null }[]>`
      SELECT MIN(day)::text AS first_day, MAX(day)::text AS last_day FROM server_daily_stats
    `;
    const fromDay = requested.fromDay ?? stored?.first_day;
    const toDay = requested.toDay ?? stored?.last_day;
    if (!fromDay || !toDay) {
      console.log(JSON.stringify({ rowsChanged: 0, reason: 'server_daily_stats is empty' }));
      return;
    }
    const rowsChanged = await recomputeServerDailyTeamkills(sql, { fromDay, toDay });
    console.log(JSON.stringify({ fromDay, toDay, rowsChanged }, null, 2));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
