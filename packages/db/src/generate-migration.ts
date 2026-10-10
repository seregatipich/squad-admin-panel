/**
 * `pnpm db:generate <slug> [--custom]`: runs `drizzle-kit generate` and gives the new
 * migration the next free file number.
 *
 * drizzle-kit names the file after the journal position (`idx`), but the numbers of the
 * migration files ran ahead of the journal positions long ago (see
 * docs/operations/migrations.md), so the freshly generated `<idx>_<slug>.sql` is renamed to
 * `<next file number>_<slug>.sql` and its journal tag is updated to match. The snapshot
 * (`meta/<idx>_snapshot.json`) keeps drizzle-kit's own name: it is addressed by journal
 * position only.
 *
 * Without `--custom` the SQL is the diff between the previous snapshot and the TypeScript
 * schema; with `--custom` it is an empty file for hand-written DDL (triggers, partitions,
 * data fixes) and the snapshot is carried over unchanged.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** One entry of `drizzle/meta/_journal.json`. */
export interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

const SLUG = /^[a-z][a-z0-9_]*$/;
const MIGRATION_FILE = /^(\d{4})_.+\.sql$/;

/**
 * Next unused migration number.
 *
 * @param fileNames - Names in the migrations directory; anything that is not `NNNN_*.sql` is ignored.
 * @returns One more than the highest number in use, or 0 for an empty directory.
 */
export function nextMigrationNumber(fileNames: readonly string[]): number {
  const numbers = fileNames.flatMap((name) => {
    const match = MIGRATION_FILE.exec(name);
    return match?.[1] ? [Number(match[1])] : [];
  });
  return numbers.length === 0 ? 0 : Math.max(...numbers) + 1;
}

function readJournal(path: string): { journal: Journal; trailingNewline: boolean } {
  const raw = readFileSync(path, 'utf8');
  return { journal: JSON.parse(raw) as Journal, trailingNewline: raw.endsWith('\n') };
}

/**
 * Renames the migration drizzle-kit just appended to the journal to the next free file number.
 *
 * @param drizzleDir - The migrations directory (contains `meta/_journal.json`).
 * @param entriesBefore - Journal length before `drizzle-kit generate` ran.
 * @returns The new tag, or `null` when drizzle-kit added no entry (no schema changes).
 * @throws Error when more than one entry was added or the generated file is missing.
 */
export function renumberGenerated(drizzleDir: string, entriesBefore: number): string | null {
  const journalPath = join(drizzleDir, 'meta', '_journal.json');
  const { journal, trailingNewline } = readJournal(journalPath);
  if (journal.entries.length === entriesBefore) return null;
  if (journal.entries.length !== entriesBefore + 1) {
    throw new Error(
      `expected one new journal entry, found ${journal.entries.length - entriesBefore}`,
    );
  }

  const generated = journal.entries[journal.entries.length - 1] as JournalEntry;
  const slug = generated.tag.replace(/^\d+_/, '');
  const number = nextMigrationNumber(readdirSync(drizzleDir));
  const tag = `${String(number).padStart(4, '0')}_${slug}`;

  renameSync(join(drizzleDir, `${generated.tag}.sql`), join(drizzleDir, `${tag}.sql`));
  generated.tag = tag;
  writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}${trailingNewline ? '\n' : ''}`);
  return tag;
}

function main(): void {
  const [slug, ...flags] = process.argv.slice(2);
  const custom = flags.includes('--custom');
  if (!slug || !SLUG.test(slug) || flags.some((flag) => flag !== '--custom')) {
    console.error(
      'usage: pnpm db:generate <slug> [--custom]   (slug: lowercase letters, digits, _)',
    );
    process.exit(1);
  }

  const drizzleDir = './drizzle';
  const entriesBefore = readJournal(join(drizzleDir, 'meta', '_journal.json')).journal.entries
    .length;
  execFileSync(
    'pnpm',
    ['exec', 'drizzle-kit', 'generate', '--name', slug, ...(custom ? ['--custom'] : [])],
    { stdio: 'inherit' },
  );

  const tag = renumberGenerated(drizzleDir, entriesBefore);
  if (!tag) {
    console.log('No schema changes: nothing generated. Use --custom for hand-written SQL.');
    return;
  }
  console.log(
    `Migration ${tag}.sql ready. Add the ticket comment, make it idempotent and check it against docs/operations/migrations.md.`,
  );
}

if (import.meta.main) main();
