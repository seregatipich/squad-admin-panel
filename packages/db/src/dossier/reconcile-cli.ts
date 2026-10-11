import { pathToFileURL } from 'node:url';
import postgres from 'postgres';
import { type ReconcileOptions, reconcileDossierAggregates } from './aggregate.js';

const USAGE = 'usage: dossier:reconcile [--retained-only] [--repair]';

/**
 * Parses the flags of `pnpm db:dossier-reconcile` into reconcile options.
 * Without flags the run is a dry run over every stored row.
 *
 * @param argv - The arguments after the script name.
 * @returns The options for {@link reconcileDossierAggregates}.
 * @throws Error naming the unknown argument.
 */
export function parseReconcileArgs(argv: readonly string[]): ReconcileOptions {
  const options: ReconcileOptions = {};
  for (const arg of argv) {
    if (arg === '--repair') options.repair = true;
    else if (arg === '--retained-only') options.retainedOnly = true;
    else throw new Error(`unknown argument ${arg}; ${USAGE}`);
  }
  return options;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  const options = parseReconcileArgs(process.argv.slice(2));
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    console.log(JSON.stringify(await reconcileDossierAggregates(sql, options), null, 2));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
